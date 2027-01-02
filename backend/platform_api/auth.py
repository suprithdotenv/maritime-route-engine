"""Accounts, access tokens and rotating refresh tokens."""
import hashlib
import logging
import secrets
import threading
from datetime import timedelta
from typing import Annotated
from urllib.parse import urlsplit

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Depends, Request, Response
from pydantic import EmailStr, Field
from sqlalchemy import delete, or_, select, update
from sqlalchemy.exc import IntegrityError

from .common import (DEFAULT_PRIORITIES, ApiError, Body, Priorities, SlidingWindow, invalid, ip_key, iso, new_id, now,
                     rate_limited, unauthenticated)
from .config import Settings
from .db import Database, RefreshToken, User

log = logging.getLogger("platform.auth")
COOKIE, COOKIE_PATH, ISSUER = "viq_refresh", "/api/platform/v1/auth", "voyageiq-platform"
Password = Annotated[str, Field(min_length=12, max_length=128)]


class Register(Body):
    email: EmailStr = Field(max_length=254)
    password: Password
    display_name: str = Field(min_length=1, max_length=100)


class Login(Body):
    email: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)


class UpdateMe(Body):
    display_name: str | None = Field(None, min_length=1, max_length=100)
    priorities: Priorities | None = None


class ChangePassword(Body):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: Password


for _m in (Register, Login, ChangePassword):       # passwords are taken exactly as typed
    _m.model_config["str_strip_whitespace"] = False
    _m.model_rebuild(force=True)


def user_json(u: User) -> dict:
    return {"id": u.id, "email": u.email, "displayName": u.display_name, "role": u.role, "priorities": u.priorities,
            "createdAt": iso(u.created_at)}


class Auth:
    def __init__(self, db: Database, settings: Settings):
        self.db, self.cfg = db, settings
        self.hasher = PasswordHasher()                     # Argon2id, library defaults (64 MiB, t=3, p=4)
        self._slots = threading.BoundedSemaphore(2)        # each hash needs 64 MiB
        self.per_ip = SlidingWindow(settings.auth_per_ip, 600)
        # Per account and address, so a stranger cannot lock the owner out. The account-wide ceiling only stops
        # guessing that is spread over many addresses.
        self.per_account = SlidingWindow(settings.login_per_account, 900)
        self.account_ceiling = SlidingWindow(settings.login_account_ceiling, 900)
        self._dummy = self.hasher.hash(secrets.token_hex())

    # ---------------------------------------------------------------- passwords
    def _slot(self):
        if not self._slots.acquire(timeout=5):
            raise rate_limited("Sign-in is busy. Try again shortly.", 5)

    def _hash(self, password: str) -> str:
        self._slot()
        try:
            return self.hasher.hash(password)
        finally:
            self._slots.release()

    def _matches(self, hashed: str, password: str) -> bool:
        self._slot()
        try:
            return self.hasher.verify(hashed, password)
        except (VerificationError, InvalidHashError):
            return False
        finally:
            self._slots.release()

    def throttle_ip(self, ip: str):
        self.per_ip.check(ip_key(ip), "Too many attempts from this address. Try again later.")

    # ----------------------------------------------------------------- accounts
    def register(self, body: Register, ip: str):
        self.throttle_ip(ip)
        user = User(id=new_id(), email=body.email.lower(), password_hash=self._hash(body.password),
                    display_name=body.display_name.strip(), role="OPERATOR", priorities=dict(DEFAULT_PRIORITIES),
                    created_at=now())
        if not user.display_name:
            raise invalid("displayName", "must not be blank")
        try:
            with self.db.tx() as s:
                s.add(user)
                s.flush()
                return user_json(user), self._issue(s, user.id)
        except IntegrityError:
            raise ApiError(409, "CONFLICT", "An account with this email already exists.") from None

    def login(self, body: Login, ip: str):
        self.throttle_ip(ip)
        email = body.email.strip().lower()
        # Counted before the check, so parallel guesses cannot slip past the limit; a success clears it.
        pair = f"{email}|{ip_key(ip)}"
        self.per_account.check(pair, "Too many sign-in attempts. Try again later.")
        self.account_ceiling.check(email, "Too many sign-in attempts. Try again later.")
        with self.db.tx() as s:
            user = s.scalar(select(User).where(User.email == email))
        ok = self._matches(user.password_hash if user else self._dummy, body.password)
        if not ok or user is None:
            raise unauthenticated("The email or password is not correct.")
        self.per_account.reset(pair)
        with self.db.tx() as s:
            # Locked, so no session made with the old password can appear while the password is being changed.
            current = s.get(User, user.id, with_for_update=True)
            if current is None or current.password_hash != user.password_hash:
                raise unauthenticated("The email or password is not correct.")
            return user_json(user), self._issue(s, user.id)

    def change_password(self, user_id: str, body: ChangePassword):
        self.per_account.check("pw:" + user_id, "Too many attempts. Try again later.")
        with self.db.tx() as s:
            current = s.get(User, user_id).password_hash
        if not self._matches(current, body.current_password):
            raise invalid("currentPassword", "is not correct")
        hashed = self._hash(body.new_password)
        with self.db.tx() as s:
            s.get(User, user_id, with_for_update=True).password_hash = hashed
            s.execute(update(RefreshToken).where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
                      .values(revoked_at=now()))
        self.per_account.reset("pw:" + user_id)

    def bootstrap_admin(self):
        """Creates the configured administrator if absent. An existing account is never promoted: anyone could have
        registered that address first with a password of their own."""
        if not (self.cfg.admin_email and self.cfg.admin_password):
            return
        email = self.cfg.admin_email.lower()
        with self.db.tx() as s:
            user = s.scalar(select(User).where(User.email == email))
            if user is None:
                s.add(User(email=email, password_hash=self._hash(self.cfg.admin_password),
                           display_name="Administrator", role="ADMIN", priorities=dict(DEFAULT_PRIORITIES)))
                log.info("Administrator account created")
            elif user.role != "ADMIN":
                log.warning("PLATFORM_ADMIN_EMAIL belongs to an ordinary account, which is not promoted automatically")

    # ------------------------------------------------------------------- tokens
    def _issue(self, s, user_id: str, family: str | None = None, family_expires=None) -> str:
        token, t = secrets.token_urlsafe(32), now()
        family_expires = family_expires or t + timedelta(seconds=self.cfg.family_ttl_s)
        s.add(RefreshToken(user_id=user_id, family_id=family or new_id(), family_expires_at=family_expires,
                           token_hash=_sha(token),
                           expires_at=min(t + timedelta(seconds=self.cfg.refresh_ttl_s), family_expires)))
        return token

    def refresh(self, token: str | None):
        """Single use. Presenting a used token means two parties hold it, so the whole sign-in is revoked."""
        ended = unauthenticated("Your session has ended. Sign in again.")
        if not token:
            raise ended
        with self.db.tx() as s:
            if not self._lock_owner(s, token):
                raise ended
            # The conditional update decides the winner when the same token is presented concurrently.
            won = s.execute(update(RefreshToken).where(
                RefreshToken.token_hash == _sha(token), RefreshToken.used_at.is_(None),
                RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > now()).values(used_at=now())).rowcount
            row = s.scalar(select(RefreshToken).where(RefreshToken.token_hash == _sha(token)))
            if won:
                return user_json(s.get(User, row.user_id)), self._issue(s, row.user_id, row.family_id,
                                                                        row.family_expires_at)
            if row is not None and row.used_at is not None and self._revoke(s, row.family_id):
                log.warning("Refresh token reuse detected: session family revoked")
        raise ended     # after the commit, so the revocation is kept

    def logout(self, token: str | None):
        if token:
            with self.db.tx() as s:
                self._lock_owner(s, token)
                row = s.scalar(select(RefreshToken).where(RefreshToken.token_hash == _sha(token)))
                if row:
                    self._revoke(s, row.family_id)

    @staticmethod
    def _lock_owner(s, token: str) -> bool:
        """Serialises rotation with sign-out and password changes, which revoke only the tokens they can see."""
        owner = s.scalar(select(RefreshToken.user_id).where(RefreshToken.token_hash == _sha(token)))
        return owner is not None and s.scalar(select(User.id).where(User.id == owner).with_for_update()) is not None

    @staticmethod
    def _revoke(s, family: str) -> int:
        return s.execute(update(RefreshToken).where(RefreshToken.family_id == family, RefreshToken.revoked_at.is_(None))
                         .values(revoked_at=now())).rowcount

    def purge(self):
        with self.db.tx() as s:
            s.execute(delete(RefreshToken).where(or_(
                RefreshToken.family_expires_at < now(),
                RefreshToken.expires_at < now() - timedelta(seconds=self.cfg.refresh_ttl_s))))

    def access_token(self, user: dict) -> str:
        t = now()
        return jwt.encode({"iss": ISSUER, "aud": ISSUER, "sub": user["id"], "iat": t,
                           "exp": t + timedelta(seconds=self.cfg.access_ttl_s)}, self.cfg.jwt_secret, "HS256")

    def verify(self, header: str | None) -> str:
        scheme, _, token = (header or "").partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise unauthenticated()
        try:
            return jwt.decode(token, self.cfg.jwt_secret, ["HS256"], audience=ISSUER, issuer=ISSUER,
                              options={"require": ["exp", "sub", "iss", "aud"]})["sub"]
        except jwt.PyJWTError:
            raise unauthenticated("Your session has expired. Sign in again.") from None


def _sha(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def current_user(request: Request) -> User:
    user_id = request.app.state.auth.verify(request.headers.get("authorization"))
    with request.app.state.db.tx() as s:
        user = s.get(User, user_id)
    if user is None:
        raise unauthenticated()
    return user


CurrentUser = Annotated[User, Depends(current_user)]


def client_ip(request: Request) -> str:
    # uvicorn resolves X-Forwarded-For, and only from FORWARDED_ALLOW_IPS.
    return request.client.host if request.client else "unknown"


def _check_origin(request: Request):
    """Browsers always send Origin on POST; without one it is a non-browser client, which has no ambient cookie."""
    origin = request.headers.get("origin")
    if origin is None or origin in request.app.state.settings.allowed_origins:
        return
    host = request.headers.get("host", "").lower()
    try:
        o = urlsplit(origin)
        # The proxy may forward the host name without its port; compare the port only when it is known.
        if o.hostname and host == (o.netloc if ":" in host else o.hostname).lower():
            return
    except ValueError:
        pass
    raise ApiError(403, "FORBIDDEN", "Requests from this origin are not allowed.")


router = APIRouter()
auth_router = APIRouter(prefix="/auth", dependencies=[Depends(_check_origin)])


def _session(request: Request, response: Response, result) -> dict:
    user, token = result
    auth, cfg = request.app.state.auth, request.app.state.settings
    response.set_cookie(COOKIE, token, max_age=cfg.refresh_ttl_s, path=COOKIE_PATH, secure=cfg.cookie_secure,
                        httponly=True, samesite="strict")
    return {"accessToken": auth.access_token(user), "expiresInSeconds": cfg.access_ttl_s, "user": user}


@auth_router.post("/register", status_code=201)
def register(body: Register, request: Request, response: Response):
    return _session(request, response, request.app.state.auth.register(body, client_ip(request)))


@auth_router.post("/login")
def login(body: Login, request: Request, response: Response):
    return _session(request, response, request.app.state.auth.login(body, client_ip(request)))


@auth_router.post("/refresh")
def refresh(request: Request, response: Response):
    return _session(request, response, request.app.state.auth.refresh(request.cookies.get(COOKIE)))


@auth_router.post("/logout", status_code=204)
def logout(request: Request, response: Response):
    request.app.state.auth.logout(request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE, path=COOKIE_PATH, secure=request.app.state.settings.cookie_secure, httponly=True,
                           samesite="strict")


@router.get("/me")
def me(user: CurrentUser):
    return user_json(user)


@router.patch("/me")
def update_me(body: UpdateMe, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        u = s.get(User, user.id)
        if body.display_name is not None:
            u.display_name = body.display_name
        if body.priorities is not None:
            u.priorities = body.priorities.model_dump()
        return user_json(u)


@router.post("/me/password", status_code=204)
def change_password(body: ChangePassword, user: CurrentUser, request: Request):
    request.app.state.auth.change_password(user.id, body)

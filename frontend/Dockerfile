# VoyageIQ web UI: static build served by unprivileged nginx, which also reverse-proxies /api to the backend
# (same origin, so no CORS is needed). Deployable on its own; see docs/DEPLOYMENT.md.
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Empty = same origin (nginx proxies /api). Set to https://api.example.com when the API is on another origin.
ARG VITE_API_BASE_URL=""
ARG VITE_MAPILLARY_TOKEN=""
# Place search service (empty disables it) and optional self-hosted map tiles / fonts; see frontend/.env.example.
ARG VITE_GEOCODER_URL="https://photon.komoot.io"
ARG VITE_TILES_URL=""
ARG VITE_GLYPHS_URL=""
ARG VITE_IMAGERY_URL=""
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL VITE_MAPILLARY_TOKEN=$VITE_MAPILLARY_TOKEN \
    VITE_GEOCODER_URL=$VITE_GEOCODER_URL VITE_TILES_URL=$VITE_TILES_URL VITE_GLYPHS_URL=$VITE_GLYPHS_URL \
    VITE_IMAGERY_URL=$VITE_IMAGERY_URL
RUN npm run typecheck && npm test && npx vite build

FROM nginxinc/nginx-unprivileged:1.31-alpine
# The base image lags Alpine security updates; install them at build time, then drop back to the nginx user.
USER root
RUN apk upgrade --no-cache
USER 101
LABEL org.opencontainers.image.title="voyageiq-web"
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /src/dist /usr/share/nginx/html
# BACKEND_URL: where nginx forwards /api, /docs and /openapi.json (the compose service name by default).
# PLATFORM_URL: where nginx forwards /api/platform (no trailing slash); it may be unreachable when nginx starts.
# NGINX_ENTRYPOINT_LOCAL_RESOLVERS makes the base image export the container's DNS servers for that lookup.
# CSP_CONNECT_SRC: origins the page may call; add the API origin if VITE_API_BASE_URL points elsewhere.
# REAL_IP_FROM: address of a trusted reverse proxy in front of nginx (default: trust no one's X-Forwarded-For).
ENV BACKEND_URL=http://backend:8000 \
    PLATFORM_URL=http://platform:8081 \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    REAL_IP_FROM=127.0.0.1/32 \
    CSP_CONNECT_SRC="'self' https://tiles.openfreemap.org https://gibs.earthdata.nasa.gov https://photon.komoot.io https://commons.wikimedia.org https://graph.mapillary.com https://server.arcgisonline.com https://s3.amazonaws.com" \
    NGINX_ENVSUBST_FILTER="BACKEND_URL|PLATFORM_URL|NGINX_LOCAL_RESOLVERS|CSP_CONNECT_SRC|REAL_IP_FROM"
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1

"""Save and load model files. Format: skops, which does not execute code on load the way pickle does.

Each file's SHA-256 is recorded in manifest.json and checked before the file is parsed, and only an explicit list of
types may be built from it. The manifest itself is not signed: the checksum catches corruption and mismatched files,
while protection against deliberate replacement comes from the read-only image and the skops type list.
"""
from __future__ import annotations

import hashlib
import json
import zipfile
from dataclasses import dataclass
from pathlib import Path

import sklearn
import skops.io as sio

from .model import FuelModel, RiskModel

DEFAULT_DIR = Path(__file__).resolve().parent.parent / "artifacts"
MAX_ARTIFACT_BYTES = 20_000_000
# Everything skops does not already trust by default, reviewed by hand.
TRUSTED_TYPES = frozenset({"sklearn.ensemble._hist_gradient_boosting.predictor.TreePredictor"})


class ArtifactError(RuntimeError):
    """A model file is missing, altered or not compatible with this runtime."""


@dataclass
class Bundle:
    risk: RiskModel
    fuel: FuelModel
    manifest: dict
    cards: dict


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save_estimators(estimators: dict, path: Path) -> dict:
    sio.dump(estimators, path, compression=zipfile.ZIP_DEFLATED, compresslevel=9)
    return {"file": path.name, "sha256": sha256(path), "bytes": path.stat().st_size}


def _load_estimators(directory: Path, entry: dict) -> dict:
    path = directory / Path(entry["file"]).name
    if not path.is_file():
        raise ArtifactError(f"Model file {path.name} is missing.")
    if path.stat().st_size > MAX_ARTIFACT_BYTES:
        raise ArtifactError(f"Model file {path.name} is larger than expected.")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != entry["sha256"]:
        raise ArtifactError(f"Model file {path.name} does not match its recorded SHA-256.")
    unknown = set(sio.get_untrusted_types(data=data)) - TRUSTED_TYPES
    if unknown:
        raise ArtifactError(f"Model file {path.name} contains unexpected types: {sorted(unknown)}")
    return sio.loads(data, trusted=sorted(TRUSTED_TYPES))


def load_bundle(directory: Path | str = DEFAULT_DIR) -> Bundle:
    directory = Path(directory)
    try:
        manifest = json.loads((directory / "manifest.json").read_text())
        cards = json.loads((directory / "model_card.json").read_text())
    except (OSError, ValueError) as exc:
        raise ArtifactError(f"Model manifest cannot be read from {directory}: {exc}") from exc
    if manifest["scikit_learn"] != sklearn.__version__:
        raise ArtifactError(f"Models were trained with scikit-learn {manifest['scikit_learn']}, but "
                            f"{sklearn.__version__} is installed. Retrain with: python -m voyageiq_ml.train")
    risk, fuel = manifest["models"]["risk"], manifest["models"]["fuel"]
    return Bundle(RiskModel(_load_estimators(directory, risk), risk["calibration"]),
                  FuelModel(_load_estimators(directory, fuel), fuel["calibration"]), manifest, cards)

# VoyageIQ ML service

Predicts segment and route risk, and route fuel, for candidate routes. Internal service called by the platform backend;
it has no authentication, so do not expose it publicly.

**The models are trained on SYNTHETIC data and are not validated against real voyages.** The metrics only show how well they
recover the generator. Read [docs/MODEL_CARD.md](docs/MODEL_CARD.md) before using any number. The master decides.

## Run
```
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements-dev.txt
.venv/bin/python -m voyageiq_ml          # http://127.0.0.1:8100
.venv/bin/python -m pytest
.venv/bin/python -m voyageiq_ml.train    # about a minute on 4 threads; rewrites artifacts/ and docs/MODEL_CARD.md
docker build -t voyageiq-ml . && docker run --rm -p 127.0.0.1:8100:8100 voyageiq-ml
```

## API
The contract is section 3 of `docs/API_CONTRACTS.md` in the repository root.

| Endpoint | Purpose |
|---|---|
| `POST /v1/predict` | Up to 5 routes of up to 500 segments for one vessel |
| `GET /v1/live` | Process is running |
| `GET /v1/health` | 503 until the models are loaded and their checksums match |
| `GET /v1/models` | Model cards with metrics |

Behaviour the contract leaves open
- `speed_kn` is speed through water. The along-track current changes time, and through it fuel and exposure.
- Without `ref_speed_kn` and `ref_consumption_tpd`, or outside 0.5-1.3 times the reference speed, `fuel.value_t`, `low_t`,
  `high_t` and segment values are `null`, `method` is `not_estimated`, and a warning gives the reason.
- `data_coverage` is the distance-weighted share of the nine weather and ocean inputs. Security level is not counted.
- A segment with neither wave height nor wind speed is rated at least MODERATE. Security level 4 is at least HIGH.
- Contributions include a `calm_reference` entry and add up to the segment score.
- `lon`, `lat`, `month`, `design_draft_m` and `service_speed_kn` do not influence the prediction (`service_speed_kn` only triggers a
  warning).
- Unknown fields are rejected, because a misspelled weather field would otherwise count as missing data.
- Errors: `VALIDATION_ERROR` 400, `PAYLOAD_TOO_LARGE` 413, `MODEL_NOT_READY` 503, `INTERNAL_ERROR` 500.

## Settings
| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `VOYAGEIQ_ML_HOST` | 8100, 127.0.0.1 (image: 0.0.0.0) | Listen address |
| `VOYAGEIQ_ENV` | development (image: production) | `production` turns off `/docs` and the OpenAPI file |
| `OMP_NUM_THREADS` | 4 | Threads per prediction; set it to the CPU limit of the container |
| `VOYAGEIQ_ML_MAX_CONCURRENCY` | 2 | Predictions computed at the same time; others wait |
| `VOYAGEIQ_ML_MAX_BODY_BYTES` | 4000000 | Request size limit |
| `VOYAGEIQ_ML_ARTIFACT_DIR` | `artifacts/` | Model directory |
| `VOYAGEIQ_ML_LOG_LEVEL` | INFO | JSON logs on stdout |

## Model files
Stored with skops instead of pickle, so loading does not run code from the file. SHA-256 and the scikit-learn version are checked
at load. The checksums are not a signature: they catch corruption and mixed-up files, not an attacker who can also edit
`manifest.json`. Changing scikit-learn requires retraining.

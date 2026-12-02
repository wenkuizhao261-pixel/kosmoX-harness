# KosmoX Harness

Project Glass frontend workspace captured on 2 December 2026. Its desktop demonstration used the bundled Core 0.1.8 wheel. The paired Core source includes a separate working-copy update to the resident Skill.

[Research Core](local-core/README.md) · [Desktop host](ai4s-host/README.md) · [Desktop build and launch](ai4s-host/scripts/kosmox/README.md) · [Source revisions](BASELINE.json)

The Windows desktop build expects the sidecar and skill caches described by the desktop scripts. To run the Core independently with Python 3.12:

```
cd local-core
uv sync --locked --python 3.12
uv run --locked python -m unittest discover -s tests -v
```

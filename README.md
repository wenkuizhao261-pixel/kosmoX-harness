# KosmoX Harness

Shared source baseline preceding the independent research-coordination and Project Glass development lines.

[Research Core](local-core/README.md) · [Desktop host](ai4s-host/README.md) · [Desktop build and launch](ai4s-host/scripts/kosmox/README.md) · [Source revisions](BASELINE.json)

The Windows desktop build expects the sidecar and skill caches described by the desktop scripts. To run the Core independently with Python 3.12:

```
cd local-core
uv sync --locked --python 3.12
uv run --locked python -m unittest discover -s tests -v
```

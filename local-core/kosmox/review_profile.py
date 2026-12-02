"""Private child-process pipe: select Codex's API profile for an isolated review."""
import json
import os
from pathlib import Path
import re
import sys
import tomllib
from urllib.parse import urlsplit


def profile():
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    source = home / "config.toml"
    cfg = tomllib.loads(source.read_text(encoding="utf-8")) if source.is_file() else {}
    selected = cfg.get("profile")
    if selected:
        overlay = cfg.get("profiles", {}).get(selected)
        if not isinstance(overlay, dict):
            raise ValueError("Selected Codex profile is unavailable")
        cfg = {**cfg, **overlay}
    name = cfg.get("model_provider", "openai")
    if not re.fullmatch(r"[\w-]+", name):
        raise ValueError("Invalid provider")
    provider = cfg.get("model_providers", {}).get(name, {})
    safe = {k:provider[k] for k in ("name","wire_api","base_url","requires_openai_auth","supports_websockets","env_key") if k in provider}
    if any(type(value) is not (bool if field in ("requires_openai_auth","supports_websockets") else str)
           for field, value in safe.items()):
        raise ValueError("Malformed provider settings")
    if "base_url" in safe:
        url = urlsplit(safe["base_url"])
        if url.scheme not in ("http","https") or not url.hostname or url.username or url.password or url.query or url.fragment:
            raise ValueError("Invalid provider URL")
    result = {"model_provider":name}
    if safe:
        result["model_providers"] = {name:safe}
    if isinstance(cfg.get("model"), str):
        result["model"] = cfg["model"]
    keyname = safe.get("env_key", "OPENAI_API_KEY")
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", keyname) or (keyname != "OPENAI_API_KEY" and
            not keyname.upper().endswith(("_KEY","_TOKEN"))):
        raise ValueError("Unsupported provider credential selector")
    key = os.environ.get(keyname) or os.environ.get("CODEX_API_KEY") or os.environ.get("OPENAI_API_KEY")
    if not key and (home / "auth.json").is_file():
        auth = json.loads((home / "auth.json").read_text(encoding="utf-8"))
        key = auth.get("OPENAI_API_KEY")
    if not isinstance(key, str) or not key:
        raise ValueError("The isolated reviewer needs its configured provider credential")
    return {"config": result, "env": {keyname:key, "OPENAI_API_KEY":key}}


if __name__ == "__main__":
    # This response contains a credential. Exchange only with the local review
    # supervisor over anonymous pipes; never send it to an evidence or log sink.
    if sys.argv[1:] != ["--private-pipe"] or sys.stdin.isatty() or sys.stdout.isatty() or sys.stdin.readline().strip() != "review-runtime":
        sys.exit(2)
    try:
        print(json.dumps(profile(), ensure_ascii=True))
    except (ValueError, OSError):
        sys.exit(1)

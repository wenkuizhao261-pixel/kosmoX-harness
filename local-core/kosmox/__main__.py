"""Command line interface shared by humans and agent harnesses."""
import argparse
import json
import sys
from pathlib import Path

from . import core


def main():
    if sys.argv[1:2] in (["api"], ["mcp"]):
        from .transport import serve
        return serve(sys.argv[1:])
    parser = argparse.ArgumentParser(prog="kosmox", description="Local scientific work and run records")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, description in (
        ("init", "Create or reopen a project"), ("guide", "Read the project standard and skill"),
        ("work", "Create a Work"), ("works", "List the existing Work records in this project"),
        ("register", "Snapshot a four-member Floquet archive"),
        ("run", "Analyze a pinned spectrum"), ("show", "Read a Work or a saved run"),
    ):
        sub = commands.add_parser(name, help=description)
        sub.add_argument("project", type=Path)
        if name == "work":
            sub.add_argument("title")
        if name == "register":
            sub.add_argument("archive", type=Path)
        if name in {"run", "show"}:
            sub.add_argument("work_id")
        if name == "run":
            sub.add_argument("artifact_id")
            sub.add_argument("revision")
            sub.add_argument("--harmonic", type=int, required=True)
            sub.add_argument("--polarization", choices=("all", "TE", "TM"), default="all")
        if name == "show":
            sub.add_argument("run_id", nargs="?")
    args = vars(parser.parse_args())
    command = args.pop("command")
    args["folder"] = args.pop("project")
    handlers = {"init": core.init_project, "guide": core.guide, "work": core.create_work, "works": core.list_works,
                "register": core.register, "run": core.run, "show": core.show}
    try:
        result = handlers[command](**args)
    except (ValueError, OSError, KeyError) as exc:
        details = {"error": str(exc)}
        if isinstance(exc, core.RunFailed):
            details["run_id"] = exc.run_id
        print(json.dumps(details, ensure_ascii=True), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())

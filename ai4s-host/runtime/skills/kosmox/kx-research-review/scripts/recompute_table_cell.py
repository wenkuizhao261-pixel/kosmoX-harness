"""Check one reported count, sum or arithmetic mean from a named CSV column."""
import argparse
import csv
from decimal import Decimal, InvalidOperation
import hashlib
import io
import json
from pathlib import Path


def number(value):
    value = Decimal(value)
    if not value.is_finite():
        raise ValueError("values, reported number and tolerance must be finite")
    return value


def check(args):
    reported, tolerance = number(args.reported), number(args.abs_tol)
    if tolerance < 0:
        raise ValueError("absolute tolerance must be nonnegative")
    content = args.csv.read_bytes()
    reader = csv.DictReader(io.StringIO(content.decode("utf-8-sig"), newline=""))
    fields = reader.fieldnames or []
    if len(set(fields)) != len(fields) or not {args.column, *(key for key, _ in args.where)} <= set(fields):
        raise ValueError("ambiguous or missing CSV columns")
    count = 0
    total = Decimal(0)
    for row in reader:
        if None in row or None in row.values():
            raise ValueError(f"ragged CSV record ending at line {reader.line_num}")
        if all(row[key] == target for key, target in args.where):
            try:
                total += number(row[args.column])
            except (InvalidOperation, ValueError) as err:
                raise ValueError(f"expected a finite numeric {args.column} at line {reader.line_num}") from err
            count += 1
    if not count:
        raise ValueError("no matching observations")
    value = {"count": Decimal(count), "sum": total, "mean": total / count}[args.stat]
    delta = value - reported
    return {"csv": str(args.csv), "sha256": hashlib.sha256(content).hexdigest(), "column": args.column,
            "where": args.where, "statistic": args.stat, "n": count, "recomputed": str(value),
            "reported": str(reported), "difference": str(delta), "abs_tol": str(tolerance),
            "within_tolerance": abs(delta) <= tolerance}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("csv", type=Path)
    p.add_argument("--column", required=True)
    p.add_argument("--where", nargs=2, action="append", default=[], metavar=("COLUMN", "VALUE"))
    p.add_argument("--stat", required=True, choices=["count", "sum", "mean"])
    p.add_argument("--reported", required=True)
    p.add_argument("--abs-tol", required=True)
    try:
        print(json.dumps(check(p.parse_args()), indent=2))
    except (OSError, ValueError, InvalidOperation, csv.Error) as err:
        p.exit(2, f"{err}\n")


if __name__ == "__main__":
    main()

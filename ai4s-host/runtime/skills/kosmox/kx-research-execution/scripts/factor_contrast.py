"""Compute a descriptive four-cell contrast from an explicitly selected CSV slice."""
import argparse
import csv
import hashlib
import io
import json
import math
import platform
import sys
from collections import Counter
from pathlib import Path


def estimate(data, outcome, group, condition, row_id):
    group_col, group_a, group_b = group
    cond_col, level_a, level_b = condition
    required = [group_col, cond_col, outcome] + ([row_id] if row_id else [])
    if len(required) != len(set(required)):
        raise ValueError("Outcome, grouping, condition, and ID columns must be distinct")
    if group_a == group_b or level_a == level_b or not all([group_a, group_b, level_a, level_b]):
        raise ValueError("Choose distinct, nonempty levels within each factor")

    stream = io.StringIO(data.decode("utf-8-sig"), newline="")
    reader = csv.DictReader(stream, strict=True)
    header = reader.fieldnames or []
    if len(set(header)) != len(header) or not set(required).issubset(header):
        raise ValueError(f"Expected unique headings including {required}; received {header}")
    cells = {(g, c): [] for g in [group_a, group_b] for c in [level_a, level_b]}
    excluded, ids = Counter(), set()
    for row in reader:
        if None in row or None in row.values():
            raise ValueError(f"Malformed CSV record ending at line {reader.line_num}")
        if row_id is not None:
            key = row[row_id].strip()
            if not key or key in ids:
                raise ValueError(f"Missing or duplicate record ID at line {reader.line_num}")
            ids.add(key)
        cell = (row[group_col].strip(), row[cond_col].strip())
        if not all(cell):
            raise ValueError(f"Missing grouping or condition label at line {reader.line_num}")
        if cell not in cells:
            excluded[cell] += 1
            continue
        try:
            value = float(row[outcome].strip())
        except ValueError as exc:
            raise ValueError(f"Invalid selected outcome at line {reader.line_num}") from exc
        if not math.isfinite(value):
            raise ValueError(f"Nonfinite selected outcome at line {reader.line_num}")
        cells[cell].append(value)

    missing = [cell for cell, values in cells.items() if not values]
    if missing:
        raise ValueError(f"Insufficient coverage; missing cells: {missing}")
    means = {cell: math.fsum(values) / len(values) for cell, values in cells.items()}
    differences = [means[g, level_a] - means[g, level_b] for g in [group_a, group_b]]
    contrast = differences[0] - differences[1]
    if not math.isfinite(contrast):
        raise ValueError("Contrast outside finite numeric range")
    return dict(
        input_sha256=hashlib.sha256(data).hexdigest(),
        columns=dict(group=group_col, condition=cond_col, outcome=outcome, record_id=row_id),
        selected_rows=sum(map(len, cells.values())),
        cells=[dict(group=g, condition=c, n=len(cells[g, c]), mean=m) for (g, c), m in means.items()],
        excluded=[dict(group=g, condition=c, n=n) for (g, c), n in sorted(excluded.items())],
        group_differences=[dict(group=g, first=level_a, second=level_b, difference=d)
                           for g, d in zip([group_a, group_b], differences)],
        first_group_minus_second=contrast,
        scope="equal-weight descriptive means of the selected rows; no independence or causal inference assessed",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--outcome", required=True)
    parser.add_argument("--group", nargs=3, required=True, metavar=("COLUMN", "FIRST", "SECOND"))
    parser.add_argument("--condition", nargs=3, required=True, metavar=("COLUMN", "FIRST", "SECOND"))
    parser.add_argument("--id", help="Unique record identifier across input rows")
    args = parser.parse_args()
    try:
        result = estimate(args.csv.read_bytes(), args.outcome, args.group, args.condition, args.id)
        result["script_sha256"] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
        result["python"] = platform.python_version()
        result["input_file"] = args.csv.name
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    except (OSError, ValueError, csv.Error, OverflowError) as exc:
        parser.exit(2, f"Analysis failed: {exc}\n")


if __name__ == "__main__":
    main()

---
name: kx-data-inspection
description: Inspect the schema, shape and a bounded sample of a local scientific dataset or large simulation log before a research step, import or handoff. Use for CSV/TSV, NDJSON, Parquet, HDF5, NetCDF, FITS and other formats supported by the bundled probe.
---

# Inspect a research input

Start with the exact file and version supplied by the current Work. Locate the helper relative to this installed skill directory. From the project directory run:

```sh
python "<skill-dir>/scripts/large_file_probe.py" "data/input.csv" --sample 3
```

The helper emits one JSON object on stdout. Read its `error`, `introspection` and format-specific fields as well as the exit code. A missing file, an unsupported reader or a library error can return a diagnostic object even with a successful process exit. A table sample describes a few rows, metadata counts describe the inventory, and a scanned statistic may cover only part of a file. Report which one you inspected.

- For a table, select the columns and row interval needed for the next question. For an array or instrument dataset, capture the dataset path, shape, dtype, slice and units when present.
- Scientific logs can yield parsed values and a tail sample. Keep the original line or quantity name so the downstream researcher can find it again.
- If the format needs an unavailable reader, report the reader and which metadata is still missing. Avoid opening binary data as text.
- Use the appropriate scientific method for interpretation. Pass the project-relative input, version or hash if available, selected range, observed metadata and limitations to that method. Do not assign a new identity or a scientific validity judgment based on a preview.

The desktop data inspector uses the same script and JSON contract. `scripts/large_file_probe.py` is reused from AI4S Workbench's `runtime/skills/core/large-file/large_file_probe.py` under the bundled MIT license in `LICENSE.upstream`.

# Check two published panels or one reported table cell

## Panel comparison

Identify both figure versions, panel labels and any preprocessing the caption discloses. Use a Python environment with Pillow 9.1 or newer. Give both inputs and, when applicable, each panel's crop and the known transform. The origin is the stored raster's upper left. Right and bottom coordinates are exclusive. Crops run before transforms, and repeatable `--transform-b` operations run in command order. Rotations are counterclockwise. Use the same physical scale and declare a channel tolerance before inspecting the difference. [Compare panels](../scripts/compare_panels.py)

```sh
python "<skill-dir>/scripts/compare_panels.py" figure2.png figure4.png --crop-a 25 50 125 130 --crop-b 10 20 90 120 --transform-b rotate-90 --tolerance 0
```

The JSON reports both source file hashes, aligned dimensions, the maximum and mean absolute channel error on a 0–255 scale, the number of pixels with any channel over tolerance, and the enclosing rectangle relative to A's crop. Add the origin of A’s crop to recover coordinates on the original panel. A large rectangle can enclose several small, separated discrepancies. Transparent pixels composite onto white. ICC, EXIF orientation, camera calibration and raw intensities require separate interpretation. Compare high-bit-depth instrument data with the project's quantitative analysis.

A shared reference, scale bar, blank background or duplicated control can explain matching pixels. JPEG compression, relabeling, color conversions and independent exports can change a legitimate match. Report what aligned under the specified transform, how much differed and which original acquisition or transformation record would resolve the scientific question.

## Table-cell recalculation

Identify the table, row, column, unit, cohort, exclusion rule, aggregation and printed precision. For a simple count, sum or unweighted arithmetic mean, select the numeric column from a UTF-8 CSV. Each `--where` selects an exact text value and multiple filters combine with AND. Empty or nonnumeric values in selected rows are errors. Use distinct observations defined by the study, with one eligible observation per row. The tolerance is absolute and in the column's units. [Recompute one cell](../scripts/recompute_table_cell.py)

```sh
python "<skill-dir>/scripts/recompute_table_cell.py" observations.csv --column response_mV --where cohort treated --where include yes --stat mean --reported 4.2 --abs-tol 0.05
```

For two eligible observations of 3.9 and 4.5 mV this returns `n=2`, a mean of 4.2 and zero difference. Record the CSV hash, filter, denominator and delta with the table-cell locator. If the paper reports a weighted estimate, a model-based value, a transformation or a grouped uncertainty, use the project's versioned analysis to reproduce that estimator and record its inputs, command and output. Both helpers return JSON for a completed comparison even when the values disagree. Input errors return a nonzero exit code.

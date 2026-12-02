# Difference in mean changes across two groups and two conditions

The [Python helper](../scripts/factor_contrast.py) uses the Python 3.9+ standard library. Given an agreed scientific goal and group order, it returns (mean(A,L) - mean(A,M)) - (mean(B,L) - mean(B,M)). Units are preserved. Reversing either pair of labels reverses the sign. Resolve column names and levels from the current data dictionary.

Run in the helper directory:

```sh
python factor_contrast.py input.csv --outcome outcome --group material A B --condition setting L M --id sample_id
```

All four requested cells need observations. Input is a UTF-8 CSV with unique column names; surrounding whitespace is trimmed. Quoted fields and line breaks are parsed as CSV. With optional `--id`, every input row needs a nonempty unique record ID. Give repeated measurements distinct record IDs and retain their design-level dependence. Without IDs the tool treats rows separately and infers no independence. Missing or nonfinite target outcomes cause failure. Inspect other valid levels listed as excluded. Preserve stdout JSON on success, stderr and nonzero exit on failure. JSON records source and script hashes, selected fields and levels, coverage, descriptive contrast and environment.

Calibrate first against a hand-worked four-cell example. Compare source counts, direction and units with output. This is an equal-row-weight descriptive contrast. Unequal denominators, exposure times, weights, within-batch matching, causal inference or uncertainty estimates call for an estimator appropriate to the design. A single source can still support a descriptive statement about the measured material, with suitably limited generalization.

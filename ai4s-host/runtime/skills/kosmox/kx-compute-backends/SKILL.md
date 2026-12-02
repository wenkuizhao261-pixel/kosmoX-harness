---
name: kx-compute-backends
description: Submit, inspect, cancel or collect a requested scientific job on an explicitly selected SSH machine, Slurm cluster or Modal account and register the observed outcome in the desktop Runs view.
---

# Run on a compute backend

Use the current project's scripts and inputs and a new result directory for this execution. Choose the backend from the user's request and the host's configured resources. Preserve the distinction between the Work or Task Package, the harness session and each independent execution. A second submission, even of the same code, gets its own job and result directory.

| Backend | Submit and observe | Collect |
| --- | --- | --- |
| SSH | Read the requested machine from `.openscience/compute.json`. Use `-F "<OPENSCIENCE_SSH_CONFIG value>"` when populated for ssh and scp. Stage the named files in a fresh remote directory. Launch a job with a log, PID and saved exit code. | Fetch the actual outputs, log and remote environment manifest. A missing process alone gives no exit status. |
| Slurm | Use the chosen configured host and its SSH config. Submit a versioned job script with `sbatch --parsable`. Keep the scheduler's real job ID. Poll with `squeue -j <id>` and check final State and ExitCode with `sacct -j <id>`. | Fetch that job's output files and scheduler logs. Use `scancel <id>` only for the requested job. |
| Modal | Use the user's configured CLI and versioned image/function. Check `modal --version`, choose the requested resources and a bounded timeout, then use `modal run <workspace-script>`. | Collect the real return data or use `modal volume get` for named volume outputs. Preserve the proven terminal status and available call or app identity. |

For SSH authentication, use the host's `ssh_connect` support when offered. Respect host key verification and report network or identity errors as returned. Use the backend's actual status when monitoring or canceling. Distinguish submitted, running and finished. If cancellation or completion cannot be confirmed, keep that uncertainty in the report.

## Register a completed attempt

From the workspace root run the included helper after fetching the identified results. Replace placeholders with observed values. Supply `--code` once for each script used and `--output` once for each file retrieved, including diagnostic logs for a failed attempt.

```sh
python "<skill-dir>/scripts/record_run.py" --surface hpc --command "sbatch job.slurm" --status ok --host "<configured host>" --job-id "<job id>" --code job.slurm --output "results/<attempt>/output.dat"
```

Use `--surface ssh` for direct execution and `--surface modal` for Modal. Pass `--status failed` for an observed failure, independent of whether the scientific hypothesis holds. Optional `--session-id` takes the current native host session ID if known (`.openscience/session.txt` on this host). Include elapsed milliseconds or actual resource use only when observed. For SSH, `--env-file` accepts a fetched manifest with a Python version line, a `PLATFORM=...` line and an optional `--- pip freeze ---` section. Pin environment details in the job script or Modal image where possible.

The helper appends to `.openscience/remote-runs.jsonl` for the existing Runs view and rejects a previously recorded output path. It warns about absent files. Correct collection gaps before reporting successful delivery. This native record can be referenced by the project's research record. It supplies execution evidence, while the project's scientific checks and feedback retain their own meaning.

`scripts/record_run.py` is the MIT helper shared by AI4S Workbench's remote-compute and modal-run implementations. See `LICENSE.upstream`.

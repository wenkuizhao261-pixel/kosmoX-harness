# Deliver a repeatable experiment

For a single control, reuse the existing Work, method and input locator. Allocate a new run/output path even if the same model file or program ran yesterday. For a complete experiment package, deliver the design rationale, data locator and version, executable code, dependencies, parameters and seeds when relevant, result tables, and a brief account of checks. Reuse the project's existing structure. Add plots only where they answer the question.

Record exactly how someone can run the job again, from which directory, with what dependencies and how to read the decisive output. Mark each dataset as measured, received, simulated or illustrative. Keep missing inputs explicit. If computation is unavailable deliver the runnable preparation and identify the unexecuted step. A synthetic test exercises the procedure and its expected boundary. Record its outputs separately from research measurements.

Reopen an output, reproduce one decisive value and compare it with the predeclared check or independent control. Describe execution error, scientific negative result and limited quality separately. Link the observed failure to this version, conditions and reuse advice. For a selected remote backend follow [compute and retrieval](../../kx-compute-backends/SKILL.md). A retry gets its own run. Keep the preceding evidence available.

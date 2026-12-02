# Default workbench skills

The desktop, gateway and CLI use the same OpenCode catalog. The bundle contains 17 KosmoX skills and five external skills. The project's adopted `kosmox-project-research` guidance is stored with its Work records and loaded from that project. It has no second global entry.

| Requested deliverable | KosmoX skill |
| --- | --- |
| Decide what to investigate, or coordinate a commissioned study | kx-research-exploration |
| Position a contribution relative to earlier work | kx-research-positioning |
| Find sources, read one primary study, or compare a corpus | kx-literature-search, kx-study-reading, kx-literature-synthesis respectively |
| Select a method or control, execute it, or explain a result | kx-research-design, kx-research-execution, kx-results-interpretation respectively |
| Establish an argument or draft/revise the text | kx-scientific-argument, kx-manuscript-writing |
| Choose what a figure should show, then render an adopted view | kx-figure-architecture, kx-figure-production |
| Audit a manuscript, scientific claim, code, calculation or source | kx-research-review |
| Operate a desktop window, pane or native session | kx-host-controls |
| Inspect a large file and fetch a bounded sample | kx-data-inspection |
| Submit and record a selected SSH, Slurm or Modal run | kx-compute-backends |
| Render a research outline | kx-outline-render |

The 13 scientific entries derive from the KosmoX scientific skills 0.7.4 archive, SHA-256 `b3e945a2747bd4ca5f07ff8ef7cbc9dec645f1f2673d366d9905e6765cb82f78`. Their supporting files and cross-skill links ship together. The desktop adds scoped handoffs, export and read-back procedures, and reviewer integration. The four host skills call the existing native tools through separate, scoped instructions. Reused AI4S scripts and the Matplotlib fallback style carry upstream MIT notices.

Tauri and the CLI packager map `runtime/skills/kosmox/` to `skills-kosmox/`. The other packs are Anthropic's `docx`, `pdf`, `pptx`, `xlsx` in `skills-office/` and the version-matched `open-science-browser` in `skills-agent-browser/`. External packs retain their original per-skill license files. The legacy `core/` directory is source history and is excluded from the bundle.

Each provision checks the declared skill names and copies changed trees to the private OpenCode profile. Previous managed directories and local changes to a replaced entry can be recovered in the runtime's `skill-backups/`. Unrelated installed skills and project-local skills are outside the retirement list. Use `osd provision-skills --help` to update a specific profile offline. In an adopted project, the desktop's reviewer and survey commands use the installed catalog. Restart the desktop runtime to refresh its skill discovery cache.

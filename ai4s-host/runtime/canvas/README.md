# KosmoX Work Canvas

The desktop Vite build and development server serve the same offline board at
`/dim0/`. The persisted document schema, work-scoped bridge channel, and
renderer URL continue to open existing Work pages. The shell supplies the
KosmoX title and the Shenyan Studio application icon. Sheet and widget exports
keep the researcher's filename. Third-party license and copyright notices
are included alongside the renderer.

`board.tar.gz` contains the verified native canvas build. The archive,
upstream commit, integration patch, and unmodified notices are pinned in
`manifest.json`. The package builds without downloading a board or finding
an adjacent study checkout. From the host root:

```sh
pnpm --filter @ai4s/desktop build
node scripts/kosmox/canvas-bundle.mjs --verify-dist apps/desktop/dist
```

On Windows, `scripts/kosmox/Build-Desktop.ps1 -FusionPreview` builds the
separate desktop edition in `target/kosmox-fusion-v1/debug`. Open
`scripts/kosmox/Open-Fusion-Workbench.cmd` to use it. After a successful
native check, the shortcut opens the sample profile with the “Optical
transmission” Work. Select “Continue this work” on the research home to
enter its board. Pass `--empty` to use your dedicated preview profile, or
set `KOSMOX_FUSION_PROFILE` to an existing preview profile directory.
The launcher makes the bundled research Python available to the
Notebook kernel. To run the native acceptance check, set
`KOSMOX_TEST_SPECTRUM` to the test corpus's `uniform_tensor` directory
and `KOSMOX_PLAYWRIGHT` to the installed `playwright-core` package.
Then run `node scripts/kosmox/check-fusion-window.cjs` with an output
directory as its argument. It opens a temporary project under that
directory and writes the desktop receipt and screenshot there.

To reproduce the engine build, check out the commit identified in
`manifest.json` from `https://github.com/vcmf/dim0`. Apply
`git -c core.autocrlf=false apply /absolute/path/to/upstream-work.patch`
from that repository's root, followed by `git -c core.autocrlf=false apply /absolute/path/to/board-readers.patch`.
The second patch mounts the desktop's material readers inside native canvas nodes and
preserves native node IDs for connectors, annotations and archived selections.
Use Linux, Node 22.17.0, and npm 10.9.3. Run
`npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund`
in `webui/`, using the lockfile's package versions and integrity fields.
Run Vite first with `vite.mini-app.config.ts`, then with
`vite.kosmox.config.mjs`. The latter writes the distribution beneath
`../../../../outputs/dim0-native-board/board` relative to `webui/`.
The release archive contains the contents of that build directory under
`./` using regular-file/directory ustar records with gzip compression.
Verify generated JS, CSS, fonts, and mini-app assets by file digest when
updating the archive. Keep `LICENSE-Dim0` and regenerate
`THIRD-PARTY-NOTICES.txt` using the upstream overlay's
`webui/kosmox-notices.mjs` and the installed dependencies.

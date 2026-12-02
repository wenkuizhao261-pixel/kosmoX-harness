---
name: kx-outline-render
description: Turn an existing Markdown hierarchy into a local expandable research outline or an exportable mind map in HTML, SVG, PNG, PDF or WebP. Use for a project tree, outline or handoff diagram with supplied labels and ordering.
---

# Render an outline

Use this after the Work has an agreed outline or project structure to show. Preserve the source's labels, order, language and depth. For an outline synthesized from several artifacts, prepare and retain a Markdown outline with its source references before rendering.

The input accepts Markdown headings and indented unordered or numbered list items. A heading opens a section and a list nests under its current heading. A document containing an unordered list alone is also supported. Convert prose to an explicit outline before rendering it. Put outputs beside the research artifact or in a new output directory for this revision.

```sh
python "<skill-dir>/scripts/render_outline.py" outline.md --output work/outline.html
python "<skill-dir>/scripts/render_outline.py" outline.md --output work/outline.svg
python "<skill-dir>/scripts/render_outline.py" outline.md --output work/outline.png
python "<skill-dir>/scripts/render_outline.py" outline.md --output work/outline.pdf
```

HTML provides expandable sections. SVG provides a scalable static tree. PNG and PDF export the complete tree through a locally installed Chromium browser. If it is outside the usual installation paths, pass `--browser "<executable>"`. The script requires no web resources.

For a shareable bundle, supply the original export options:

```sh
python "<skill-dir>/scripts/render_outline.py" --md outline.md --output-dir work/outline --title "Research plan" --theme editorial --layout-distribution balanced --scale 2 --pdf-mode vector --compressed-image-format webp --compressed-image-quality 85
```

Choose from `air`, `editorial`, `midnight`, `zen`, `prism` and `orthogonal` palettes. `single-right` keeps one tree column and `balanced` splits the branches into two columns in reading order. `--scale` controls bitmap pixel density. A bundle produces HTML, PNG and PDF. WebP and raster PDF additionally require Pillow. Single-file PDFs default to vector mode, and bundles default to raster PDF. For very large diagrams use HTML or SVG to retain navigability. Open the exported file and check branch order and legibility. Return the input and output paths as part of the Work's artifacts.

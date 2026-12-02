# Inspect text, collisions and alignment at printed size

Use the [PDF figure inspector](../scripts/check_figure_pdf.py) on the actual delivery: a stand-alone figure, a page region or the figure placed in a manuscript. Obtain column width, type minimum and tolerances from the applicable official specification or the author's chosen layout. The numbers below are examples. Use Python 3.9+ and PyMuPDF 1.24–1.x; if available, substitute `uv run --no-project --with "pymupdf>=1.24,<2" python` for `python`. If the parser is unavailable, identify what the visual check can assess.

**Where and how big?** From the skill directory run the commands below. An 8 pt label in a 160 mm export becomes 4 pt when placed proportionally at 80 mm. Specify final figure width, not page width. For an embedded figure, use its actual page and region without scaling a second time. Region coordinates are displayed-page left, top, right, bottom in PDF points (72 per inch) from the top left, not screenshot pixels.

```sh
python scripts/check_figure_pdf.py figure.pdf --print-width-mm 86 --min-pt 6 --preview first-proof.png --out first.json
python scripts/check_figure_pdf.py manuscript.pdf --page 4 --region 44 120 288 283 --min-pt 6 --preview placed.png --out placed.json
```

Sort `word_runs` by `print_pt` and inspect words at their coordinates. Evaluate tick, panel-letter, footnote and superscript roles separately. Without `--min-pt` the tool still measures sizes. Inspect actual glyphs and width/height when stretching, skewing or mathematical typesetting makes a single font size misleading.

**Locate collisions in pixels.** In `findings`, `word` and `other_word` identify words and boxes, `stroke_seq` and `shape_seq` identify draw order. Compare flagged positions in the preview, actual output and source. Look for intersecting word boxes, out-of-region text, a line crossing a word interior, text crossing a bitmap or fill boundary, or a later rectangle covering it. A clear subscript or labeled legend swatch can legitimately overlap boxes; record the relevant figure and exception. Move or space labels that obscure data; preserve points, minus signs and minimum legibility.

Text drawn as paths, embedded inside a raster or represented by hidden OCR cannot establish true print font sizes. Pure raster/no legible text returns `unassessable`; mixed pages return `text_status=text-layer-only` and `raster_boxes_pt`, which need visual inspection. Curves, nonrectangular fills, transparency, complex clipping, glyph shapes and intersecting data can escape geometric screening. Inspect actual edges, rare points, color and reading order at matched width.

**Align the right frames.** From the first JSON obtain `pdf_sha256`, page and `frames_pt`. Each frame ID identifies an individually drawn rectangle. Compare with the preview to distinguish *data region* from layout border, colorbar or legend. Group only comparable regions; a parent and intentional inset can legitimately differ. Replace example frame IDs 0 and 2 with the actual inspected ones:

```json
{
  "pdf_sha256": "full digest from first report",
  "page": 1,
  "panels": {"a": {"frame": 0}, "b": {"frame": 2}},
  "groups": [{"ids": ["a", "b"], "compare": ["top", "bottom", "width"], "tolerance_pt": 1}]
}
```

Run `python scripts/check_figure_pdf.py figure.pdf --print-width-mm 86 --min-pt 6 --layout layout.json --out checked.json`. Compare `left / right / top / bottom / width / height`. With three or more panels use `gap-x` with IDs left to right or `gap-y` with IDs top to bottom. Inspect `values_print_pt`, `spread_print_pt` and `suspect` at final physical size. Correct the deviant boundary rather than changing the scientific axis limits. When the exact PDF has no rectangle, the exporter may supply `{"bbox_pt":[left,top,right,bottom]}`; label this exporter-derived, not independent PDF evidence. Re-obtain coordinates after crop, placement, rotation or a changed canvas. Unbound geometry cannot support an alignment verdict.

**Interpret the result.** `alignment:null` means untested. A stale hash, invalid panel or tool error exits 2; discard old results. Suspects or unassessable text exit 1. Exit 0 means no supplied rule fired under these conditions. Keep the report, matching PDF, local magnifications and decisions on exceptions/fixes. Re-export, bind the new digest and frames and rerun for the revised version. Geometry alone does not establish that readers distinguish the control or understand its evidential strength.

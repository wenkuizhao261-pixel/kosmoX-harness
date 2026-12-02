# Make the chosen figure readable at its delivery size

Honor the project's or journal's established style and dimensions. For an unstyled Matplotlib figure the [bundled style](../assets/openscience.mplstyle) provides a fallback. Apply it inside a local style context, then apply the user's overrides. It is a rendering asset, with its original MIT notice in LICENSE.upstream.

Set the intended single- or double-column width in physical units before export. At that width inspect the smallest tick, legend, panel label, line and uncertainty band. Check redundant encodings for visually similar series and inspect the final PDF/SVG or raster at its placed size. Check that the file bounding box, resolution and fonts match the destination. Preserve editable source, input versions and actual rendered export used in the manuscript. Record failed read-back or missing data. When changing only a label, keep data transforms and the adopted view fixed.

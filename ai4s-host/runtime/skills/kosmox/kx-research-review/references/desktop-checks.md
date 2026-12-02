# Verify a claim in the desktop reviewer

Select the actual output version and inspect the smallest set of materials that could settle the finding. Reopen input, script, export and cited source as appropriate. Give paths and locators that another reviewer can follow.

| Check | Use | Evidence to retain |
| --- | --- | --- |
| Domain errors in code or notebooks | Run [domain_check.py](../scripts/domain_check.py) on named files. Inspect each match with surrounding code and assumptions. | Source lines, scientific effect, a counterexample or a check that would close it |
| Statistics and plan deviations | Run [stats_integrity_check.py](../scripts/stats_integrity_check.py) from the project on the agreed files. Recompute an influential statistic with its actual denominator, units, uncertainty convention and exclusions. | Plan revision, reported and observed numbers, material or unresolved requirement |
| Citation, numerical or image provenance in a PDF | Use [pdf_extract.py](../scripts/pdf_extract.py) to locate text. Resolve primary references, open figure pages and inspect the original panel and caption. Text extraction alone cannot verify an image. | DOI and version, page/panel, observed values, crop/transform and original material needed |
| Figure panels and table values | Use the [panel comparison and cell recalculation examples](panel-and-cell-checks.md) on the named files. | File hashes, panel or table-cell locator, comparison settings, sample count and measured discrepancy |
| Logical integrity | Trace the critical inference to its control or assumption and look for a contrary case. | Observable evidence, plausible alternatives and a test |

When invoked as the desktop reviewer, return a brief summary followed by exactly one final fenced block tagged review. Its JSON has findings and note. Each finding carries level (error, warn or ok), check (citation, number, figure, domain or integrity) or a short tag, title and evidence. An empty list records the files and scope actually inspected. Follow the active reviewer agent's output contract. A clean run is limited to the rules and inputs checked. The domain checker, statistics checklist and PDF extractor retain their original MIT notice in LICENSE.upstream.

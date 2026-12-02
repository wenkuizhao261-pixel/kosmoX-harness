# Search and check coverage for an open-topic long review

Use this method when the assignment promises a full review with field-level coverage. For two named papers, a bounded paragraph or copyediting, work directly on that scope. For an existing project inspect the verified bibliography, dates and question before adding to it.

## Define the temporal promise

Record the as-of date, the relevant publication date (first online, journal issue or creation of historical material, as appropriate), and the decision the reader needs. For a **broad open-topic long review**, verify at least **60 distinct bibliographic works** before assembling the manuscript; **100+** is a broad-coverage target, not the minimum number of scientific observations. A limited archive, a narrow question or a closed corpus can warrant a different target. Record the rationale before applying it. Link preprint and journal editions as a work; date a finding to an early edition only if that edition contains the decisive evidence. Separately establish independence of the underlying studies.

| Request | Query and coverage target |
|---|---|
| Current year, latest results or the past twelve months | Translate the request into inclusive dates. Date-filter each major branch and sort by publication date descending, then also by relevance to recover foundations. Default: at least 70% of works in the requested window. |
| Rapidly changing field without a requested window | Use the as-of year and two preceding years; default 60% in that window. Sample each method family to see whether this year's evidence changes the previous account. |
| Mature topic balancing recent and historical work | Default 40% from the last three calendar years. Keep origins, definitions, key counterexamples and legacy data still used. |
| History of a concept, dispute or instrument | Set meaningful period boundaries, then follow originals across each change in concept, tool or evidence. Test historical names, preservation and publication opportunities in apparently empty periods; a recency share is inappropriate. |

For a recent/fast-moving window that includes the as-of year, once April is reached, also check for at least 5% in that year. For a retrospective cutoff or historical timeline this extra check does not apply. Resolve rolling or day-specific boundaries from the actual publication record, not just the year; state if unresolved. Indexes support different date fields (submission, print or modification); record the one used. A commissioned or registered protocol takes precedence.

## Design 12–20 distinct search angles

An angle is a question that could change the candidate set. For each note the gap, most suitable source and how a successful search would be recognized. Start from the first 12 angles below; split consequential branches up to 20 or combine redundant angles with a reason. Replace irrelevant categories with field-specific evidence types.

| Angles | Search move and retention test |
|---|---|
| 1 earliest definition; 2 former name, translation or classification | Follow a recent review to its first citation, then search the period's terminology and inspect what the original definition covered. |
| 3 main method families; 4 competitors and neighboring traditions | Search each family's own terms, then the observable rather than the method. Retain work that addresses the same question. |
| 5 studied objects/materials; 6 setting, geography or scale | Search the usual object and a boundary object. Would extrapolating between them change the conclusion? |
| 7 independent observation/primary source; 8 reanalysis or recoding of the same material | Follow figures, data IDs, archive numbers and protocols to the underlying source. Separate a new observation from a new representation. |
| 9 theoretical assumptions or boundaries; 10 failures, negative findings or disputes | Seek the result that could overturn the working classification, then check the assumption or exception in situ. |
| 11 closest review and its cutoff; 12 later comments, corrections and independent checks | Inspect the older review's inclusion population. Pursue challenges, replies, supplemental versions and replications of load-bearing claims. |
| 13 standards/catalogs; 14 latest preprint and version of record; 15 tools/code/reproducibility; 16 routes into adjacent disciplines | Use where pertinent. Repeat recent filters by branch; for historical claims search period-specific language and the earliest version that contains the evidence. |

**Constructed search example (not an executed search).** For the history of estimating pottery firing temperature, try `("pottery" OR "ceramic vessel") AND ("firing temperature" OR "thermal history")` in a broad metadata index. If industrial firing dominates, restrict object and phrase fields or add an artifact or calibration reading. For too few hits, drop the modern instrument name and use a former phase name or spelling from an original methods section in specialist literature and catalogs. Use a known primary work as a test: if its ID works but the query misses it, change terms; if its ID also fails, change index or follow citations. For a recent update an endpoint may accept `from-pub-date:YYYY-MM-DD,until-pub-date:YYYY-MM-DD`; a Crossref works query uses `filter` with `sort=published&order=desc`. Historical recovery also requires reading the citations to key reviews. Log queries actually submitted, fields, sorting, date limits, retrieval date, pagination and point of entry.

## Convert search batches into a verifiable bibliography

1. Choose the angle most likely to change the framework. Open a small batch, e.g. 5–15 candidates. Record retrieved, excluded, pending access and unvisited pages. Verify identity from a publisher, author archive, data repository or authoritative catalog. Label abstract-only records.
2. Normalize identifiers, compare titles/authors, check version notices. Retain the decision-relevant changes in supplements, corrections and reanalyses. Save a stable key, creator, title, year, venue, URL/catalog number, discovery angle, version and locator for each central work. Distinguish a seed from a new hit. Save accepted records to the existing bibliography and their scientific role to the same evidence register before starting the next batch.
3. Check each branch for primary evidence, the strongest objection, date window and population coverage. Move to different terms, collections or citation chains when a new batch returns only the same evidence. A language or archival gap matters if it could change the inference; report it rather than filling the cell with unrelated background. Resume from the first unverified item.
4. Before assembling a broad draft, run the [bibliography coverage checker](../scripts/check_bibliography_coverage.py). After drafting, verify undefined references, figure-caption references and versions with the actual renderer. Counts, date shares and formatting indicate production coverage, not independence or exhaustiveness. For a systematic review use its actual protocol and screening records as well.

```text
python check_bibliography_coverage.py bibliography.bib --profile recent --start-year 2025 --end-year 2026 --as-of 2026-11-23
python check_bibliography_coverage.py bibliography.bib --profile fast --as-of 2026-11-23
python check_bibliography_coverage.py bibliography.bib --profile timeline --as-of 2026-11-23
```

Invoke the bundled script at the path linked above. It reads UTF-8 BibTeX and emits JSON with citation keys, year counts, numerators/denominators, thresholds and failures; retain stdout. Exit 0 means the numerical conditions pass, 1 means a condition failed, and 2 means invalid input or options. Whole-year counting cannot verify a precise day boundary. The as-of date sets the current year and April rule; timeline mode reports years and applies only the size threshold. If the protocol overrides `--min-count` or `--min-window-percent`, document why. Check version identity, duplicates without DOIs, period coverage and authenticity in the originals; those are not inferences from the checker.

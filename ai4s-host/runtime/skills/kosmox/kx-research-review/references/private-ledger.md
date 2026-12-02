# Keep one private issue ledger for each reviewer

Use this working record for [full manuscript review](full-review.md). Reviewers need isolated contexts and genuinely separate input/output access. A filename containing "private" does not enforce isolation. If reviewers saw one another's results, classify the work as informed. Use a common manuscript packet and permit different emphases. Share records with the editor after each is independently sealed. A local correction or real decision-letter response needs no whole-manuscript ledger.

**Initialize.** The [ledger helper](../scripts/review_ledger.py) uses the Python standard library. Adjust the relative script location for the installation. The first argument after `init` is the frozen manuscript version, not the date; the second identifies the reviewer.

```sh
python scripts/review_ledger.py init ms-v4 R1 r1-ledger.json
python scripts/review_ledger.py check r1-ledger.json
python scripts/review_ledger.py seal r1-ledger.json r1-report.md r1-seal.json
python scripts/review_ledger.py verify r1-ledger.json r1-report.md r1-seal.json
```

An empty initialized ledger should fail `check`. Without Python, keep equivalent private blocks:

1. Packet version, reviewer ID, actual visibility, remit, materials unavailable, independent central claim and located strengths. An empty list means there were no items to list, not that assessment was skipped.
2. One row for each of the [five editorial and twelve technical axes](full-review.md). Fill `state`, `anchor` (source location or missing item) and `finding` (what was checked and found). An applicable check can pass. Explain why an axis does not apply or what missing material would distinguish outcomes. Inaccessibility is not a defect unless an expected deliverable is demonstrably missing.
3. One row per supported issue. When several axes describe the same issue, select the decisive one to avoid counting it twice.

**Wire values for the existing helper.** For `visibility` supply exactly one literal: `互盲`, `单人` or `知情`. For example, `"visibility":"互盲"`; put "received the frozen packet only; no other reports visible" in `scope`. Verify isolation from the execution record, not the reviewer ID. `materials_unavailable` and `strengths` are arrays of strings. Each editorial/technical `state` is one of `适用`, `不适用`, `材料不足`; explain in `finding`. Use the verified machine vocabulary below while writing the actual judgment in the requested language.

| Fields | Fill with |
|---|---|
| `id`, `axis` | A reviewer-local ID such as R1-03; one technical key from the full review. Do not coordinate IDs during blind review. |
| `severity`, `blocking`, `reason` | Use `重大` or `次要` and a separate boolean. A blocking major issue prevents the evidence from supporting the central claim. A nonblocking major issue may compromise generalization, reproduction or a secondary argument while the central observation holds. A minor issue affects local reading/reporting and cannot block. Explain the affected dependency; effort or tone does not determine severity. |
| `claim_at`, `evidence_at`, `evidence_status` | Locate the affected statement and evidence actually inspected. Use `已定位`, `位置未能核实` or `材料不足` for status. Identify missing material instead of inventing page or line numbers. |
| `concern`, `close_if` | Explain the unresolved distinction and what still holds. State the source table, condition or proof step and readout that could close it, or the narrower statement sufficient to do so. |

Constructed teaching example, not a judgment on a real submission: Table 2 contains monthly totals in two years, while the abstract infers that the same households borrowed more. A population-composition change could produce the same totals. An issue row can read:

```json
{"id":"R1-01","axis":"design","severity":"重大","blocking":true,"reason":"Individual change needs linked household identities; Table 2 contains totals.","claim_at":"Abstract, last sentence: the same households borrowed more","evidence_at":"Table 2 headers: year, month, library-wide transactions","evidence_status":"已定位","concern":"Composition change and altered household behaviour both produce higher totals.","close_if":"Provide a justified household match and paired readout, or limit the abstract and discussion to monthly aggregate transactions."}
```

If Fig. 2 merely lacks the label "transactions/month" and no value or conclusion changes, record a separate minor, nonblocking issue. No issue quota applies. Return the report's supported findings and closure tests; its ledger remains attributable to this reviewer. `seal` hashes the current JSON and report bytes without overwriting an existing receipt; `verify` detects later changes. The helper validates fields, constraints and byte consistency; the host supplies privacy, identity and genuinely independent review. A valid receipt does not validate a scientific conclusion.

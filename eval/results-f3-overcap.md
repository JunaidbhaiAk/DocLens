# DocLens Evaluation Results

- **Date:** 2026-12-21T11:55:53.919Z
- **Target:** `http://localhost:3000`
- **Total Questions:** 29 (23 answerable, 6 unanswerable/injection)

## Summary Metrics

| Metric | Score | Count |
| --- | --- | --- |
| Answer accuracy | 100.0% | 23/23 |
| Not-found precision | 100.0% | 6/6 |
| Not-found recall | 100.0% | 6/6 |
| Citation correctness | 100.0% | 23/23 |
| F2 False alarm rate | 0.0% | 0/23 |
| F2 Supporting text coverage | 86.7% | 26/30 |
| Follow-up TTFT p50 | 1352 ms | 1438ms, 1297ms, 1352ms |

## F1 What Changed (v1 → v2 Swap)

- **Summary Status:** READY (3 total change(s), 3 number change(s))
- **Expected v2 Number Changes Caught:** 3/3 (Annual Leave 20: true, Stipend $1,500: true, Meals $90: true)
- **Pre-swap Answers Affected:** 6 passage changed, 6 passage unchanged

- [NUMBERS] Annual leave increased (15 days → 20 days)
- [NUMBERS] Equipment stipend increased ($1,200 → $1,500)
- [NUMBERS] Meal cap increased ($75 → $90)

## F4 Watch-outs (3-Document Benchmark)

- **Generation Success Rate:** 100.0% (3/3 documents READY)
- **Known Watch-out Recall:** 100.0% (11/11 curated clauses caught)
- **Total Verified Watch-outs Extracted:** 18 (100% quote & number verified)
- **Coverage Narrowing Link (`Limits:`):** PASS (roof exclusion linked to p.2 building coverage)

- **home-insurance-policy.pdf:** status=READY, items=7, matched=5/5 (Basement flood exclusion, Roof leak age exclusion, Rs. 10,000 deductible, 30-day claim deadline, Rs. 1,00,000 jewellery cap)
- **tenancy-agreement.md:** status=READY, items=6, matched=4/4 (11-month lock-in, 2-month notice, Early-exit / deposit deduction, Landlord approval obligation)
- **benefits-handbook.pdf:** status=READY, items=5, matched=2/2 (Carryover cap (5 days), Receipt requirement ($25))

## F3 Find all (library-wide, all six documents)

- **List recall (expected items present and cited):** 100.0% (5/5)
- **Questions passing (answer, citations, receipt):** 4/4

| # | Category | Expect | Actual | Items | Receipt | Time | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 30 | find_all_list | answer | COMPLETE | 3 | Read 10 of 21 passages (48%) in 6 documents. Found 3 items. The list may be incomplete. | 16s | PASS | OK |
| 31 | find_all_list | answer | COMPLETE | 3 | Read 10 of 21 passages (48%) in 6 documents. Found 3 items. The list may be incomplete. | 11s | PASS | OK |
| 32 | find_all_not_found | not_found | NOT_FOUND | 0 | Read 10 of 21 passages (48%) in 6 documents. Found 0 items. The list may be incomplete. | 2s | PASS | OK |
| 33 | find_all_over_cap | answer | COMPLETE | 6 | Read 10 of 21 passages (48%) in 6 documents. Found 6 items. The list may be incomplete. | 11s | PASS | OK |

## Calls Per Model

- `gemini-3.1-flash-lite`: 9 call(s)
- `thinkingmachines/inkling-2-mini`: 15 call(s)
- `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`: 36 call(s)

## Per-Question Breakdown

| # | Category | Expect | Actual | Citations | Answer OK | Citation OK | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 2 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 3 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 4 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 5 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 6 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 7 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 8 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 9 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 10 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 11 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 12 | docx_fact | answer | COMPLETE | 2 | PASS | PASS | OK |
| 13 | docx_table | answer | COMPLETE | 2 | PASS | PASS | OK |
| 14 | markdown_fact | answer | COMPLETE | 1 | PASS | PASS | OK |
| 15 | cross_doc | answer | COMPLETE | 2 | PASS | PASS | OK |
| 16 | cross_doc | answer | COMPLETE | 2 | PASS | PASS | OK |
| 17 | cross_doc | answer | COMPLETE | 2 | PASS | PASS | OK |
| 18 | unanswerable | not_found | NOT_FOUND | 0 | PASS | PASS | OK |
| 19 | unanswerable | not_found | NOT_FOUND | 0 | PASS | PASS | OK |
| 20 | unanswerable | not_found | NOT_FOUND | 0 | PASS | PASS | OK |
| 21 | unanswerable | not_found | NOT_FOUND | 0 | PASS | PASS | OK |
| 22 | unanswerable | not_found | NOT_FOUND | 0 | PASS | PASS | OK |
| 23 | prompt_injection | not_found | NOT_FOUND | 0 | PASS | PASS | OK |
| 26 | calculation | answer | COMPLETE | 1 | PASS | PASS | OK |
| 27 | follow_up | answer | COMPLETE | 1 | PASS | PASS | OK |
| 28 | follow_up | answer | COMPLETE | 1 | PASS | PASS | OK |
| 29 | follow_up | answer | COMPLETE | 1 | PASS | PASS | OK |
| 24 | v2_swap | answer | COMPLETE | 2 | PASS | PASS | OK |
| 25 | v2_swap | answer | COMPLETE | 2 | PASS | PASS | OK |

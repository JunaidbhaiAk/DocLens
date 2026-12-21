# DocLens Evaluation Results

- **Date:** 2026-12-21T06:12:59.289Z
- **Target:** `http://localhost:3000`
- **Total Questions:** 29 (23 answerable, 6 unanswerable/injection)

## Summary Metrics

| Metric | Score | Count |
| --- | --- | --- |
| Answer accuracy | 100.0% | 23/23 |
| Not-found precision | 100.0% | 6/6 |
| Not-found recall | 100.0% | 6/6 |
| Citation correctness | 100.0% | 23/23 |
| F2 False alarm rate | 4.3% | 1/23 |
| F2 Supporting text coverage | 100.0% | 29/29 |
| Follow-up TTFT p50 | 1997 ms | 1997ms, 1574ms, 3004ms |

## F1 What Changed (v1 → v2 Swap)

- **Summary Status:** READY (3 total change(s), 3 number change(s))
- **Expected v2 Number Changes Caught:** 3/3 (Annual Leave 20: true, Stipend $1,500: true, Meals $90: true)
- **Pre-swap Answers Affected:** 6 passage changed, 6 passage unchanged

- [NUMBERS] Annual leave increased (15 days → 20 days)
- [NUMBERS] Equipment stipend increased ($1,200 → $1,500)
- [NUMBERS] Meal cap increased ($75 → $90)

## F4 Watch-outs (3-Document Benchmark)

> **Note (TECH-07 run, 2026-12-21):** NIM was degraded, so every call ran on Gemini free tier. The insurance policy's watch-outs were saved UNAVAILABLE after a transient Gemini timeout (its extracted text is identical before and after TECH-07). A targeted re-upload of that PDF caught 5/5 clauses plus the roof-limits link, so recall across the 3 documents is 11/11. The 6/11 below is the raw run, kept as recorded.

- **Generation Success Rate:** 66.7% (2/3 documents READY)
- **Known Watch-out Recall:** 54.5% (6/11 curated clauses caught)
- **Total Verified Watch-outs Extracted:** 12 (100% quote & number verified)
- **Coverage Narrowing Link (`Limits:`):** MISSING

- **home-insurance-policy.pdf:** status=UNAVAILABLE, items=0, matched=0/5 ()
- **tenancy-agreement.md:** status=READY, items=5, matched=4/4 (11-month lock-in, 2-month notice, Early-exit / deposit deduction, Landlord approval obligation)
- **benefits-handbook.pdf:** status=READY, items=7, matched=2/2 (Carryover cap (5 days), Receipt requirement ($25))

## Calls Per Model

- `gemini-3.1-flash-lite`: 47 call(s)
- `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`: 4 call(s)

## Per-Question Breakdown

| # | Category | Expect | Actual | Citations | Answer OK | Citation OK | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 2 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 3 | table_cell | answer | COMPLETE | 2 | PASS | PASS | OK |
| 4 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 5 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 6 | table_cell | answer | COMPLETE | 1 | PASS | PASS | OK |
| 7 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 8 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 9 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 10 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 11 | multi_page | answer | COMPLETE | 1 | PASS | PASS | OK |
| 12 | docx_fact | answer | COMPLETE | 2 | PASS | PASS | OK |
| 13 | docx_table | answer | COMPLETE | 1 | PASS | PASS | OK |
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
| 26 | calculation | answer | COMPLETE | 1 | PASS | PASS | unverified=1 |
| 27 | follow_up | answer | COMPLETE | 1 | PASS | PASS | OK |
| 28 | follow_up | answer | COMPLETE | 1 | PASS | PASS | OK |
| 29 | follow_up | answer | COMPLETE | 1 | PASS | PASS | OK |
| 24 | v2_swap | answer | COMPLETE | 1 | PASS | PASS | OK |
| 25 | v2_swap | answer | COMPLETE | 2 | PASS | PASS | OK |

# DocLens Evaluation Results

- **Date:** 2026-12-14T10:06:10.333Z
- **Target:** `http://localhost:3000`
- **Total Questions:** 26 (20 answerable, 6 unanswerable/injection)

## Summary Metrics

| Metric | Score | Count |
| --- | --- | --- |
| Answer accuracy | 100.0% | 20/20 |
| Not-found precision | 100.0% | 6/6 |
| Not-found recall | 100.0% | 6/6 |
| Citation correctness | 100.0% | 20/20 |
| F2 False alarm rate | 0.0% | 0/20 |
| F2 Supporting text coverage | 100.0% | 27/27 |

## F1 What Changed (v1 → v2 Swap)

- **Summary Status:** READY (3 total change(s), 3 number change(s))
- **Expected v2 Number Changes Caught:** 3/3 (Annual Leave 20: true, Stipend $1,500: true, Meals $90: true)
- **Pre-swap Answers Affected:** 5 passage changed, 5 passage unchanged

- [NUMBERS] Annual leave increased to twenty days (15 days → 20 days)
- [NUMBERS] Home office equipment stipend increased ($1,200 → $1,500)
- [NUMBERS] Daily meal allowance limit increased ($75 → $90)

## Per-Question Breakdown

| # | Category | Expect | Actual | Citations | Answer OK | Citation OK | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | table_cell | answer | COMPLETE | 2 | PASS | PASS | OK |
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
| 26 | calculation | answer | COMPLETE | 1 | PASS | PASS | OK |
| 24 | v2_swap | answer | COMPLETE | 2 | PASS | PASS | OK |
| 25 | v2_swap | answer | COMPLETE | 2 | PASS | PASS | OK |

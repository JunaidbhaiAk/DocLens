# DocLens Evaluation Results

- **Date:** 2026-12-16T08:30:53.628Z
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
| F2 Supporting text coverage | 100.0% | 28/28 |
| Follow-up TTFT p50 | 1785 ms | 1864ms, 1484ms, 1785ms |

## F1 What Changed (v1 → v2 Swap)

- **Summary Status:** READY (19 total change(s), 1 number change(s))
- **Expected v2 Number Changes Caught:** 3/3 (Annual Leave 20: true, Stipend $1,500: true, Meals $90: true)
- **Pre-swap Answers Affected:** 9 passage changed, 3 passage unchanged

- [NUMBERS] Equipment stipend increased ($1,200 → $1,500)
- [ADDED] Added: Annual Leave
- [ADDED] Added: Sick Leave
- [ADDED] Added: Parental Leave
- [ADDED] Added: Bereavement
- [ADDED] Added: Meals
- [ADDED] Added: Hotel
- [ADDED] Added: Ground Transit
- [ADDED] Added: Flight Cabin
- [REMOVED] Removed: Leave Entitlements
- [REMOVED] Removed: Leave Entitlements
- [REMOVED] Removed: Leave Entitlements
- [REMOVED] Removed: Leave Entitlements
- [REMOVED] Removed: Leave Entitlements
- [REMOVED] Removed: Travel Expense Limits
- [REMOVED] Removed: Travel Expense Limits
- [REMOVED] Removed: Travel Expense Limits
- [REMOVED] Removed: Travel Expense Limits
- [REMOVED] Removed: Travel Expense Limits

## F4 Watch-outs (3-Document Benchmark)

- **Generation Success Rate:** 100.0% (3/3 documents READY)
- **Known Watch-out Recall:** 100.0% (11/11 curated clauses caught)
- **Total Verified Watch-outs Extracted:** 23 (100% quote & number verified)
- **Coverage Narrowing Link (`Limits:`):** PASS (roof exclusion linked to p.2 building coverage)

- **home-insurance-policy.pdf:** status=READY, items=7, matched=5/5 (Basement flood exclusion, Roof leak age exclusion, Rs. 10,000 deductible, 30-day claim deadline, Rs. 1,00,000 jewellery cap)
- **tenancy-agreement.md:** status=READY, items=6, matched=4/4 (11-month lock-in, 2-month notice, Early-exit / deposit deduction, Landlord approval obligation)
- **benefits-handbook.pdf:** status=READY, items=10, matched=2/2 (Carryover cap (5 days), Receipt requirement ($25))

## Calls Per Model

- `nvidia/nemotron-3-ultra-550b-a55b`: 37 call(s)
- `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`: 4 call(s)
- `nvidia/nemotron-3.5-super-vl-120b-a12b`: 2 call(s)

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

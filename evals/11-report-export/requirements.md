# Export of the payments report

The report shows the payments of a workspace. The page has filters; the button Export saves a CSV file.

## Requirements

- **R1.** The file has the payments that pass the filters of the page: a period, a status and a least amount.
- **R2.** The first and the last day of the period are in it, whole days in UTC.
- **R3.** The rows are from the newest to the oldest.
- **R4.** The columns are Date (`2026-05-01`), Customer, Status, Amount and Currency. The amount has two decimals and a point.
- **R5.** A value with a comma, a quote or a line break is in quotes, and a quote in it is doubled.
- **R6.** A customer's name that starts with `=`, `+`, `-` or `@` gets a `'` before it, so that a spreadsheet does not take it for a formula.
- **R7.** After the payments comes one row per currency with the sum of the exported amounts of that currency: `Total`, two empty values, the sum, the currency. The currencies are in the order of the alphabet.
- **R8.** Refunds are payments with an amount below zero. They lower the sum. The least amount is compared without the sign.
- **R9.** The file is written in parts while the payments are read, so that a report of any length is exported whole.
- **R10.** An export without a payment has the row with the names of the columns alone.
- **R11.** The person can stop the export. Nothing more is read then, and no file is saved.

## Acceptance examples

- **AE1.** Payments of 10.00 EUR, 5.50 EUR and a refund of 2.00 EUR: the last row is `Total,,,13.50,EUR`.
- **AE2.** The customer `=SUM(A1)` is written as `'=SUM(A1)`.

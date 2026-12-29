# Totals of an invoice

All amounts are whole cents.

## Requirements

- **R1.** A line has a quantity (a whole number from 1), a unit price in cents (0 or more) and a tax rate in percent, with up to 4 decimals. The line's amount is the quantity times the unit price.
- **R2.** An invoice may have one discount: a percentage from 0 to 100 with up to 4 decimals, or an amount in cents. A percentage is taken of the sum of the lines and rounded to the cent, a half up.
- **R3.** A discount in cents is never more than the sum of the lines: what is above it is not used.
- **R4.** The discount is shared between the lines in proportion to their amounts. The shares are whole cents and add up to the discount exactly.
- **R5.** No line's share is more than the line's amount.
- **R6.** The tax is worked out per rate: the discounted amounts of the lines with that rate are added up, and the tax of the sum is rounded to the cent, a half up.
- **R7.** The invoice lists one tax line per rate, from the lowest rate to the highest. A rate of 0 is listed too.
- **R8.** The total is the sum of the lines, less the discount, plus all taxes.
- **R9.** The same lines in another order give the same discount, taxes and total.
- **R10.** An invoice without lines has a total of 0 and no tax lines.

## Acceptance examples

- **AE1.** Three lines of 100 cents each at 20 % and a discount of 100 cents: the shares are 34, 33 and 33, the tax is 40, the total is 240.
- **AE2.** Lines of 1000 cents at 10 % and 1000 cents at 20 %, a discount of 10 %: taxes of 90 and 180, the total is 2070.

## Out of scope

Prices that include the tax. Currencies without cents.

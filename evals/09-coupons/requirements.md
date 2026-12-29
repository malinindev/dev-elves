# Coupons at the checkout

Amounts are whole cents. A cart belongs to a signed-in customer.

## Requirements

- **R1.** A code is found whatever the case of its letters, and with spaces around it.
- **R2.** A coupon takes off a percentage, with up to 2 decimals, or an amount. The discount is rounded down to the cent and is never more than what it applies to.
- **R3.** A coupon is valid from the start of its first day to the end of its last day, both in UTC. Either day may be left open.
- **R4.** A coupon may ask for a least sum. The sum of the whole cart counts, before any discount, goods on sale included.
- **R5.** A coupon does not apply to goods on sale. When the cart has nothing else, it is refused.
- **R6.** A coupon may be limited to a number of uses in all, and to a number of uses per customer.
- **R7.** A use counts from the moment the order is placed. An order that is cancelled gives its use back, once.
- **R8.** A cart has one coupon at most. Entering another valid one replaces it; entering one that is refused leaves the first in place.
- **R9.** When the cart changes, the coupon is checked again. One that does not fit any more gives no discount and stays in the cart with the reason, and it works again when it fits again.
- **R10.** Placing an order checks the coupon once more. When it does not fit by then, no order is placed and the customer sees the reason.
- **R11.** For each reason there is a sentence of its own: unknown code, not valid yet, expired, an empty cart, the least sum not reached, only goods on sale, used up, used already by this customer.

## Acceptance examples

- **AE1.** A coupon of 15 % on goods of 999 cents takes off 149 cents.
- **AE2.** The least sum is 5000 cents. The cart has goods of 3000 and goods on sale of 2500: the coupon fits, and applies to the 3000.

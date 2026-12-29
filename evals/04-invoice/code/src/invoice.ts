export type Line = { quantity: number; price: number; rate: number };
export type Discount = { percent: number } | { cents: number };
export type Totals = {
  subtotal: number;
  discount: number;
  /** The part of the discount each line carries, in the order of the lines. */
  shares: number[];
  taxes: { rate: number; base: number; tax: number }[];
  total: number;
};

/** `amount` times `part` / `whole`, to the cent, a half up. In whole numbers: 1.005 * 100 is not 100.5. */
function portion(amount: number, part: number, whole: number): number {
  return Number((BigInt(amount) * BigInt(part) * 2n + BigInt(whole)) / (BigInt(whole) * 2n));
}
/** A percentage as a whole number of ten-thousandths of a percent. */
const PERCENT = 10_000;
const exact = (percent: number) => Math.round(percent * PERCENT);

function discountOf(subtotal: number, discount?: Discount): number {
  if (!discount) return 0;
  if ('cents' in discount) return Math.min(discount.cents, subtotal);
  return portion(subtotal, exact(discount.percent), 100 * PERCENT);
}

/**
 * Shares `discount` between the amounts. Each gets its part rounded down; the cents left over go one by
 * one to those that lost the most in the rounding. There are fewer of them than such lines, and a line that
 * lost something has a cent of its amount left, so no share is above its amount.
 */
function shareOut(discount: number, amounts: number[], rates: number[]): number[] {
  const subtotal = amounts.reduce((sum, amount) => sum + amount, 0);
  if (!subtotal) return amounts.map(() => 0);
  const parts = amounts.map((amount, at) => {
    const product = BigInt(discount) * BigInt(amount);
    return { at, amount, rate: rates[at] as number, share: Number(product / BigInt(subtotal)), lost: product % BigInt(subtotal) };
  });
  let left = discount - parts.reduce((sum, { share }) => sum + share, 0);
  // Amount and rate decide between equals, so the order of the lines does not change the taxes.
  const byLoss = [...parts].sort((a, b) => (a.lost === b.lost ? b.amount - a.amount || b.rate - a.rate || a.at - b.at : a.lost < b.lost ? 1 : -1));
  for (const part of byLoss) {
    if (!left) break;
    part.share += 1;
    left -= 1;
  }
  return parts.map(({ share }) => share);
}

/** 0.07 * 10000 is not a whole number to a computer, so there is some room. */
const fine = (percent: number) => Math.abs(percent * PERCENT - exact(percent)) < 1e-6;

function check(lines: Line[], discount?: Discount) {
  for (const { quantity, price, rate } of lines) {
    if (!Number.isInteger(quantity) || quantity < 1) throw new RangeError('A quantity is a whole number from 1.');
    if (!Number.isInteger(price) || price < 0) throw new RangeError('A price is a whole number of cents, 0 or more.');
    if (!(rate >= 0) || !fine(rate)) throw new RangeError('A tax rate is 0 or more, with up to 4 decimals.');
  }
  if (!discount) return;
  if ('cents' in discount && (!Number.isInteger(discount.cents) || discount.cents < 0)) throw new RangeError('A discount is a whole number of cents, 0 or more.');
  if ('percent' in discount && !(discount.percent >= 0 && discount.percent <= 100 && fine(discount.percent))) throw new RangeError('A discount is 0 to 100 percent, with up to 4 decimals.');
}

export function totalsOf(lines: Line[], given?: Discount): Totals {
  check(lines, given);
  const amounts = lines.map(({ quantity, price }) => quantity * price);
  const subtotal = amounts.reduce((sum, amount) => sum + amount, 0);
  const discount = discountOf(subtotal, given);
  const shares = shareOut(discount, amounts, lines.map(line => line.rate));
  const rates = [...new Set(lines.map(line => line.rate))].sort((a, b) => a - b);
  const taxes = rates.map(rate => {
    const base = lines.reduce((sum, line, at) => (line.rate === rate ? sum + (amounts[at] as number) - (shares[at] as number) : sum), 0);
    return { rate, base, tax: portion(base, exact(rate), 100 * PERCENT) };
  });
  return { subtotal, discount, shares, taxes, total: subtotal - discount + taxes.reduce((sum, { tax }) => sum + tax, 0) };
}

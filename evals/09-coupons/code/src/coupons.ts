export type Goods = { name: string; cents: number; quantity: number; onSale: boolean };
export type Coupon = {
  code: string;
  off: { percent: number } | { cents: number };
  firstDay?: string;
  lastDay?: string;
  leastSum?: number;
  uses?: number;
  usesPerCustomer?: number;
};
export type Verdict = { discount: number; reason: null } | { discount: 0; reason: string };

const refused = (reason: string): Verdict => ({ discount: 0, reason });
const sumOf = (goods: Goods[]) => goods.reduce((sum, { cents, quantity }) => sum + cents * quantity, 0);
export const normal = (code: string) => code.trim().toUpperCase();

/** What a coupon gives for these goods now. `used` counts the orders that hold a use of it. */
export function judge(coupon: Coupon, goods: Goods[], used: { all: number; own: number }, now: number): Verdict {
  // Days as text compare as days do, and the last one is valid to its end.
  const today = new Date(now).toISOString().slice(0, 10);
  if (coupon.firstDay && today < coupon.firstDay) return refused(`This coupon is valid from ${coupon.firstDay}.`);
  if (coupon.lastDay && today > coupon.lastDay) return refused('This coupon has expired.');
  // The customer's own limit first: it tells them more than "used up".
  if (coupon.usesPerCustomer !== undefined && used.own >= coupon.usesPerCustomer) return refused('You have used this coupon already.');
  if (coupon.uses !== undefined && used.all >= coupon.uses) return refused('This coupon is used up.');
  if (coupon.leastSum && sumOf(goods) < coupon.leastSum) return refused(`This coupon is for orders from ${(coupon.leastSum / 100).toFixed(2)}.`);
  const usual = goods.filter(({ onSale }) => !onSale);
  if (!usual.length) return refused('This coupon does not apply to goods on sale.');
  const applies = sumOf(usual);
  // In hundredths of a percent: 0.1 + 0.2 is not 0.3.
  const discount = 'cents' in coupon.off ? coupon.off.cents : Math.floor((applies * Math.round(coupon.off.percent * 100)) / 10_000);
  return { discount: Math.min(discount, applies), reason: null };
}

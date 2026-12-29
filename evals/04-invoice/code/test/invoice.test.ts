import { expect, test } from 'bun:test';
import { type Line, totalsOf } from '../src/invoice.ts';

const line = (price: number, rate = 20, quantity = 1): Line => ({ quantity, price, rate });

test('a discount in cents is shared to the cent', () => {
  expect(totalsOf([line(100), line(100), line(100)], { cents: 100 })).toEqual({ subtotal: 300, discount: 100, shares: [34, 33, 33], taxes: [{ rate: 20, base: 200, tax: 40 }], total: 240 });
});
test('taxes are per rate, from the lowest', () => {
  const totals = totalsOf([line(1000, 20), line(500, 10, 2), line(300, 0)], { percent: 0 });
  expect(totals.taxes).toEqual([{ rate: 0, base: 300, tax: 0 }, { rate: 10, base: 1000, tax: 100 }, { rate: 20, base: 1000, tax: 200 }]);
  expect(totalsOf([line(1000, 10), line(1000, 20)], { percent: 10 })).toMatchObject({ taxes: [{ tax: 90 }, { tax: 180 }], total: 2070 });
});
test('a half cent goes up', () => {
  expect(totalsOf([line(201, 0)], { percent: 50 }).discount).toBe(101);
  expect(totalsOf([line(100, 0.5)]).taxes[0]?.tax).toBe(1);
});
test('a discount is not more than the invoice', () => {
  expect(totalsOf([line(100), line(0)], { cents: 500 })).toMatchObject({ discount: 100, shares: [100, 0], total: 0 });
});
test('a percentage has up to 4 decimals', () => {
  expect(totalsOf([line(10_000, 8.0625)]).taxes[0]?.tax).toBe(806);
  expect(() => totalsOf([line(100, 8.12345)])).toThrow('4 decimals');
  expect(() => totalsOf([line(100)], { percent: 33.33333 })).toThrow('4 decimals');
});
test('an invoice without lines', () => {
  expect(totalsOf([], { cents: 100 })).toEqual({ subtotal: 0, discount: 0, shares: [], taxes: [], total: 0 });
});
test('shares add up, stay within their lines, and do not depend on the order', () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let n = 0; n < 500; n += 1) {
    const lines = Array.from({ length: 1 + random(6) }, () => line(random(50), [0, 5, 20][random(3)], 1 + random(3)));
    const subtotal = totalsOf(lines).subtotal;
    const totals = totalsOf(lines, { cents: random(subtotal + 2) });
    expect(totals.shares.reduce((sum, share) => sum + share, 0)).toBe(totals.discount);
    totals.shares.forEach((share, at) => expect(share).toBeLessThanOrEqual((lines[at] as Line).quantity * (lines[at] as Line).price));
    const { shares: _, ...turned } = totalsOf([...lines].reverse(), { cents: totals.discount });
    const { shares: __, ...straight } = totals;
    expect(turned).toEqual(straight);
  }
});

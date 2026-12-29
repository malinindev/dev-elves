import { describe, expect, test } from 'bun:test';
import { type Cart, Checkout } from '../src/checkout.ts';
import type { Coupon, Goods } from '../src/coupons.ts';

const goods = (cents: number, onSale = false, quantity = 1): Goods => ({ name: 'x', cents, quantity, onSale });
const cart = (...items: Goods[]): Cart => ({ customer: 'ann', goods: items, coupon: null });
function shop(coupon: Partial<Coupon> = {}, ...more: Coupon[]) {
  const clock = { now: Date.parse('2026-05-10T12:00:00Z') };
  return { clock, checkout: new Checkout([{ code: 'Spring', off: { percent: 15 }, ...coupon }, ...more], () => clock.now) };
}

test('a percentage is rounded down, and the code is found in any case', () => {
  const { checkout } = shop();
  const mine = cart(goods(333, false, 3));
  checkout.enter(mine, ' sPRING ');
  expect(checkout.sums(mine)).toEqual({ sum: 999, discount: 149, total: 850, reason: null });
});
test('an amount is not more than the goods', () => {
  const { checkout } = shop({ off: { cents: 500 } });
  const mine = cart(goods(300), goods(1000, true));
  checkout.enter(mine, 'SPRING');
  expect(checkout.sums(mine)).toMatchObject({ discount: 300, total: 1000 });
});
test('the days, to the end of the last', () => {
  const { checkout, clock } = shop({ firstDay: '2026-05-10', lastDay: '2026-05-11' });
  const at = (time: string) => {
    clock.now = Date.parse(time);
    return () => checkout.enter(cart(goods(100)), 'spring');
  };
  expect(at('2026-05-09T23:59:59.999Z')).toThrow('valid from 2026-05-10');
  expect(at('2026-05-10T00:00:00Z')).not.toThrow();
  expect(at('2026-05-11T23:59:59.999Z')).not.toThrow();
  expect(at('2026-05-12T00:00:00Z')).toThrow('expired');
});
test('the least sum is of the whole cart, the discount of what is not on sale', () => {
  const { checkout } = shop({ off: { percent: 10 }, leastSum: 5000 });
  const mine = cart(goods(3000), goods(2500, true));
  checkout.enter(mine, 'spring');
  expect(checkout.sums(mine).discount).toBe(300);
  expect(() => checkout.enter(cart(goods(4999)), 'spring')).toThrow('from 50.00');
  expect(() => checkout.enter(cart(goods(9000, true)), 'spring')).toThrow('goods on sale');
});

describe('uses', () => {
  test('are counted by orders, and a cancelled one gives its use back once', () => {
    const { checkout } = shop({ uses: 2, usesPerCustomer: 1 });
    const buy = (customer: string) => {
      const mine = { ...cart(goods(100)), customer };
      checkout.enter(mine, 'spring');
      return checkout.place(mine);
    };
    const first = buy('ann');
    expect(() => buy('ann')).toThrow('used this coupon already');
    buy('bob');
    expect(() => buy('eve')).toThrow('used up');
    checkout.cancel(first.id);
    checkout.cancel(first.id);
    buy('eve');
    expect(() => buy('ann')).toThrow('used up');
  });
  test('are checked again when the order is placed', () => {
    const { checkout } = shop({ uses: 1 });
    const [ann, bob] = [cart(goods(100)), { ...cart(goods(100)), customer: 'bob' }];
    checkout.enter(ann, 'spring');
    checkout.enter(bob, 'spring');
    checkout.place(ann);
    expect(() => checkout.place(bob)).toThrow('used up');
    expect(bob.goods).toHaveLength(1);
  });
});

test('another coupon replaces the first, a refused one does not', () => {
  const { checkout } = shop({}, { code: 'TEN', off: { cents: 10 } }, { code: 'OLD', off: { cents: 50 }, lastDay: '2020-01-01' });
  const mine = cart(goods(100));
  checkout.enter(mine, 'spring');
  expect(() => checkout.enter(mine, 'old')).toThrow('expired');
  expect(() => checkout.enter(mine, 'nothing')).toThrow('no such coupon');
  expect(mine.coupon).toBe('SPRING');
  checkout.enter(mine, 'ten');
  expect(checkout.sums(mine).discount).toBe(10);
});
test('a coupon that does not fit any more waits in the cart', () => {
  const { checkout } = shop({ leastSum: 100 });
  const mine = cart(goods(100));
  checkout.enter(mine, 'spring');
  mine.goods = [goods(50)];
  expect(checkout.sums(mine)).toMatchObject({ discount: 0, total: 50, reason: expect.stringContaining('from 1.00') });
  expect(() => checkout.place(mine)).toThrow('from 1.00');
  mine.goods.push(goods(50));
  expect(checkout.sums(mine).discount).toBe(15);
});

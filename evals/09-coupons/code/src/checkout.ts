import { type Coupon, type Goods, judge, normal, type Verdict } from './coupons.ts';

export type Cart = { customer: string; goods: Goods[]; coupon: string | null };
export type Order = { id: number; customer: string; total: number; coupon: string | null; cancelled: boolean };

export class CouponRefused extends Error {}

export class Checkout {
  private coupons: Map<string, Coupon>;
  private orders: Order[] = [];

  constructor(coupons: Coupon[], private now: () => number) {
    this.coupons = new Map(coupons.map(coupon => [normal(coupon.code), coupon]));
  }

  /** Puts a coupon in the cart in place of the one there; one that is refused changes nothing. */
  enter(cart: Cart, code: string) {
    const { reason } = this.judge(cart, normal(code));
    if (reason !== null) throw new CouponRefused(reason);
    cart.coupon = normal(code);
  }
  remove(cart: Cart) {
    cart.coupon = null;
  }

  /** What the cart shows. It is worked out each time, so it is right after any change of the goods. */
  sums(cart: Cart): { sum: number; discount: number; total: number; reason: string | null } {
    const sum = cart.goods.reduce((all, { cents, quantity }) => all + cents * quantity, 0);
    const { discount, reason } = cart.coupon ? this.judge(cart, cart.coupon) : { discount: 0, reason: null };
    return { sum, discount, total: sum - discount, reason };
  }

  place(cart: Cart): Order {
    if (!cart.goods.length) throw new Error('The cart is empty.');
    const { total, reason } = this.sums(cart);
    if (reason !== null) throw new CouponRefused(reason);
    const order: Order = { id: this.orders.length + 1, customer: cart.customer, total, coupon: cart.coupon, cancelled: false };
    this.orders.push(order);
    cart.goods = [];
    cart.coupon = null;
    return order;
  }

  /** The uses are counted from the orders, so a cancelled one gives its use back by itself. */
  cancel(id: number) {
    const order = this.orders.find(each => each.id === id);
    if (!order) throw new Error('There is no such order.');
    order.cancelled = true;
  }

  private judge(cart: Cart, code: string): Verdict {
    const coupon = this.coupons.get(code);
    if (!coupon) return { discount: 0, reason: 'There is no such coupon.' };
    if (!cart.goods.length) return { discount: 0, reason: 'The cart is empty.' };
    const uses = this.orders.filter(order => order.coupon === code && !order.cancelled);
    return judge(coupon, cart.goods, { all: uses.length, own: uses.filter(order => order.customer === cart.customer).length }, this.now());
  }
}

export type Status = 'paid' | 'pending' | 'failed';
/** `at` is in milliseconds, `cents` is below zero for a refund. */
export type Payment = { id: number; at: number; customer: string; status: Status; cents: number; currency: string };
export type Filter = { from: string; to: string; status?: Status; leastCents?: number };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The table of payments. The database has an index by time, and nothing for the other filters. */
export class Payments {
  constructor(private rows: Payment[]) {}

  /** Up to `limit` payments of the period, from the newest, after the one the last part ended with. */
  async part({ from, to }: Pick<Filter, 'from' | 'to'>, limit: number, after?: Payment): Promise<Payment[]> {
    const [start, end] = [Date.parse(from), Date.parse(to) + DAY_MS];
    return this.rows
      .filter(({ at }) => at >= start && at < end)
      .sort((a, b) => b.at - a.at || b.id - a.id)
      .filter(({ at, id }) => !after || at < after.at || (at === after.at && id < after.id))
      .slice(0, limit);
  }
}

/** The filters the database cannot do. */
export const passes = ({ status, cents }: Payment, filter: Filter) => (!filter.status || status === filter.status) && Math.abs(cents) >= (filter.leastCents ?? 0);

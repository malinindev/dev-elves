import { type Filter, type Payment, type Payments, passes } from './payments.ts';

export const PART = 500;

/** The payments that pass the filters, part by part, until there are no more. */
export async function* read(payments: Payments, filter: Filter, signal: AbortSignal, size = PART): AsyncGenerator<Payment[]> {
  let after: Payment | undefined;
  while (!signal.aborted) {
    const part = await payments.part(filter, size, after);
    const rows = part.filter(payment => passes(payment, filter));
    if (signal.aborted) return;
    if (rows.length) yield rows;
    // A part that is not full was the last one.
    if (rows.length < size) return;
    after = part.at(-1);
  }
}

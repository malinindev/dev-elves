import type { Filter, Payments } from './payments.ts';
import { read } from './read.ts';

export type File = { write: (text: string) => Promise<void>; save: () => Promise<void>; discard: () => Promise<void> };

const value = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
const row = (...values: string[]) => `${values.map(value).join(',')}\r\n`;
const safe = (name: string) => (/^[=+\-@]/.test(name) ? `'${name}` : name);

/** Cents as `-12.05`, without a division that could lose one. */
function amount(cents: number): string {
  const digits = String(Math.abs(cents)).padStart(3, '0');
  return `${cents < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** Writes the report into `file`. Gives false when it was stopped. */
export async function exportPayments(payments: Payments, filter: Filter, file: File, signal: AbortSignal, size?: number): Promise<boolean> {
  const totals = new Map<string, number>();
  try {
    await file.write(row('Date', 'Customer', 'Status', 'Amount', 'Currency'));
    for await (const part of read(payments, filter, signal, size)) {
      let text = '';
      for (const { at, customer, status, cents, currency } of part) {
        text += row(new Date(at).toISOString().slice(0, 10), safe(customer), status, amount(cents), currency);
        totals.set(currency, (totals.get(currency) ?? 0) + cents);
      }
      await file.write(text);
    }
    if (!signal.aborted) for (const currency of [...totals.keys()].sort()) await file.write(row('Total', '', '', amount(totals.get(currency) as number), currency));
  } catch (error) {
    await file.discard();
    throw error;
  }
  if (signal.aborted) {
    await file.discard();
    return false;
  }
  await file.save();
  return true;
}

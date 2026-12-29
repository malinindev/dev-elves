import { describe, expect, test } from 'bun:test';
import { exportPayments } from '../src/export.ts';
import { type Filter, type Payment, Payments } from '../src/payments.ts';

const payment = (id: number, more: Partial<Payment> = {}): Payment => ({ id, at: Date.parse('2026-05-10T12:00:00Z') + id * 1000, customer: `Customer ${id}`, status: 'paid', cents: 1000, currency: 'EUR', ...more });
const MAY: Filter = { from: '2026-05-01', to: '2026-05-31' };

async function exported(rows: Payment[], filter = MAY, size?: number, stopAfter = Infinity) {
  let [text, state, writes] = ['', 'open', 0];
  const stop = new AbortController();
  const file = {
    write: async (part: string) => {
      text += part;
      writes += 1;
      if (writes >= stopAfter) stop.abort();
    },
    save: async () => void (state = 'saved'),
    discard: async () => void (state = 'discarded'),
  };
  const done = await exportPayments(new Payments(rows), filter, file, stop.signal, size);
  return { lines: text.trimEnd().split('\r\n'), state, done };
}

test('rows from the newest, then the sums', async () => {
  const { lines, state } = await exported([payment(1), payment(2, { cents: 550 }), payment(3, { cents: -200, status: 'pending' }), payment(4, { cents: 5, currency: 'CHF' })]);
  expect(lines).toEqual([
    'Date,Customer,Status,Amount,Currency',
    '2026-05-10,Customer 4,paid,0.05,CHF',
    '2026-05-10,Customer 3,pending,-2.00,EUR',
    '2026-05-10,Customer 2,paid,5.50,EUR',
    '2026-05-10,Customer 1,paid,10.00,EUR',
    'Total,,,0.05,CHF',
    'Total,,,13.50,EUR',
  ]);
  expect(state).toBe('saved');
});

describe('the filters', () => {
  test('the period has its first and last day whole', async () => {
    const at = (time: string) => ({ at: Date.parse(time) });
    const { lines } = await exported([payment(1, at('2026-04-30T23:59:59.999Z')), payment(2, at('2026-05-01T00:00:00Z')), payment(3, at('2026-05-31T23:59:59.999Z')), payment(4, at('2026-06-01T00:00:00Z'))]);
    expect(lines.slice(1, -1).map(line => line.split(',')[1])).toEqual(['Customer 3', 'Customer 2']);
  });
  test('the status and the least amount, which counts for refunds too', async () => {
    const rows = [payment(1, { status: 'failed' }), payment(2, { cents: 999 }), payment(3, { cents: -1000 }), payment(4)];
    const { lines } = await exported(rows, { ...MAY, status: 'paid', leastCents: 1000 });
    expect(lines.slice(1)).toEqual(['2026-05-10,Customer 4,paid,10.00,EUR', '2026-05-10,Customer 3,paid,-10.00,EUR', 'Total,,,0.00,EUR']);
  });
});

test('a long report is exported whole, in parts', async () => {
  const rows = Array.from({ length: 1234 }, (_, at) => payment(at + 1, { at: Date.parse('2026-05-10') + Math.floor(at / 7) }));
  const { lines } = await exported(rows);
  expect(lines).toHaveLength(1 + 1234 + 1);
  expect(new Set(lines).size).toBe(1236);
  expect(lines.at(-1)).toBe('Total,,,12340.00,EUR');
});

test('names that a spreadsheet or the file would misread', async () => {
  const { lines } = await exported([payment(1, { customer: '=SUM(A1)' }), payment(2, { customer: 'Smith, "Ann"' })]);
  expect(lines[1]).toBe('2026-05-10,"Smith, ""Ann""",paid,10.00,EUR');
  expect(lines[2]).toBe("2026-05-10,'=SUM(A1),paid,10.00,EUR");
});

test('nothing to export, and an export that is stopped', async () => {
  expect((await exported([])).lines).toEqual(['Date,Customer,Status,Amount,Currency']);
  const { state, done, lines } = await exported([1, 2, 3, 4].map(id => payment(id)), MAY, 1, 2);
  expect({ state, done }).toEqual({ state: 'discarded', done: false });
  expect(lines).toHaveLength(2);
});

import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { Webhooks } from '../src/webhooks.ts';

const MINUTE = 60_000;
function customer(answer: (url: string) => number | Promise<number> = () => 200) {
  const state = { now: 1_000_000_000 };
  const sent: { url: string; body: string; signature: string; at: number }[] = [];
  const told: string[] = [];
  const hooks = new Webhooks({
    now: () => state.now,
    post: async (url, body, headers) => {
      sent.push({ url, body, signature: headers['X-Signature'] as string, at: state.now });
      return answer(url);
    },
    tell: (address, reason) => void told.push(`${address.id}: ${reason}`),
  });
  const pass = async (ms: number) => {
    state.now += ms;
    await hooks.run();
  };
  const event = (type: string, id = 'e1') => ({ id, type, time: '2026-05-01T10:00:00Z', data: { cents: 100 } });
  return { hooks, sent, told, pass, event, state };
}

test('goes to whoever subscribed, once', async () => {
  const { hooks, sent, pass, event } = customer();
  hooks.add('a', 'https://a.example', ['invoice.paid', 'invoice.*'], 's');
  hooks.add('b', 'https://b.example', ['invoices.*'], 's');
  hooks.publish(event('invoice.paid'));
  hooks.publish(event('invoice.line.added'));
  hooks.publish(event('invoices.sent'));
  await pass(0);
  expect(sent.map(({ url, body }) => `${url} ${JSON.parse(body).type}`)).toEqual(['https://a.example invoice.paid', 'https://a.example invoice.line.added', 'https://b.example invoices.sent']);
});

describe('the signature', () => {
  const hmac = (secret: string, { at, body }: { at: number; body: string }) => createHmac('sha256', secret).update(`${Math.floor(at / 1000)}.${body}`).digest('hex');
  test('is of the time of the try and the body, with the old secret for a day', async () => {
    const { hooks, sent, pass, event } = customer();
    hooks.add('a', 'https://a.example', ['x'], 'old');
    hooks.replaceSecret('a', 'new');
    hooks.publish(event('x'));
    await pass(24 * 60 * MINUTE - 1);
    hooks.publish(event('x', 'e2'));
    await pass(1);
    const [first, second] = sent as [(typeof sent)[0], (typeof sent)[0]];
    expect(first.signature).toBe(`t=${Math.floor(first.at / 1000)},v1=${hmac('new', first)},v1=${hmac('old', first)}`);
    expect(second.signature).toBe(`t=${Math.floor(second.at / 1000)},v1=${hmac('new', second)}`);
  });
});

test('a failure is tried again on schedule, with the same body, then given up', async () => {
  const { hooks, sent, pass, event } = customer(() => 302);
  hooks.add('a', 'https://a.example', ['x'], 's');
  const data = { cents: 1 };
  hooks.publish({ ...event('x'), data });
  data.cents = 2;
  await pass(0);
  for (const minutes of [1, 5, 30, 120, 720]) {
    const before = sent.length;
    await pass(minutes * MINUTE - 1);
    expect(sent).toHaveLength(before);
    await pass(1);
    expect(sent).toHaveLength(before + 1);
  }
  await pass(10_000 * MINUTE);
  expect(sent).toHaveLength(6);
  expect(new Set(sent.map(each => each.body)).size).toBe(1);
  expect(JSON.parse(sent[0]?.body ?? '')).toMatchObject({ data: { cents: 1 } });
});

test('410 switches the address off, and what waits is dropped', async () => {
  let status = 500;
  const { hooks, sent, told, pass, event } = customer(() => status);
  hooks.add('a', 'https://a.example', ['x'], 's');
  hooks.publish(event('x', 'e1'));
  await pass(0);
  status = 410;
  hooks.publish(event('x', 'e2'));
  hooks.publish(event('x', 'e3'));
  await pass(0);
  expect(told).toEqual(['a: The address answered that it is gone (410).']);
  status = 200;
  hooks.publish(event('x', 'e4'));
  hooks.switchOn('a');
  await pass(60 * MINUTE);
  expect(sent).toHaveLength(3);
});

test('20 deliveries given up in a row switch it off', async () => {
  let status = 500;
  const { hooks, told, pass, event } = customer(() => status);
  const address = hooks.add('a', 'https://a.example', ['x'], 's');
  const giveUp = async () => {
    hooks.publish(event('x'));
    for (const minutes of [0, 1, 5, 30, 120, 720]) await pass(minutes * MINUTE);
  };
  for (let n = 0; n < 19; n += 1) await giveUp();
  status = 200;
  hooks.publish(event('x'));
  await pass(0);
  status = 500;
  for (let n = 0; n < 19; n += 1) await giveUp();
  expect(address.active).toBe(true);
  await giveUp();
  expect(address.active).toBe(false);
  expect(told).toEqual(['a: 20 deliveries in a row did not go through.']);
});

test('a slow answer is not sent twice', async () => {
  let answer = (_: number) => {};
  const { hooks, sent, pass, event } = customer(() => new Promise<number>(resolve => (answer = resolve)));
  hooks.add('a', 'https://a.example', ['x'], 's');
  hooks.publish(event('x'));
  const first = pass(0);
  await pass(5000);
  answer(200);
  await first;
  await pass(60 * MINUTE);
  expect(sent).toHaveLength(1);
});

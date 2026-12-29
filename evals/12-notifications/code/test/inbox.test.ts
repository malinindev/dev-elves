import { describe, expect, test } from 'bun:test';
import { type Happening, Inbox, type Message } from '../src/inbox.ts';
import { DEFAULTS, endOfQuiet, parseTime, quietHours } from '../src/settings.ts';

const at = (day: number, time: string) => (day - 1) * 24 * 60 + parseTime(time);
const clock = (minute: number) => `${Math.floor(minute / 1440) + 1} ${String(Math.floor((minute % 1440) / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const what = (more: Partial<Happening> = {}): Happening => ({ kind: 'comment', project: 'p', task: 't1', by: 'bob', text: 'Hi', ...more });
function inbox() {
  const came: string[] = [];
  const it = new Inbox('ann', at(1, '08:00'), (message: Message, moment) =>
    void came.push(`${clock(moment)} ${message.type === 'one' ? `${message.task} ${message.count} ${message.text}` : `summary ${message.items.map(each => each.text).join(' ')}`}`));
  return { it, came };
}

test('quiet hours, over midnight and not', () => {
  const night = quietHours('22:00', '07:00');
  expect(clock(endOfQuiet(at(1, '22:00'), night))).toBe('2 07:00');
  expect(clock(endOfQuiet(at(2, '06:59'), night))).toBe('2 07:00');
  expect(clock(endOfQuiet(at(2, '07:00'), night))).toBe('2 07:00');
  expect(clock(endOfQuiet(at(1, '21:59'), night))).toBe('1 21:59');
  const lunch = quietHours('12:00', '13:00');
  expect(clock(endOfQuiet(at(3, '12:30'), lunch))).toBe('3 13:00');
  expect(clock(endOfQuiet(at(3, '13:00'), lunch))).toBe('3 13:00');
  expect(() => quietHours('07:00', '07:00')).toThrow('different');
});

test('each kind comes its way', () => {
  const { it, came } = inbox();
  it.add(what({ kind: 'mention', text: 'a' }), at(1, '10:00'));
  it.add(what({ kind: 'status', text: 'b' }), at(1, '10:01'));
  it.change({ ways: { ...DEFAULTS.ways, comment: 'never' } });
  it.add(what({ text: 'c' }), at(1, '10:02'));
  it.add(what({ kind: 'mention', by: 'ann', text: 'd' }), at(1, '10:03'));
  it.run(at(2, '12:00'));
  it.run(at(4, '12:00'));
  expect(came).toEqual(['1 10:00 t1 1 a', '2 09:00 summary b']);
});

describe('at night', () => {
  test('notifications of a task wait and come as one', () => {
    const { it, came } = inbox();
    it.change({ quiet: quietHours('22:00', '07:00') });
    for (const [text, task] of [['a', 't1'], ['b', 't2'], ['c', 't1'], ['d', 't1']]) it.add(what({ text, task }), at(1, '23:30'));
    it.run(at(2, '06:59'));
    expect(came).toEqual([]);
    it.run(at(2, '07:00'));
    expect(came).toEqual(['2 07:00 t1 3 d', '2 07:00 t2 1 b']);
  });
  test('a change of the hours leaves what waits', () => {
    const { it, came } = inbox();
    it.change({ quiet: quietHours('22:00', '07:00') });
    it.add(what({ text: 'a' }), at(1, '23:00'));
    it.change({ quiet: null });
    it.add(what({ text: 'b' }), at(1, '23:01'));
    it.run(at(2, '08:00'));
    expect(came).toEqual(['1 23:01 t1 1 b', '2 07:00 t1 1 a']);
  });
  test('the summary comes all the same', () => {
    const { it, came } = inbox();
    it.change({ quiet: quietHours('22:00', '10:00') });
    it.add(what({ kind: 'status', text: 'a' }), at(1, '23:00'));
    it.add(what({ kind: 'status', text: 'b' }), at(2, '09:30'));
    it.run(at(3, '09:00'));
    expect(came).toEqual(['2 09:00 summary a', '3 09:00 summary b']);
  });
});

test('of a muted project only mentions come', () => {
  const { it, came } = inbox();
  it.change({ muted: ['p'] });
  it.add(what({ text: 'a' }), at(1, '10:00'));
  it.add(what({ kind: 'status', text: 'b' }), at(1, '10:00'));
  it.add(what({ kind: 'mention', text: 'c' }), at(1, '10:00'));
  it.run(at(2, '09:00'));
  expect(came).toEqual(['1 10:00 t1 1 c']);
});

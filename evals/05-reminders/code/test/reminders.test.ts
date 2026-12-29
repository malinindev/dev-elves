import { expect, test } from 'bun:test';
import { Reminders } from '../src/reminders.ts';

function app(start: string) {
  let now = Date.parse(`${start}:00Z`);
  const rang: string[] = [];
  const reminders = new Reminders(() => now, ({ text }) => rang.push(`${new Date(now).toISOString().slice(0, 16)} ${text}`));
  /** Sets the clock and looks, as the open app does. */
  const at = (time: string) => {
    now = Date.parse(`${time}:00Z`);
    reminders.tick();
    return rang.splice(0);
  };
  const due = () => reminders.upcoming().map(each => new Date(each.due as number).toISOString().slice(0, 16));
  return { reminders, at, due };
}

test('one that does not repeat rings once and is finished', () => {
  const { reminders, at, due } = app('2026-03-01T08:00');
  const id = reminders.add('Call', '2026-03-01', '09:00');
  expect(at('2026-03-01T08:59')).toEqual([]);
  expect(at('2026-03-01T09:00')).toEqual(['2026-03-01T09:00 Call']);
  expect(at('2026-03-01T09:01')).toEqual([]);
  reminders.done(id);
  expect(due()).toEqual([]);
});

test('a snooze moves one ring, and the next is at the usual time', () => {
  const { reminders, at, due } = app('2026-03-01T08:00');
  const id = reminders.add('Pills', '2026-03-01', '09:00', 'daily');
  at('2026-03-01T09:00');
  reminders.snooze(id, '1 hour');
  expect(at('2026-03-01T09:59')).toEqual([]);
  expect(at('2026-03-01T10:00')).toEqual(['2026-03-01T10:00 Pills']);
  reminders.done(id);
  expect(due()).toEqual(['2026-03-02T09:00']);
});

test('the 31st is the last day of a short month, and the 31st again', () => {
  const { reminders, at, due } = app('2026-01-31T08:00');
  const id = reminders.add('Rent', '2026-01-31', '09:00', 'monthly');
  const days = ['2026-01-31T09:00', '2026-02-28T09:00', '2026-03-31T09:00', '2026-04-30T09:00', '2026-05-31T09:00'];
  for (const day of days) {
    expect(due()).toEqual([day]);
    expect(at(day)).toHaveLength(1);
    reminders.done(id);
  }
});

test('missed while the app was closed: rings once', () => {
  const { reminders, at, due } = app('2026-03-01T08:00');
  const id = reminders.add('Water', '2026-03-01', '09:00', 'daily');
  expect(at('2026-03-05T12:00')).toEqual(['2026-03-05T12:00 Water']);
  reminders.done(id);
  expect(at('2026-03-05T12:01')).toEqual([]);
  expect(due()).toEqual(['2026-03-06T09:00']);
});

test('the last day still rings', () => {
  const { reminders, at, due } = app('2026-03-01T08:00');
  const id = reminders.add('Course', '2026-03-01', '09:00', 'weekly', '2026-03-08');
  at('2026-03-01T09:00');
  reminders.done(id);
  expect(at('2026-03-08T09:00')).toEqual(['2026-03-08T09:00 Course']);
  reminders.done(id);
  expect(due()).toEqual([]);
});

test('a paused one is silent, and goes on after now', () => {
  const { reminders, at, due } = app('2026-03-01T08:00');
  const [daily, once] = [reminders.add('Walk', '2026-03-01', '09:00', 'daily'), reminders.add('Post', '2026-03-02', '10:00')];
  reminders.pause(daily);
  reminders.pause(once);
  expect(at('2026-03-04T12:00')).toEqual([]);
  expect(due()).toEqual([]);
  reminders.resume(daily);
  reminders.resume(once);
  expect(due()).toEqual(['2026-03-05T09:00']);
});

test('what comes is in order', () => {
  const { reminders } = app('2026-03-01T08:00');
  reminders.add('B', '2026-03-02', '09:00');
  reminders.add('A', '2026-03-01', '09:00');
  expect(reminders.upcoming().map(each => each.text)).toEqual(['A', 'B']);
});

export type Repeat = 'never' | 'daily' | 'weekly' | 'monthly';

/** A day as `2026-01-31`, a time as `09:00`; moments are milliseconds. */
export const moment = (day: string, time: string) => Date.parse(`${day}T${time}:00Z`);
export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

const DAY_MS = 24 * 60 * 60 * 1000;
const addDays = (day: string, days: number) => dayOf(Date.parse(day) + days * DAY_MS);

/** The same day of the next month, or its last day when the month is shorter. `ownDay` is the day the reminder is of. */
function nextMonth(day: string, ownDay: number): string {
  const [year = 0, month = 0] = day.split('-').map(Number);
  // Day 0 of a month is the last one of the month before it.
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return dayOf(Date.UTC(year, month, Math.min(ownDay, last)));
}

/** The day a reminder rings after `day`. */
export function nextDay(day: string, repeat: Exclude<Repeat, 'never'>, ownDay: number): string {
  if (repeat === 'daily') return addDays(day, 1);
  if (repeat === 'weekly') return addDays(day, 7);
  return nextMonth(day, ownDay);
}

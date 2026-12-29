import { dayOf, moment, nextDay, type Repeat } from './calendar.ts';

export type Reminder = {
  id: number;
  text: string;
  day: string;
  time: string;
  repeat: Repeat;
  lastDay: string | null;
  /** When it rings next, or rang and waits to be marked; null once finished. */
  due: number | null;
  ringing: boolean;
  paused: boolean;
};

const MINUTE = 60_000;
export const SNOOZES = { '10 minutes': 10 * MINUTE, '1 hour': 60 * MINUTE, '3 hours': 180 * MINUTE };

export class Reminders {
  private all: Reminder[] = [];

  constructor(private now: () => number, private ring: (reminder: Reminder) => void) {}

  add(text: string, day: string, time: string, repeat: Repeat = 'never', lastDay: string | null = null): number {
    const reminder: Reminder = { id: this.all.length + 1, text, day, time, repeat, lastDay, due: moment(day, time), ringing: false, paused: false };
    this.all.push(reminder);
    return reminder.id;
  }

  /** Called every few seconds while the app is open, and when it opens. */
  tick() {
    for (const reminder of this.all) {
      if (reminder.paused || reminder.ringing || reminder.due === null || reminder.due > this.now()) continue;
      reminder.ringing = true;
      this.ring(reminder);
    }
  }

  done(id: number) {
    const reminder = this.get(id);
    reminder.ringing = false;
    reminder.due = this.after(reminder);
  }

  snooze(id: number, length: keyof typeof SNOOZES) {
    const reminder = this.get(id);
    if (!reminder.ringing) throw new Error('Only a reminder that rings can be snoozed.');
    reminder.ringing = false;
    reminder.due = this.now() + SNOOZES[length];
  }

  pause(id: number) {
    const reminder = this.get(id);
    reminder.paused = true;
    reminder.ringing = false;
  }

  resume(id: number) {
    const reminder = this.get(id);
    if (!reminder.paused) return;
    reminder.paused = false;
    if (reminder.due !== null && reminder.due <= this.now()) reminder.due = this.after(reminder);
  }

  setText(id: number, text: string) {
    this.get(id).text = text;
  }

  upcoming(): Reminder[] {
    return this.all.filter(({ due, paused, ringing }) => due !== null && !paused && !ringing).sort((a, b) => (a.due as number) - (b.due as number));
  }

  /** The next time of the reminder that is still to come. A snooze changes `due`, never `time`, so the time stays. */
  private after({ day, time, repeat, lastDay, due }: Reminder): number | null {
    if (repeat === 'never' || due === null) return null;
    const ownDay = Number(day.slice(8));
    let next = dayOf(due);
    do next = nextDay(next, repeat, ownDay);
    while (moment(next, time) <= this.now());
    return lastDay && next > lastDay ? null : moment(next, time);
  }

  private get(id: number): Reminder {
    const reminder = this.all.find(each => each.id === id);
    if (!reminder) throw new Error('There is no such reminder.');
    return reminder;
  }
}

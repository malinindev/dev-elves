import { DAY, DEFAULTS, endOfQuiet, type Kind, type Settings } from './settings.ts';

/** `task` is the number of the task, such as `APP-12`, which no other project has. */
export type Happening = { kind: Kind; project: string; task: string; by: string; text: string };
export type Message = { type: 'one'; task: string; text: string; count: number } | { type: 'summary'; items: Happening[] };

const SUMMARY_AT = 9 * 60;

/** The notifications of one person. Moments are minutes of the person's clock, counted from the midnight of some day. */
export class Inbox {
  private settings: Settings = structuredClone(DEFAULTS);
  /** What waits for the end of the quiet hours it came in, by that moment and the task. */
  private held = new Map<string, { due: number; happenings: Happening[] }>();
  private collected: Happening[] = [];
  private nextSummary: number;

  constructor(private person: string, start: number, private send: (message: Message, at: number) => void) {
    this.nextSummary = Math.floor(start / DAY) * DAY + SUMMARY_AT;
    if (this.nextSummary < start) this.nextSummary += DAY;
  }

  change(settings: Partial<Settings>) {
    this.settings = { ...this.settings, ...structuredClone(settings) };
  }

  /** Something happened at `now`. */
  add(happening: Happening, now: number) {
    this.run(now);
    const { ways, quiet, muted } = this.settings;
    if (happening.by === this.person) return;
    if (muted.includes(happening.project) && happening.kind !== 'mention') return;
    const way = ways[happening.kind];
    if (way === 'never') return;
    if (way === 'summary') return void this.collected.push(happening);
    const due = endOfQuiet(now, quiet);
    if (due === now) return this.send({ type: 'one', task: happening.task, text: happening.text, count: 1 }, now);
    const key = JSON.stringify([due, happening.task]);
    const waiting = this.held.get(key) ?? { due, happenings: [] };
    waiting.happenings.push(happening);
    this.held.set(key, waiting);
  }

  /** Sends what is due. Called every minute; after a stop it catches up, each message at its own moment. */
  run(now: number) {
    const out: { at: number; message: Message }[] = [];
    for (const [key, { due, happenings }] of this.held) {
      if (due > now) continue;
      const last = happenings.at(-1) as Happening;
      out.push({ at: due, message: { type: 'one', task: last.task, text: last.text, count: happenings.length } });
      this.held.delete(key);
    }
    if (this.nextSummary <= now) {
      // `add` runs this first, so all that was collected happened before the moment of this summary.
      if (this.collected.length) out.push({ at: this.nextSummary, message: { type: 'summary', items: this.collected } });
      this.collected = [];
      while (this.nextSummary <= now) this.nextSummary += DAY;
    }
    for (const { at, message } of out.sort((a, b) => a.at - b.at)) this.send(message, at);
  }
}

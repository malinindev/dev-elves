/** A replacement of `removed` by `inserted` at `at`. */
export type Change = { at: number; removed: string; inserted: string };
export type Kind = 'type' | 'delete' | 'paste' | 'cut' | 'format';
export type Step = Change & { kind: Kind; time: number; before: number; after: number; closed: boolean };

const PAUSE_MS = 1000;
const LIMIT = 200;

const ends = (text: string) => /\s$/.test(text);

export class History {
  private undone: Step[] = [];
  private done: Step[] = [];

  get canUndo() {
    return this.done.length > 0;
  }
  get canRedo() {
    return this.undone.length > 0;
  }

  /** Writes a change of this person down, in the last step when it goes on with it. */
  record(change: Change, kind: Kind, time: number, before: number, after: number) {
    const last = this.done.at(-1);
    if (last && this.goesOn(last, change, kind, time)) {
      if (kind === 'type') last.inserted += change.inserted;
      else Object.assign(last, { at: change.at, removed: change.removed + last.removed });
      Object.assign(last, { time, after, closed: kind === 'type' && ends(change.inserted) });
      return;
    }
    this.done.push({ ...change, kind, time, before, after, closed: kind === 'type' && ends(change.inserted) });
    if (this.done.length > LIMIT) this.done.shift();
    this.undone = [];
  }

  /** The cursor was put elsewhere: what is typed next is a step of its own. */
  close() {
    for (const step of this.done) step.closed = true;
  }

  undo(): Step | undefined {
    const step = this.done.pop();
    if (step) this.undone.push({ ...step, closed: true });
    return step;
  }

  redo(): Step | undefined {
    const step = this.undone.pop();
    if (step) this.done.push(step);
    return step;
  }

  private goesOn(last: Step, change: Change, kind: Kind, time: number): boolean {
    if (last.closed || last.kind !== kind || time - last.time >= PAUSE_MS) return false;
    if (kind === 'type') return change.removed === '' && change.at === last.at + last.inserted.length;
    if (kind === 'delete') return change.at + change.removed.length === last.at;
    return false;
  }
}

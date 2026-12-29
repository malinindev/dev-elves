import { type Change, History, type Kind } from './history.ts';

export class Editor {
  text = '';
  cursor = 0;
  private history = new History();

  constructor(private now: () => number = Date.now) {}

  open(text: string) {
    this.text = text;
    this.cursor = text.length;
    this.history = new History();
  }

  /** The state of the two buttons. */
  get buttons() {
    return { undo: this.history.canUndo, redo: this.history.canRedo };
  }

  type(letter: string) {
    this.change({ at: this.cursor, removed: '', inserted: letter }, 'type');
  }
  backspace() {
    if (this.cursor === 0) return;
    this.change({ at: this.cursor - 1, removed: this.text[this.cursor - 1] as string, inserted: '' }, 'delete');
  }
  paste(text: string) {
    if (text) this.change({ at: this.cursor, removed: '', inserted: text }, 'paste');
  }
  cut(from: number, to: number) {
    if (from < to) this.change({ at: from, removed: this.text.slice(from, to), inserted: '' }, 'cut');
  }
  /** Bold is written as `**text**`. */
  bold(from: number, to: number) {
    const text = this.text.slice(from, to);
    if (text) this.change({ at: from, removed: text, inserted: `**${text}**` }, 'format');
  }

  moveCursor(to: number) {
    const place = Math.max(0, Math.min(to, this.text.length));
    if (place === this.cursor) return;
    this.cursor = place;
    this.history.close();
  }

  undo() {
    const step = this.history.undo();
    if (!step) return;
    this.replace({ at: step.at, removed: step.inserted, inserted: step.removed });
    this.cursor = step.before;
  }
  redo() {
    const step = this.history.redo();
    if (!step) return;
    this.replace(step);
    this.cursor = step.after;
  }

  private change(change: Change, kind: Kind) {
    const before = this.cursor;
    this.replace(change);
    this.cursor = change.at + change.inserted.length;
    this.history.record(change, kind, this.now(), before, this.cursor);
  }
  private replace({ at, removed, inserted }: Change) {
    this.text = this.text.slice(0, at) + inserted + this.text.slice(at + removed.length);
  }
}

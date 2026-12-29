export type State = 'waiting' | 'uploading' | 'retrying' | 'uploaded' | 'failed' | 'cancelled';
export type Source = { name: string; size: number };
export type Item = Source & { id: number; state: State; sent: number; tries: number };
export type Summary = { uploaded: number; failed: number; cancelled: number };

/** The server refuses the file: another try gives the same. */
export class Rejected extends Error {}

export type Options = {
  /** Uploads a file; says how many bytes are sent, and ends early when the signal aborts. */
  send: (file: Source, sent: (bytes: number) => void, signal: AbortSignal) => Promise<void>;
  finished: (summary: Summary) => void;
  /** Calls back after a delay; gives a function that calls it off. */
  later?: (call: () => void, ms: number) => () => void;
};

const AT_ONCE = 3;
const MAX_SIZE = 100 * 1024 * 1024;
const DELAYS = [1000, 2000, 4000];

const byTimer: NonNullable<Options['later']> = (call, ms) => {
  const timer = setTimeout(call, ms);
  return () => clearTimeout(timer);
};

export class Uploads {
  readonly items: Item[] = [];
  private queue: Item[] = [];
  private paused = false;
  private told = true;
  private ids = 0;
  /** What stops a file now: its upload, or the wait for its next try. */
  private stops = new Map<number, () => void>();

  constructor(private options: Options) {}

  /** Adds the files of one drop; gives those that were refused. */
  add(files: Source[]): { name: string; reason: string }[] {
    const refused: { name: string; reason: string }[] = [];
    for (const { name, size } of files) {
      if (size === 0) refused.push({ name, reason: 'The file is empty.' });
      else if (size > MAX_SIZE) refused.push({ name, reason: 'The file is over 100 MB.' });
      else {
        const item: Item = { id: ++this.ids, name, size, state: 'waiting', sent: 0, tries: 0 };
        this.items.push(item);
        this.enqueue(item);
      }
    }
    this.next();
    return refused;
  }

  cancel(id: number) {
    const item = this.get(id);
    if (!['waiting', 'uploading', 'retrying'].includes(item.state)) return;
    item.state = 'cancelled';
    this.queue = this.queue.filter(each => each !== item);
    this.stops.get(id)?.();
    this.stops.delete(id);
    this.next();
  }

  retry(id: number) {
    const item = this.get(id);
    if (item.state !== 'failed') return;
    Object.assign(item, { state: 'waiting', tries: 0, sent: 0 });
    this.enqueue(item);
    this.next();
  }

  pause() {
    this.paused = true;
  }
  continue() {
    this.paused = false;
    this.next();
  }

  /** From 0 to 1. */
  get progress(): number {
    const counted = this.items.filter(({ state }) => state !== 'cancelled' && state !== 'failed');
    const size = counted.reduce((sum, item) => sum + item.size, 0);
    return size ? counted.reduce((sum, item) => sum + item.sent, 0) / size : 0;
  }

  private enqueue(item: Item) {
    this.queue.push(item);
    this.told = false;
  }

  /** Starts what may start now, and tells the page when nothing is left. */
  private next() {
    while (!this.paused && this.queue.length && this.count('uploading') < AT_ONCE) void this.upload(this.queue.shift() as Item);
    if (this.told || this.count('waiting') + this.count('uploading') + this.count('retrying')) return;
    this.told = true;
    this.options.finished({ uploaded: this.count('uploaded'), failed: this.count('failed'), cancelled: this.count('cancelled') });
  }

  private async upload(item: Item) {
    const abort = new AbortController();
    this.stops.set(item.id, () => abort.abort());
    Object.assign(item, { state: 'uploading', sent: 0, tries: item.tries + 1 });
    try {
      await this.options.send(item, bytes => { if (!abort.signal.aborted) item.sent = Math.min(bytes, item.size); }, abort.signal);
      if (abort.signal.aborted) return;
      Object.assign(item, { state: 'uploaded', sent: item.size });
    } catch (error) {
      if (abort.signal.aborted) return;
      const delay = DELAYS[item.tries - 1];
      if (error instanceof Rejected || delay === undefined) item.state = 'failed';
      else {
        // Its place is free for another file meanwhile.
        Object.assign(item, { state: 'retrying', sent: 0 });
        this.stops.set(item.id, (this.options.later ?? byTimer)(() => this.again(item), delay));
        this.next();
        return;
      }
    }
    this.stops.delete(item.id);
    this.next();
  }

  /** The wait is over. It was in the queue before those that wait there, so it does not queue again. */
  private again(item: Item) {
    if (!this.paused) return void this.upload(item);
    item.state = 'waiting';
    this.queue.unshift(item);
  }

  private count(state: State) {
    return this.items.filter(item => item.state === state).length;
  }
  private get(id: number): Item {
    const item = this.items.find(each => each.id === id);
    if (!item) throw new Error('There is no such upload.');
    return item;
  }
}

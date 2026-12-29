import { describe, expect, test } from 'bun:test';
import { Rejected, type Source, type Summary, Uploads } from '../src/queue.ts';

function page() {
  const running = new Map<string, { sent: (bytes: number) => void; end: (error?: Error) => Promise<void>; aborted: () => boolean }>();
  const told: Summary[] = [];
  const waits: { ms: number; call: () => void }[] = [];
  const started: string[] = [];
  const uploads = new Uploads({
    send: ({ name }, sent, signal) =>
      new Promise((resolve, reject) => {
        started.push(name);
        running.set(name, {
          sent,
          aborted: () => signal.aborted,
          end: async error => {
            running.delete(name);
            if (error) reject(error);
            else resolve();
            await Bun.sleep(0);
          },
        });
      }),
    finished: summary => told.push(summary),
    later: (call, ms) => {
      const wait = { ms, call };
      waits.push(wait);
      return () => void waits.splice(waits.indexOf(wait), 1);
    },
  });
  const files = (...names: string[]): Source[] => names.map(name => ({ name, size: 100 }));
  const on = (name: string) => running.get(name) as NonNullable<ReturnType<typeof running.get>>;
  /** Lets the shortest wait end. */
  const wake = () => waits.sort((a, b) => a.ms - b.ms).shift()?.call();
  return { uploads, running, told, waits, started, files, on, wake };
}

test('three at a time, in order', async () => {
  const { uploads, running, on, files } = page();
  uploads.add(files('a', 'b', 'c', 'd', 'e'));
  expect([...running.keys()]).toEqual(['a', 'b', 'c']);
  await on('b').end();
  expect([...running.keys()]).toEqual(['a', 'c', 'd']);
});

test('files that are refused do not stop the others', () => {
  const { uploads, running, files } = page();
  expect(uploads.add([{ name: 'empty', size: 0 }, ...files('a'), { name: 'big', size: 100 * 1024 * 1024 + 1 }])).toEqual([
    { name: 'empty', reason: 'The file is empty.' },
    { name: 'big', reason: 'The file is over 100 MB.' },
  ]);
  expect([...running.keys()]).toEqual(['a']);
});

describe('a failure', () => {
  test('is tried again after 1, 2 and 4 seconds, then by hand', async () => {
    const { uploads, waits, on, files, wake, told } = page();
    uploads.add(files('a'));
    for (const ms of [1000, 2000, 4000]) {
      await on('a').end(new Error('no network'));
      expect(waits.map(wait => wait.ms)).toEqual([ms]);
      wake();
    }
    await on('a').end(new Error('no network'));
    expect(told).toEqual([{ uploaded: 0, failed: 1, cancelled: 0 }]);
    uploads.retry(1);
    await on('a').end();
    expect(told.at(-1)).toEqual({ uploaded: 1, failed: 0, cancelled: 0 });
  });
  test('frees its place for the next file', async () => {
    const { uploads, running, on, files } = page();
    uploads.add(files('a', 'b', 'c', 'd'));
    await on('a').end(new Error('no network'));
    expect([...running.keys()]).toEqual(['b', 'c', 'd']);
  });
  test('of a refused file is final', async () => {
    const { uploads, waits, on, files } = page();
    uploads.add(files('a'));
    await on('a').end(new Rejected());
    expect(waits).toEqual([]);
    expect(uploads.items[0]?.state).toBe('failed');
  });
});

test('a cancelled file does not upload', async () => {
  const { uploads, on, files, wake, started, told } = page();
  uploads.add(files('a', 'b', 'c', 'd', 'e'));
  uploads.cancel(4);
  const upload = on('a');
  uploads.cancel(1);
  expect(upload.aborted()).toBe(true);
  await on('b').end(new Error('no network'));
  uploads.cancel(2);
  wake();
  await on('c').end();
  await on('e').end();
  expect(started).toEqual(['a', 'b', 'c', 'e']);
  expect(told).toEqual([{ uploaded: 2, failed: 0, cancelled: 3 }]);
});

test('paused, it starts nothing', async () => {
  const { uploads, running, on, files, wake } = page();
  uploads.add(files('a', 'b', 'c', 'd'));
  uploads.pause();
  await on('a').end(new Error('no network'));
  wake();
  await on('b').end();
  expect([...running.keys()]).toEqual(['c']);
  uploads.continue();
  expect([...running.keys()]).toEqual(['c', 'a', 'd']);
});

test('the progress is by size', () => {
  const { uploads, on, files } = page();
  uploads.add([...files('a', 'b'), { name: 'c', size: 200 }]);
  on('a').sent(50);
  expect(uploads.progress).toBe(50 / 400);
  uploads.cancel(3);
  expect(uploads.progress).toBe(50 / 200);
});

import { describe, expect, test } from 'bun:test';
import { load } from '../src/pages.ts';
import type { Sort, Task } from '../src/tasks.ts';

const task = (number: number, more: Partial<Task> = {}): Task => ({ number, title: `Task ${number}`, status: 'open', person: null, due: null, created: number, ...more });
const numbers = (tasks: Task[]) => tasks.map(each => each.number);

/** Loads page after page, as the list does when it is scrolled. */
function scroll(tasks: Task[], sort: Sort, size: number): number[] {
  const seen: number[] = [];
  let from: string | undefined;
  do {
    const page = load(tasks, {}, sort, { size, from });
    seen.push(...numbers(page.tasks));
    from = page.next ?? undefined;
  } while (from);
  return seen;
}

describe('filters', () => {
  const all = [task(1, { person: 'ann', title: 'Buy MILK' }), task(2, { status: 'done', title: 'milk the cow' }), task(3, { person: 'bob' })];
  test('add up', () => {
    expect(numbers(load(all, { text: 'milk' }, { by: 'created' }).tasks)).toEqual([1, 2]);
    expect(numbers(load(all, { text: 'milk', person: 'nobody' }, { by: 'created' }).tasks)).toEqual([2]);
    expect(load(all, { status: 'open' }, { by: 'created' }).total).toBe(2);
  });
});

describe('the order', () => {
  const dates = [task(1), task(2, { due: '2026-05-02' }), task(3, { due: '2026-05-01' }), task(4, { due: '2026-05-02' }), task(5)];
  test('has no date last, and equal ones by number', () => {
    expect(numbers(load(dates, {}, { by: 'due' }).tasks)).toEqual([3, 2, 4, 1, 5]);
    expect(numbers(load(dates, {}, { by: 'due', down: true }).tasks)).toEqual([2, 4, 3, 1, 5]);
  });
  test('of titles does not look at the case', () => {
    const all = [task(1, { title: 'beta' }), task(2, { title: 'Alpha' }), task(3, { title: 'ALPHA' }), task(4, { title: 'Gamma' })];
    expect(numbers(load(all, {}, { by: 'title' }).tasks)).toEqual([2, 3, 1, 4]);
  });
  test('is the same page by page', () => {
    for (const down of [false, true]) {
      for (const by of ['due', 'created'] as const) {
        const whole = numbers(load(dates, {}, { by, down }).tasks);
        for (const size of [1, 2, 3]) expect(scroll(dates, { by, down }, size)).toEqual(whole);
      }
      const titled = ['Pear', 'Apple', 'Fig', 'Apple', 'Quince'].map((title, at) => task(at + 1, { title }));
      expect(scroll(titled, { by: 'title', down }, 2)).toEqual(numbers(load(titled, {}, { by: 'title', down }).tasks));
    }
  });
});

test('a task that goes or comes moves no other', () => {
  const all = [1, 2, 3, 4].map(number => task(number));
  const first = load(all, {}, { by: 'created' }, { size: 2 });
  expect(first.total).toBe(4);
  const later = [task(0), ...all.filter(each => each.number !== 2)];
  const second = load(later, {}, { by: 'created' }, { size: 2, from: first.next as string });
  expect(numbers(second.tasks)).toEqual([3, 4]);
  expect(second.next).toBeNull();
  expect(second.total).toBeUndefined();
});

test('sizes and places that are refused', () => {
  const all = [task(1), task(2)];
  expect(() => load(all, {}, { by: 'due' }, { size: 101 })).toThrow('1 to 100');
  expect(() => load(all, {}, { by: 'due' }, { from: 'nonsense' })).toThrow('cannot be read');
  const { next } = load(all, {}, { by: 'due' }, { size: 1 });
  expect(() => load(all, {}, { by: 'due', down: true }, { from: next as string })).toThrow('another sort order');
});

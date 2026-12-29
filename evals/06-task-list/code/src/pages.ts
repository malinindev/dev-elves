import { type Filter, order, passes, type Sort, type Task } from './tasks.ts';

export type Page = { tasks: Task[]; next: string | null; total?: number };

const PAGE = 50;
const MOST = 100;

/** Where a page ended: the value the list is sorted by, and the number of the last task. */
type Place = { by: Sort['by']; down: boolean; value: string | number | null; number: number };

const write = (place: Place) => Buffer.from(JSON.stringify(place)).toString('base64url');

function read(text: string, { by, down = false }: Sort): Place {
  let place: Partial<Place> | null;
  try {
    place = JSON.parse(Buffer.from(text, 'base64url').toString()) as Partial<Place> | null;
  } catch {
    place = null;
  }
  const { value, number } = place ?? {};
  const fits = by === 'created' ? typeof value === 'number' : typeof value === 'string' || (by === 'due' && value === null);
  if (!Number.isInteger(number) || !fits) throw new RangeError('The place to go on from cannot be read.');
  if (place?.by !== by || place.down !== down) throw new RangeError('The place to go on from is of another sort order.');
  return place as Place;
}

/** Whether a task comes after the place, by value and not by position: tasks come and go between two pages. */
function isAfter(task: Task, { by, down, value, number }: Place): boolean {
  const own = task[by];
  if (own === value) return task.number > number;
  if (own === null || value === null) return own === null;
  return down ? own < value : own > value;
}

export function load(all: Task[], filter: Filter, sort: Sort, { size = PAGE, from }: { size?: number; from?: string } = {}): Page {
  if (!Number.isInteger(size) || size < 1 || size > MOST) throw new RangeError(`A page has 1 to ${MOST} tasks.`);
  const place = from === undefined ? null : read(from, sort);
  const list = all.filter(task => passes(task, filter)).sort((a, b) => order(a, b, sort));
  const rest = place ? list.filter(task => isAfter(task, place)) : list;
  const tasks = rest.slice(0, size);
  const last = tasks.at(-1);
  const next = last && rest.length > size ? write({ by: sort.by, down: sort.down ?? false, value: last[sort.by], number: last.number }) : null;
  return { tasks, next, ...(place ? {} : { total: list.length }) };
}

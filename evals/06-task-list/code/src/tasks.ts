export type Status = 'open' | 'doing' | 'done';
export type Task = { number: number; title: string; status: Status; person: string | null; due: string | null; created: number };
export type Filter = { status?: Status; person?: string | 'nobody'; text?: string };
export type Sort = { by: 'due' | 'title' | 'created'; down?: boolean };

export function passes(task: Task, { status, person, text }: Filter): boolean {
  if (status && task.status !== status) return false;
  if (person && task.person !== (person === 'nobody' ? null : person)) return false;
  return !text || task.title.toLowerCase().includes(text.trim().toLowerCase());
}

const titles = new Intl.Collator('en', { sensitivity: 'accent' });

/** Below 0 when `a` comes before `b` in the list. */
export function order(a: Task, b: Task, { by, down }: Sort): number {
  const turn = down ? -1 : 1;
  let difference = 0;
  if (by === 'title') difference = titles.compare(a.title, b.title) * turn;
  else if (by === 'created') difference = (a.created - b.created) * turn;
  else if (a.due !== b.due) {
    // No date is last whichever way the list goes.
    if (a.due === null) return 1;
    if (b.due === null) return -1;
    difference = (a.due < b.due ? -1 : 1) * turn;
  }
  return difference || a.number - b.number;
}

// A lite run has no planning step: its author plans in a few lines and goes on. What the later steps
// read of a plan is laid out from the task: a document, one pull request with one unit, which the
// author may split (flow.ts), no scenario and no requirement. So the rest of Engineering, and a
// run that goes on from this one (take-over.ts), finds what it always finds.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Says that the run is lite. It lies with the plan's files, so a run that takes those over is lite too. */
export const LITE = join('plan', 'lite');
/** The unit of a pull request, which has one: the whole task, or its part. */
export const unitAt = (at: number) => (at ? `task-${at + 1}` : 'task');

/** The first line of a text, for the names people see. */
export function nameOf(task: string): string {
  const line = task.split('\n').map(each => each.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? 'change';
  return line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line;
}

/** Lays out the task, with the item's specification (`spec`) when it has one. */
export function layOutTask(artifacts: string, task: string, spec: string, branch: string) {
  const write = (file: string, text: string) => writeFileSync(join(artifacts, file), text);
  const name = nameOf(task);
  const document = spec ? `${spec.trimEnd()}\n\n## The task as it was given to this run\n\n${task.trim()}\n` : `${task.trim()}\n`;
  mkdirSync(join(artifacts, 'plan'), { recursive: true });
  mkdirSync(join(artifacts, 'qa'), { recursive: true });
  write('doc.md', document);
  write(LITE, '');
  write('plan/slices.json', JSON.stringify([{ name, title: name, branch, units: [{ id: unitAt(0), title: name }] }], null, 2));
  write('plan/requirements.json', '[]');
  write('qa/scenarios.json', '[]');
  // Last: with it the plan counts as whole (earlier-run.ts).
  write('plan/approved-doc.md', document);
}

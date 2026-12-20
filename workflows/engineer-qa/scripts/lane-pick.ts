// Gives each lane's tester its next group of checks, with the scenarios' steps, the lane's
// accounts and why an earlier answer for a check was not taken. A lane with nothing left gets
// nothing, and its tester does not run.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { MAX_LANES, QA_DIR } from '../../.shared/qa-app.ts';
import { type Check, ownFile, pickGroup } from '../../.shared/qa-lanes.ts';

const dir = QA_DIR();
const lanes = Number(input('lanes'));
const scenarios = existsSync(join(dir, 'scenarios.md')) ? readFileSync(join(dir, 'scenarios.md'), 'utf8') : '';
/** A scenario's section of scenarios.md: its `## ID: title` heading and steps. */
const section = (id: string) => scenarios.split(/^(?=## )/m).find(part => part.startsWith(`## ${id}:`))?.trim() ?? `## ${id}`;

function work(lane: number, checks: Check[]): string {
  if (!checks.length) return '';
  const accounts = JSON.parse(readFileSync(join(dir, 'lanes', String(lane), 'accounts.json'), 'utf8')) as string[];
  const users = accounts.length ? accounts.map((user, i) => `${i ? 'second' : 'first'} user: ${user}`).join('\n') : '';
  const listed = checks.map(check => [
    section(check.id),
    `Its test: \`${ownFile(check)}\`.`,
    check.note ? `An earlier tester's answer for it was not taken: ${check.note}` : '',
  ].filter(Boolean).join('\n\n'));
  return [`Project: ${checks[0].device}`, users ? `Your accounts:\n${users}` : '', ...listed].filter(Boolean).join('\n\n');
}

const picked = Array.from({ length: MAX_LANES }, (_, i) => (i < lanes ? work(i + 1, pickGroup(i + 1, dir)) : ''));
emit({
  finished: picked.every(text => !text),
  has1: Boolean(picked[0]),
  has2: Boolean(picked[1]),
  has3: Boolean(picked[2]),
  work1: picked[0],
  work2: picked[1],
  work3: picked[2],
});

// Gives each lane's tester its next group of checks, with the scenarios' steps, the lane's
// accounts and why an earlier answer for a check was not taken. A lane with nothing left gets
// nothing, and its tester does not run. A group still in hand was never recorded: the first loop's
// record step did not finish. Its answers are taken first, as that step would, an app that stopped
// included.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, packDir } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { MAX_LANES, QA_DIR } from '../../.shared/qa-app.ts';
import { type Answer, type Check, groupInHand, ownFile, pickGroup, recordSessions } from '../../.shared/qa-lanes.ts';

const dir = QA_DIR();
const lanes = Number(input('lanes'));
const scenarios = existsSync(join(dir, 'scenarios.md')) ? readFileSync(join(dir, 'scenarios.md'), 'utf8') : '';
/** A scenario's section of scenarios.md: its `## ID: title` heading and steps. */
const frozen = join(process.env.ARTIFACTS_DIR ?? '', 'plan', 'scenario-ids.json');
const ids = existsSync(frozen) ? (JSON.parse(readFileSync(frozen, 'utf8')) as string[]) : [];
const escape = (id: string) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Split at the plan's scenario headings only, so a `## ` line inside a scenario's steps stays in it.
const sections = scenarios.split(ids.length ? new RegExp(`^(?=## (?:${ids.map(escape).join('|')}): )`, 'm') : /^(?=## )/m);
const section = (id: string) => sections.find(part => part.startsWith(`## ${id}: `))?.trim() ?? `## ${id}`;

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

if (Array.from({ length: Math.min(lanes, MAX_LANES) }, (_, i) => groupInHand(i + 1, dir)).some(Boolean)) {
  await recordSessions(lanes, lane => latestOutput(`testers.tester-${lane}`) as { results: Answer[]; summary: string } | null, join(packDir(), '.shared', 'qa-tool-guard.ts'), dir);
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

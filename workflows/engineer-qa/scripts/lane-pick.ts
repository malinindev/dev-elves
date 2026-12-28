// Gives each lane's tester its next checks, with the scenarios' steps, the lane's accounts and why
// a check is there again, and its browser for the device they are on. A lane with nothing left gets
// nothing, and its tester does not run. A group still in hand was never recorded: the run was cut
// off. Its answers are taken first, as the record step would, an app that stopped included.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { emit, input, packDir } from 'archon:script';
import { exists, read } from '../../.shared/journal.ts';
import { latestOutput } from '../../.shared/outcomes.ts';
import { laneDir, MAX_LANES, QA_DIR } from '../../.shared/qa-app.ts';
import { DEVICES, writeTesterConfig } from '../../.shared/qa-browser.ts';
import { type Answer, type Check, groupInHand, pickGroup, recordSessions } from '../../.shared/qa-lanes.ts';
import { rawVideo } from '../../.shared/qa-video.ts';

const dir = QA_DIR();
const lanes = Number(input('lanes'));
const load = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
const planned = (JSON.parse(load('scenarios.json') || '[]') as { id: string }[]).map(s => s.id);
const escape = (id: string) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Split at the headings of every scenario of the plan, asked for now or not, and at no other `## ` line.
const sections = load('scenarios.md').split(planned.length ? new RegExp(`^(?=## (?:${planned.map(escape).join('|')}): )`, 'm') : /^(?=## )/m);
/** A scenario's section of scenarios.md: its `## ID: title` heading and steps. */
const section = (id: string) => sections.find(part => part.startsWith(`## ${id}: `))?.trim() ?? `## ${id}`;
/** What looked wrong before and is not the change's: nobody needs it twice. */
const known = (exists() ? read().looks : []).filter(look => look.status === 'older' || look.status === 'left').map(look => `- ${look.text} (in ${look.scenario})`);

/** What the tester gives `browser_start_video` for a main scenario. */
function recording(check: Check, lane: number): string {
  const filename = rawVideo(check, lane, dir);
  mkdirSync(dirname(filename), { recursive: true });
  return `Record it: \`browser_start_video\` with \`${JSON.stringify({ filename, size: DEVICES[check.device]?.video, cursor: true })}\`.`;
}

function work(lane: number, checks: Check[]): string {
  if (!checks.length) return '';
  const accounts = JSON.parse(readFileSync(join(laneDir(lane, dir), 'accounts.json'), 'utf8')) as string[];
  const listed = checks.map(check => [
    section(check.id),
    check.main ? recording(check, lane) : '',
    check.note ? `It is checked again. ${check.note}` : '',
  ].filter(Boolean).join('\n\n'));
  return [
    `Device: ${checks[0]?.device}`,
    accounts.length ? `Your accounts:\n${accounts.map((user, i) => `${i ? 'second' : 'first'} user: ${user}`).join('\n')}` : '',
    known.length ? `Known, not to be reported in \`looks\` again unless worse than it says here:\n${known.join('\n')}` : '',
    ...listed,
  ].filter(Boolean).join('\n\n');
}

const numbers = Array.from({ length: MAX_LANES }, (_, i) => i + 1);
if (numbers.slice(0, lanes).some(lane => groupInHand(lane, dir))) {
  await recordSessions(lanes, lane => latestOutput(`testers.tester-${lane}`) as { results: Answer[]; summary: string } | null, dir);
}
const picked = numbers.map(lane => {
  const checks = lane <= lanes ? pickGroup(lane, dir) : [];
  if (checks[0]) writeTesterConfig(lane, checks[0].device, checks.length, join(packDir(), '.shared', 'qa-tools.ts'));
  return work(lane, checks);
});
const [work1 = '', work2 = '', work3 = ''] = picked;
emit({ finished: picked.every(text => !text), has1: Boolean(work1), has2: Boolean(work2), has3: Boolean(work3), work1, work2, work3 });

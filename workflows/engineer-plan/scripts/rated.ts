// Codex's rating of the plan review's serious findings, checked: every finding the review rated
// critical or major is rated once, as serious or demoted. A rating that misses one or names one the
// review did not have is not taken, and every original finding stays serious. The planner gets the
// findings that stay serious by name, so it does not fix the demoted ones as major.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Finding = { id: string; title: string };
type Rate = { serious: Finding[]; demoted: { id: string; why: string }[]; open: boolean };

const original = JSON.parse(input('serious') || '[]') as Finding[];
const rate = JSON.parse(input('rate')) as Rate;
const rated = [...rate.serious.map(f => f.id), ...rate.demoted.map(f => f.id)];
const ids = original.map(f => f.id);
const valid = rated.length === ids.length && ids.every(id => rated.filter(r => r === id).length === 1);
const serious = valid ? original.filter(f => rate.serious.some(s => s.id === f.id)) : original;
const demoted = valid ? rate.demoted.map(d => ({ ...d, title: original.find(f => f.id === d.id)?.title ?? '' })) : [];

const dir = join(process.env.ARTIFACTS_DIR ?? '', 'plan');
mkdirSync(dir, { recursive: true });
const findings = join(dir, 'to-fix-1.md');
writeFileSync(
  findings,
  [
    `The review's report, with each finding's reasoning and suggested fix: ${input('report')}`,
    '',
    'Fix these findings, which stay critical or major by the plan\'s severity bar:',
    ...serious.map(f => `- ${f.id}: ${f.title}`),
    '',
    'Every other finding in that report is minor: fix one only when it is cheap and in passing.',
    ...demoted.map(d => `- ${d.id}: ${d.title} (demoted: ${d.why})`),
    valid ? '' : '\nThe rating did not rate every finding exactly once, so none was demoted.',
  ].join('\n'),
);
const open = serious.length > 0;
// The review was round 1: a fix and its check need a second round.
const fix = open && (Number(input('review_rounds')) || 5) > 1;
emit({ valid, open, fix, serious: JSON.stringify(serious), demoted: JSON.stringify(demoted), findings });

// What validation found, once: blind QA's failed scenarios (each with the test the tester
// recorded, which the fixes' replays run) and the requirements Codex found not met. They go to one
// file the fixer works from. What no fix of the code can settle (QA that could not run here, a
// requirement the check could not judge, what the change does that nobody asked for) is an open
// remark at once. A note a person continued a finished build with is a finding too. Also records
// where the fixes start, for the review of their commits.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { FAILING_FILE, REPAIR_FILE } from '../../.shared/qa-replay.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';

type Requirements = { items: { id: string; status: string; evidence: string }[]; unrequested?: string[]; deviations?: string[] } | null;
type QA = { ran: boolean; passed: boolean; report: string; problem: string; reason?: string } | null;
type Result = { id: string; device: string; status: 'pass' | 'fail' | 'blocked'; observed: string; test: string };

const artifacts = process.env.ARTIFACTS_DIR ?? '';
// Read from the node-outcome listing, not bound: a binding to a check that failed would fail this
// step, and what the other check found would never reach the fixer.
const requirements = latestOutput('requirements') as Requirements;
const qa = latestOutput('qa__finish') as QA;
const ui = input('ui') === 'true';

// A line that starts with the ID, as in `R1.`, `- AE1 (R1, R2).` or `### AE2: title`.
const idLines = (text: string, prefix: string) =>
  [...text.matchAll(new RegExp(`^\\s*(?:#{1,6}\\s+|[-*+]\\s+|\\d+\\.\\s+)?(?:\\*\\*|__)?((?:${prefix})\\d+)\\b`, 'gm'))].map(m => m[1]);
const documents = [join(artifacts, 'plan', 'approved-doc.md'), join(artifacts, 'doc.md')].filter(existsSync).map(doc => readFileSync(doc, 'utf8'));
/** The conditions of approval (AC-IDs) of a plan from a pack before 0.10.0: one not shown met is fixed. */
const conditions = new Set(documents.flatMap(text => idLines(text.split(/^## Conditions of approval\s*$/m)[1]?.split(/^## /m)[0] ?? '', 'AC')));
/** Every requirement (R-ID), acceptance example (AE-ID) and condition of approval of the plan. */
const planIds = [...new Set([...documents.flatMap(text => idLines(text, 'R|AE')), ...conditions])];

const fix: string[] = [];
const open: string[] = [];
const failing: Result[] = [];

if (ui) {
  const problems: Record<string, string> = {
    'not-configured': 'The change has browser scenarios, but blind QA has no app to start or its settings are wrong, so it did not run. Run /setup-repo.',
    'no-scenarios': 'The plan has no acceptance scenario a tester can check in the app, so blind QA did not run.',
    'tool-missing': 'Blind QA cannot run on this machine, so it did not run.',
    'app-failed': 'The app did not start for blind QA, so it did not run.',
    environment: 'Blind QA could not carry out any scenario in this environment (sign-in, files or data), so it judged nothing. Check qa_login_test, qa_fixtures and qa_seed_command with /setup-repo.',
    incomplete: 'The blind QA tester returned no answer, so QA judged nothing.',
  };
  if (!qa) open.push('Blind QA did not report.');
  else if (problems[qa.problem]) open.push(`${problems[qa.problem]}${qa.reason ? ` Why: ${qa.reason}` : ''} See ${qa.report}.`);
  else if (!qa.passed) {
    const results = JSON.parse(readFileSync(join(QA_DIR(), 'results.json'), 'utf8')) as Result[];
    for (const r of results.filter(r => r.status !== 'pass')) {
      const test = r.test ? ` Its recorded test, which must pass after the fix: \`$ARTIFACTS_DIR/qa/${r.test}\` (project ${r.device}).` : ' No test was recorded for it.';
      fix.push(r.status === 'blocked'
        ? `Blind QA could not carry out scenario ${r.id} on ${r.device}: ${r.observed}`
        : `Blind QA: scenario ${r.id} fails on ${r.device}: ${r.observed}.${test}`);
      if (r.status === 'fail' && r.test) failing.push(r);
    }
  }
}

if (!requirements) open.push('The requirements check (Codex) did not report, so no requirement was checked against the code.');
else {
  for (const item of requirements.items) {
    if (item.status === 'not-met') fix.push(`Requirement ${item.id} is not met: ${item.evidence}`);
    else if (item.status !== 'met' && conditions.has(item.id)) fix.push(`Condition of approval ${item.id} is not shown met: ${item.evidence}`);
    else if (item.status !== 'met') open.push(`Requirement ${item.id} could not be shown met: ${item.evidence}`);
  }
  const checked = new Set(requirements.items.map(item => item.id));
  const skipped = planIds.filter(id => !checked.has(id));
  if (skipped.length) open.push(`The requirements check (Codex) did not judge ${skipped.join(', ')}, so they were not checked against the code.`);
  for (const text of requirements.unrequested ?? []) open.push(`The change does what no requirement asks: ${text}`);
  for (const text of requirements.deviations ?? []) open.push(`The change departs from the plan: ${text}`);
}

// A person who continued a finished build asked for something: validation's fix does it, even
// when nothing else was found.
const note = join(artifacts, 'note.md');
if (existsSync(note)) fix.push(`A person continued the run after it stopped and asked for this; do it: ${readFileSync(note, 'utf8').replace(/^[^\n]*\n+/, '').trim()}`);

addRemarks(WHOLE, open);
mkdirSync(join(artifacts, 'check'), { recursive: true });
mkdirSync(QA_DIR(), { recursive: true });
const file = join(artifacts, 'check', 'findings.md');
writeFileSync(file, fix.length ? `${fix.map(f => `- ${f}`).join('\n')}\n` : 'None.\n');
writeFileSync(FAILING_FILE(), JSON.stringify(failing, null, 2));
// Every fix attempt replays all of these: a fix of one may break another that passed before it.
writeFileSync(REPAIR_FILE(), JSON.stringify(failing, null, 2));
const start = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
emit({ any: fix.length > 0, findings: file, start });

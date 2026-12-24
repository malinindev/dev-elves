// Turns the results the lanes kept into the report a person reads and `qa/results.json`, where the
// results of checks this round did not ask for stay. Every check asked for gets one result: one no
// lane kept a result for (QA stopped before it) is not a pass. A round in which no scenario was
// carried out is no QA result: the environment failed (files, data), not the change, and `reason`
// says why, in the testers' words. Of a start that failed it gives the first line: the rest is the
// app's or the seed's log, which stays in the report, out of the pull requests.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { finishRound, laneResults, type Result, roundChecks, seenLeft } from '../../.shared/qa-lanes.ts';

const dir = QA_DIR();
const answer = laneResults(dir);
const taken = [...answer.results, ...seenLeft(dir)];
const problem = input('problem');
const report = join(dir, 'report.md');
/** Why QA judged nothing, short enough for a remark of the pull requests. */
const shorten = (text: string) => (text.length > 1000 ? `${text.slice(0, 1000)}…` : text).trim();

if (problem !== 'no-scenarios') finishRound(!problem, dir);
if (problem) {
  writeFileSync(report, `# Blind QA\n\nQA did not run: ${problem}. ${input('error')}\n`);
  emit({ ran: false, passed: false, report, problem, reason: shorten((input('error').split('\n')[0] ?? '').replace(/ Its log ends with:$/, '')) });
} else if (!taken.length) {
  writeFileSync(report, '# Blind QA\n\nThe testers returned no result.\n');
  emit({ ran: false, passed: false, report, problem: 'incomplete', reason: '' });
} else {
  const same = (a: { id: string; device: string }, b: { id: string; device: string }) => a.id === b.id && a.device === b.device;
  const expected = roundChecks(dir);
  const results = expected.map((c): Result => taken.find(r => same(r, c)) ?? { ...c, status: 'blocked', observed: 'Not checked: a tester session failed twice and QA stopped before it got to this check.', looks: [], lane: 1 });
  const file = join(dir, 'results.json');
  const others = (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Result[]) : []).filter(r => !expected.some(c => same(c, r)));
  writeFileSync(file, JSON.stringify([...others, ...results], null, 2));
  const environment = results.every(r => r.status === 'blocked');
  const passed = results.every(r => r.status === 'pass');
  const lines = [...results, ...others].map(r => `- **${r.id} (${r.device}): ${r.status.toUpperCase()}**. ${[r.observed, ...r.looks.map(text => `Looks wrong: ${text}`)].join(' ')}`);
  const verdict = environment ? 'QA could not carry out any scenario in this environment, so it judged nothing.' : `${results.filter(r => r.status === 'pass').length} of ${results.length} checks passed.`;
  writeFileSync(report, `# Blind QA\n\n${verdict}\n\n${answer.summary}\n\n${lines.join('\n')}\n`);
  if (environment) emit({ ran: false, passed: false, report, problem: 'environment', reason: shorten(answer.summary) });
  else emit({ ran: true, passed, report, problem: passed ? '' : 'failed', reason: '' });
}

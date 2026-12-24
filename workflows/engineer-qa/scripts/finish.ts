// Turns the results the lanes kept into the report a person reads and the list of recorded tests
// the replays run (`qa/results.json`), where the results of checks this round did not ask for stay.
// Every check asked for gets one result: one no lane kept a result for (QA stopped before it) is
// not a pass, and a pass or fail with no test file written is said. A round in which no scenario
// was carried out (each blocked or left out) is no QA result: the environment failed (sign-in,
// files, data), not the change, and `reason` says why, in the testers' words. Of a start that
// failed it gives the first line: the rest of its error is the app's or the seed's log, which
// stays in the report, out of the pull requests.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { finishRound, keepPrevious, laneResults, ownFile, type Result, roundChecks, seenLeft } from '../../.shared/qa-lanes.ts';

const dir = QA_DIR();
const answer = laneResults(dir);
// A result seen while an app was down stands for a check QA stopped before it checked again.
const left = seenLeft(dir);
const problem = input('problem');
const report = join(dir, 'report.md');
/** Why QA judged nothing, short enough for a remark of the pull requests. */
const shorten = (text: string) => (text.length > 1000 ? `${text.slice(0, 1000)}…` : text).trim();

if (problem !== 'no-scenarios') finishRound(!problem, dir);
if (problem) {
  writeFileSync(report, `# Blind QA\n\nQA did not run: ${problem}. ${input('error')}\n`);
  emit({ ran: false, passed: false, report, problem, reason: shorten((input('error').split('\n')[0] ?? '').replace(/ Its log ends with:$/, '')) });
} else if (!answer.results.length && !left.length) {
  writeFileSync(report, '# Blind QA\n\nThe testers returned no result.\n');
  emit({ ran: false, passed: false, report, problem: 'incomplete', reason: '' });
} else {
  const expected = roundChecks(dir);
  const taken = [...answer.results, ...left];
  const answers = (c: { id: string; device: string }) => taken.filter(r => r.id === c.id && r.device === c.device);
  const written = (r: Result) => r.test === ownFile(r) && existsSync(join(dir, r.test));
  // One result per expected check: one no lane kept was never checked, because QA stopped.
  const results: Result[] = expected.map(c => {
    const [found] = answers(c);
    if (found) return { ...found, test: written(found) ? found.test : found.status === 'fail' ? keepPrevious(c, dir) : '' };
    return { ...c, status: 'blocked', observed: 'Not checked: a tester session failed twice and QA stopped before it got to this check.', test: '', lane: 1 };
  });
  const file = join(dir, 'results.json');
  const others = (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Result[]) : []).filter(r => !expected.some(c => c.id === r.id && c.device === r.device));
  writeFileSync(file, JSON.stringify([...others, ...results], null, 2));
  const environment = results.length > 0 && expected.every((c, i) => results[i].status === 'blocked' || answers(c).length === 0);
  const passed = results.length > 0 && results.every(r => r.status === 'pass');
  const lines = [...results, ...others].map(r => `- **${r.id} (${r.device}): ${r.status.toUpperCase()}**. ${r.observed}${r.status !== 'blocked' && !r.test ? ' (no test recorded)' : ''}`);
  const verdict = environment
    ? 'QA could not carry out any scenario in this environment, so it judged nothing.'
    : `${results.filter(r => r.status === 'pass').length} of ${results.length} checks passed.`;
  writeFileSync(report, `# Blind QA\n\n${verdict}\n\n${answer.summary}\n\n${lines.join('\n')}\n`);
  if (environment) emit({ ran: false, passed: false, report, problem: 'environment', reason: shorten(answer.summary) });
  else emit({ ran: true, passed, report, problem: passed ? '' : 'failed', reason: '' });
}

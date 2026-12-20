// Turns the tester's answer into the report a person reads and the list of recorded tests the
// replays run (`qa/results.json`). Every scenario frozen when the plan was extracted is expected
// on every project QA checks, matched by ID: a missing or duplicated check is not a pass, and a
// pass or fail with no test file written is said. A round in which the tester carried out no
// scenario (each blocked or left out) is no QA result: the environment failed (sign-in, files,
// data), not the change, and `reason` says why, in the tester's words. A start that failed gives
// none: its error holds the app's and the seed's logs, which stay in the report, out of the pull
// requests.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { lastOutput } from '../../.shared/outcomes.ts';
import { QA_DIR } from '../../.shared/qa-app.ts';

type Result = { id: string; device: string; status: 'pass' | 'fail' | 'blocked'; observed: string; test: string };
type Answer = { results: Result[]; summary: string } | null;

const dir = QA_DIR();
// Read from the node-outcome listing: a tester that failed outright gave no answer, which counts
// as such, rather than failing this report.
const answer = lastOutput('qa') as Answer;
const problem = input('problem');
const projects = input('projects').split(',').map(d => d.trim()).filter(Boolean);
const report = join(dir, 'report.md');
/** Why QA judged nothing, short enough for a remark of the pull requests. */
const shorten = (text: string) => (text.length > 1000 ? `${text.slice(0, 1000)}…` : text).trim();

if (problem) {
  writeFileSync(report, `# Blind QA\n\nQA did not run: ${problem}. ${input('error')}\n`);
  emit({ ran: false, passed: false, report, problem, reason: '' });
} else if (!answer) {
  writeFileSync(report, '# Blind QA\n\nThe tester returned no answer.\n');
  emit({ ran: false, passed: false, report, problem: 'incomplete', reason: '' });
} else {
  const frozen = join(process.env.ARTIFACTS_DIR ?? '', 'plan', 'scenario-ids.json');
  const ids = existsSync(frozen) ? (JSON.parse(readFileSync(frozen, 'utf8')) as string[]) : [];
  const expected = ids.flatMap(id => (projects.length ? projects : ['desktop']).map(device => ({ id, device })));
  const answers = (c: { id: string; device: string }) => answer.results.filter(r => r.id === c.id && r.device === c.device);
  // A check's test is its own file, by its ID and project, so no test stands for two scenarios.
  const ownFile = (r: Result) => (r.device === 'desktop' ? `tests/${r.id}.spec.ts` : `tests/${r.device}/${r.id}.spec.ts`);
  const written = (r: Result) => r.test === ownFile(r) && existsSync(join(dir, r.test));
  // One result per expected check: a missing or duplicated one is a failure without a test.
  const results: Result[] = expected.map(c => {
    const found = answers(c);
    if (found.length === 1) return { ...found[0], test: written(found[0]) ? found[0].test : '' };
    return { ...c, status: 'fail', observed: found.length ? 'The tester reported this check more than once.' : 'The tester did not check it.', test: '' };
  });
  writeFileSync(join(dir, 'results.json'), JSON.stringify(results, null, 2));
  const environment = results.length > 0 && expected.every((c, i) => results[i].status === 'blocked' || answers(c).length === 0);
  const passed = results.length > 0 && results.every(r => r.status === 'pass');
  const unit = projects.length > 1 ? 'checks (scenario × project)' : 'scenarios';
  const lines = results.map(r => `- **${r.id} (${r.device}): ${r.status.toUpperCase()}**. ${r.observed}${r.status !== 'blocked' && !r.test ? ' (no test recorded)' : ''}`);
  const verdict = environment
    ? 'QA could not carry out any scenario in this environment, so it judged nothing.'
    : `${results.filter(r => r.status === 'pass').length} of ${results.length} ${unit} passed.`;
  writeFileSync(report, `# Blind QA\n\n${verdict}\n\n${answer.summary}\n\n${lines.join('\n')}\n`);
  if (environment) emit({ ran: false, passed: false, report, problem: 'environment', reason: shorten(answer.summary) });
  else emit({ ran: true, passed, report, problem: passed ? '' : 'failed', reason: '' });
}

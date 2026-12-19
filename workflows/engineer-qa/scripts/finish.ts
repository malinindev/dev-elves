// Turns the QA agent's answer into the report a person and the verdict read. A UI change passes
// only when every acceptance scenario frozen when the plan was extracted has a `pass` on every device QA
// checks, matched by ID: a missing, duplicated, failed or blocked check is not a pass. A round in
// which the tester carried out no scenario at all (each blocked or left out) is no QA result: the
// environment failed (sign-in, files, data), and the verdict treats it so.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Result = { id: string; device: string; status: 'pass' | 'fail' | 'blocked'; observed: string };
type Answer = { results: Result[]; summary: string } | null;

const dir = join(process.env.ARTIFACTS_DIR ?? '', 'qa');
const text = input('answer');
const answer: Answer = text && text !== 'null' ? (JSON.parse(text) as Answer) : null;
const problem = input('problem');
const devices = input('devices').split(',').map(d => d.trim()).filter(Boolean);
const report = join(dir, 'report.md');

/** A check's evidence: `AE1.png` on the desktop, `AE1-mobile.png` on the phone. */
const evidenceName = (id: string, device: string, ext: string) => `${id}${device === 'desktop' ? '' : `-${device}`}.${ext}`;

if (problem) {
  writeFileSync(report, `# Blind QA\n\nQA did not run: ${problem}. ${input('error')}\n`);
  emit({ ran: false, passed: false, report, problem });
} else if (!answer) {
  emit({ ran: false, passed: false, report: '', problem: 'incomplete' });
} else {
  // Scenarios frozen when the plan was extracted stay expected even if the scenario file loses one.
  const frozen = join(process.env.ARTIFACTS_DIR ?? '', 'plan', 'scenario-ids.json');
  const current = [...readFileSync(join(dir, 'scenarios.md'), 'utf8').matchAll(/^## ([^:\n]+):/gm)].map(m => m[1].trim());
  const ids = [...new Set([...(existsSync(frozen) ? (JSON.parse(readFileSync(frozen, 'utf8')) as string[]) : []), ...current])];
  const expected = ids.flatMap(id => (devices.length ? devices : ['desktop']).map(device => ({ id, device, key: `${id} (${device})` })));
  const byKey = new Map<string, Result[]>();
  for (const result of answer.results) {
    const key = `${result.id} (${result.device})`;
    byKey.set(key, [...(byKey.get(key) ?? []), result]);
  }
  const gaps = expected.filter(c => byKey.get(c.key)?.length !== 1 || byKey.get(c.key)?.[0].status !== 'pass');
  const evidence = existsSync(dir) ? readdirSync(dir).filter(f => /\.(webm|mp4|png)$/.test(f)) : [];
  const lines = answer.results.map(r => `- **${r.id} (${r.device}): ${r.status.toUpperCase()}**. ${r.observed}`);
  const missing = expected.filter(c => !byKey.has(c.key)).map(c => `- **${c.key}: NOT CHECKED**`);
  writeFileSync(report, `# Blind QA\n\n${answer.summary}\n\n${[...lines, ...missing].join('\n')}\n\nEvidence: ${evidence.join(', ') || 'none'}\n`);
  const failed = answer.results.filter(r => r.status !== 'pass');
  // A pass needs this round's screenshot and video of the scenario on that device.
  const unproven = expected.filter(c => !evidence.includes(evidenceName(c.id, c.device, 'png')) || !evidence.includes(evidenceName(c.id, c.device, 'webm')));
  const passed = expected.length > 0 && gaps.length === 0 && failed.length === 0 && unproven.length === 0;
  // No expected check passed or failed (all blocked, or no answer for any): the environment
  // failed, so QA did not run on the change.
  const environment = expected.length > 0 && expected.every(c => (byKey.get(c.key) ?? []).every(r => r.status === 'blocked'));
  const unit = devices.length > 1 ? 'checks (scenario × device)' : 'scenarios';
  const totals = `${expected.length - gaps.length} of ${expected.length} ${unit} passed${unproven.length ? `; no screenshot or video for ${unproven.map(c => c.key).join(', ')}` : ''}.`;
  const verdict = environment ? `QA could not carry out any scenario in this environment, so it judged nothing: ${totals}` : totals;
  writeFileSync(report, readFileSync(report, 'utf8').replace('# Blind QA\n', `# Blind QA\n\n${verdict}\n`));
  if (environment) emit({ ran: false, passed: false, report, problem: 'environment' });
  else emit({ ran: true, passed, report, problem: passed ? '' : 'failed' });
}

// Turns the QA agent's answer into the report a person and the verdict read. A UI change passes
// only when every acceptance scenario frozen at plan approval has a `pass`, matched by ID: a
// missing, duplicated, failed or blocked scenario is not a pass.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Result = { id: string; status: 'pass' | 'fail' | 'blocked'; observed: string };
type Answer = { results: Result[]; summary: string } | null;

const dir = join(process.env.ARTIFACTS_DIR ?? '', 'qa');
const text = input('answer');
const answer: Answer = text && text !== 'null' ? (JSON.parse(text) as Answer) : null;
const problem = input('problem');
const report = join(dir, 'report.md');

if (problem) {
  writeFileSync(report, `# Blind QA\n\nQA did not run: ${problem}. ${input('error')}\n`);
  emit({ ran: false, passed: false, report, problem });
} else if (!answer) {
  emit({ ran: false, passed: false, report: '', problem: 'incomplete' });
} else {
  // Scenarios frozen at plan approval stay expected even if the scenario file loses one.
  const frozen = join(process.env.ARTIFACTS_DIR ?? '', 'plan', 'scenario-ids.json');
  const current = [...readFileSync(join(dir, 'scenarios.md'), 'utf8').matchAll(/^## ([^:\n]+):/gm)].map(m => m[1].trim());
  const expected = [...new Set([...(existsSync(frozen) ? (JSON.parse(readFileSync(frozen, 'utf8')) as string[]) : []), ...current])];
  const byId = new Map<string, Result[]>();
  for (const result of answer.results) byId.set(result.id, [...(byId.get(result.id) ?? []), result]);
  const gaps = expected.filter(id => byId.get(id)?.length !== 1 || byId.get(id)?.[0].status !== 'pass');
  const evidence = existsSync(dir) ? readdirSync(dir).filter(f => /\.(webm|mp4|png)$/.test(f)) : [];
  const lines = answer.results.map(r => `- **${r.id}: ${r.status.toUpperCase()}**. ${r.observed}`);
  const missing = expected.filter(id => !byId.has(id)).map(id => `- **${id}: NOT CHECKED**`);
  writeFileSync(report, `# Blind QA\n\n${answer.summary}\n\n${[...lines, ...missing].join('\n')}\n\nEvidence: ${evidence.join(', ') || 'none'}\n`);
  const failed = answer.results.filter(r => r.status !== 'pass');
  // A pass needs this round's screenshot and video of the scenario.
  const unproven = expected.filter(id => !evidence.includes(`${id}.png`) || !evidence.includes(`${id}.webm`));
  const passed = expected.length > 0 && gaps.length === 0 && failed.length === 0 && unproven.length === 0;
  const totals = `${expected.length - gaps.length} of ${expected.length} scenarios passed${unproven.length ? `; no screenshot or video for ${unproven.join(', ')}` : ''}.`;
  writeFileSync(report, readFileSync(report, 'utf8').replace('# Blind QA\n', `# Blind QA\n\n${totals}\n`));
  emit({ ran: true, passed, report, problem: passed ? '' : 'failed' });
}

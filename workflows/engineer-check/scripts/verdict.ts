// The round's verdict. The judge decides when the checks disagree; otherwise the consolidation
// does. Deterministic gates come first: they cannot be argued away.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Checked = { passed: boolean; log: string };
type Snapshot = { clean: boolean; problems: string };
type Reviewed = { complete: boolean; clean: boolean; report: string } | null;
type Decided = { decision: 'accept' | 'fix' | 'blocked'; findings: string; summary: string } | null;

const parse = <T>(name: string): T => {
  const text = input(name);
  return (text && text !== 'null' ? JSON.parse(text) : null) as T;
};
const integrate = parse<Checked>('integrate');
const snapshot = parse<Snapshot>('snapshot');
const review = parse<Reviewed>('code_review');
const decided = parse<Decided>('judge') ?? parse<Decided>('consolidate');

let decision: 'accept' | 'fix' | 'blocked' | 'revalidate';
let findings: string;
if (!integrate.passed) {
  decision = 'fix';
  findings = `The project's integration checks failed. Read the log: ${integrate.log}\n\n${readFileSync(integrate.log, 'utf8').slice(-4000)}`;
} else if (!snapshot.clean) {
  decision = 'fix';
  findings = snapshot.problems;
} else if (review && !review.complete) {
  decision = 'revalidate';
  findings = 'The code review did not complete; validation runs again.';
} else {
  decision = decided?.decision ?? 'fix';
  findings = decided?.findings ?? 'No verdict was recorded.';
}

const file = join(process.env.ARTIFACTS_DIR ?? '', 'check', `findings-${Date.now()}.md`);
writeFileSync(file, findings || 'None.');
emit({ decision, findings: file, summary: decided?.summary ?? findings.slice(0, 300) });

// The round's verdict. Mandatory checks are gates in code and cannot be argued away: a fix that
// did not complete, fixes that could not move to their pull requests, failed project checks, an
// unclean checkout, an incomplete or unclean code
// review, an unmet or unchecked requirement, a major test-quality problem, and for a UI change,
// blind QA that did not pass every scenario. Only when every gate holds does the consolidation (or the judge, when the
// checks disagreed) decide. A round that took an earlier run's validation of the same code reads
// its checks' outputs from there, through the same gates.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Checked = { passed: boolean; log: string };
type Snapshot = { clean: boolean; problems: string };
type Reviewed = { complete: boolean; clean: boolean; blocking: number; report: string } | null;
type Requirements = { items: { id: string; status: string; evidence: string }[] } | null;
type Tests = { problems: { severity: string; where: string; problem: string }[] } | null;
type QA = { ran: boolean; passed: boolean; report: string; problem: string } | null;
type Decided = { decision: 'accept' | 'fix' | 'blocked'; findings: string; summary: string } | null;
type Fixed = { status: string; summary: string; blocker: string } | null;
type Placed = { status: 'nothing' | 'placed' | 'failed' | 'blocked'; findings: string };

const parse = <T>(text: string): T => (text && text !== 'null' ? JSON.parse(text) : null) as T;
const saved = parse<Record<string, unknown> | null>(input('saved'));
const checkOutput = <T>(name: string): T => (saved ? ((saved[name] ?? null) as T) : parse<T>(input(name)));
const integrate = parse<Checked>(input('integrate'));
const snapshot = parse<Snapshot>(input('snapshot'));
const placed = parse<Placed>(input('place'));
const review = checkOutput<Reviewed>('code_review');
const requirements = checkOutput<Requirements>('requirements');
const tests = checkOutput<Tests>('tests');
const qa = checkOutput<QA>('qa');
const ui = input('ui') === 'true';
const judged = checkOutput<Decided>('judge');
const decided = judged ?? checkOutput<Decided>('consolidate');
const fixed = parse<Fixed>(input('fixed'));

// A line that starts with the ID, as in `R1.`, `- AE1 (R1, R2).` or `### AE2: title`.
const idLines = (text: string, prefix: string) =>
  [...text.matchAll(new RegExp(`^\\s*(?:#{1,6}\\s+|[-*+]\\s+|\\d+\\.\\s+)?(?:\\*\\*|__)?((?:${prefix})\\d+)\\b`, 'gm'))].map(m => m[1]);
/** The conditions the person approved the plan on: the AC-IDs of its `Conditions of approval` section. */
const conditionIds = (text: string) => idLines(text.split(/^## Conditions of approval\s*$/m)[1]?.split(/^## /m)[0] ?? '', 'AC');

// The approved and the current document.
const documents = [join(process.env.ARTIFACTS_DIR ?? '', 'plan', 'approved-doc.md'), join(process.env.ARTIFACTS_DIR ?? '', 'doc.md')]
  .filter(existsSync)
  .map(doc => readFileSync(doc, 'utf8'));
const conditions = new Set(documents.flatMap(conditionIds));
/** Every requirement (R-ID), acceptance example (AE-ID) and condition of approval (AC-ID) of the documents. */
const documentIds = () => [...new Set([...documents.flatMap(text => idLines(text, 'R|AE')), ...conditions])];

function gate(): { decision: 'fix' | 'blocked' | 'revalidate'; findings: string } | null {
  if (fixed?.status === 'blocked') return { decision: 'blocked', findings: `The fix could not go on: ${fixed.blocker}` };
  if (placed?.status === 'blocked') return { decision: 'blocked', findings: placed.findings };
  if (placed?.status === 'failed') return { decision: 'fix', findings: `The fixes could not move to the pull requests of the commits they fix: ${placed.findings}` };
  if (!integrate.passed) {
    const log = readFileSync(integrate.log, 'utf8').slice(-4000);
    return { decision: 'fix', findings: `The project's integration checks failed (${integrate.log}):\n\n${log}` };
  }
  if (!snapshot.clean) return { decision: 'fix', findings: snapshot.problems };
  if (ui && (!qa || qa.problem === 'not-configured')) {
    return { decision: 'blocked', findings: `The change touches UI, but blind QA has no app to start: ${qa?.report ? `see ${qa.report}` : 'qa_start_command and qa_apps are empty'}. Run /setup-repo, or set them in .archon/packs/malinindev.engineering-workflows.yaml.` };
  }
  if (ui && qa?.problem === 'tool-missing') return { decision: 'blocked', findings: `Blind QA cannot run on this machine: ${qa.report}` };
  if (ui && qa?.problem === 'no-scenarios') {
    return { decision: 'blocked', findings: 'The change touches UI, but the approved plan has no acceptance scenario a tester can check in the app, so blind QA has nothing to verify.' };
  }
  // Before any revalidation: a round that only revalidates would skip the unfinished fix.
  if (fixed && fixed.status !== 'complete') return { decision: 'fix', findings: `The previous fix did not complete (${fixed.status}): ${fixed.blocker || fixed.summary}. Its findings are the latest earlier findings file.` };
  if (review && !review.complete) return { decision: 'revalidate', findings: 'The code review did not complete; validation runs again.' };
  if (requirements) {
    const checked = new Set(requirements.items.map(item => item.id));
    if (checked.size === 0) return { decision: 'revalidate', findings: 'The requirements check returned no requirements; validation runs again.' };
    const unclear = requirements.items.filter(item => item.status === 'unclear').length;
    if (unclear * 2 > requirements.items.length) return { decision: 'revalidate', findings: `The requirements check could not judge ${unclear} of ${requirements.items.length} requirements; validation runs again.` };
    const skipped = documentIds().filter(id => !checked.has(id));
    if (skipped.length > 0) return { decision: 'revalidate', findings: `The requirements check skipped ${skipped.join(', ')}; validation runs again.` };
  }
  const problems: string[] = [];
  if (ui && qa && !qa.passed) problems.push(`Blind QA did not pass every acceptance scenario (${qa.problem || 'failed'}). Report: ${qa.report}`);
  if (review && !review.clean) problems.push(`The code review reported ${review.blocking} critical or major findings: ${review.report}`);
  // `unclear` is not a veto: the consolidation, or the judge, weighs it with the other checks. A
  // condition the person approved the plan on is: it must be shown met.
  for (const item of requirements?.items ?? []) {
    if (item.status === 'not-met') problems.push(`Requirement ${item.id} is not met: ${item.evidence}`);
    else if (item.status !== 'met' && conditions.has(item.id)) problems.push(`Condition of approval ${item.id} is not shown met: ${item.evidence}`);
  }
  for (const problem of tests?.problems ?? []) {
    if (problem.severity === 'major') problems.push(`Test quality: ${problem.where}: ${problem.problem}`);
  }
  return problems.length ? { decision: 'fix', findings: problems.map(p => `- ${p}`).join('\n') } : null;
}

const gated = gate();
const decision = gated?.decision ?? decided?.decision ?? 'fix';
const source = judged ? 'the independent judge' : 'the consolidated review';
const findings = gated
  ? `${gated.findings}${decided ? `\n\nAlso from ${source} (${decided.decision}): ${decided.summary}\n${decided.findings}` : ''}`
  : (decided?.findings ?? 'No verdict was recorded.');

const file = join(process.env.ARTIFACTS_DIR ?? '', 'check', `findings-${Date.now()}.md`);
writeFileSync(file, findings || 'None.');
emit({ decision, findings: file, summary: gated ? gated.findings.split('\n')[0].slice(0, 300) : (decided?.summary ?? '') });

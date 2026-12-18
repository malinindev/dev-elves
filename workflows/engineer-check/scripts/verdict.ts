// The round's verdict. Mandatory checks are gates in code and cannot be argued away: a fix that
// did not complete, failed project checks, an unclean checkout, an incomplete or unclean code
// review, an unmet or unchecked requirement, a major test-quality problem, and for a UI change,
// blind QA that did not pass every scenario. Only when every gate holds does the consolidation (or the judge, when the
// checks disagreed) decide.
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

const parse = <T>(text: string): T => (text && text !== 'null' ? JSON.parse(text) : null) as T;
const integrate = parse<Checked>(input('integrate'));
const snapshot = parse<Snapshot>(input('snapshot'));
const review = parse<Reviewed>(input('code_review'));
const requirements = parse<Requirements>(input('requirements'));
const tests = parse<Tests>(input('tests'));
const qa = parse<QA>(input('qa'));
const ui = input('ui') === 'true';
const judged = parse<Decided>(input('judge'));
const decided = judged ?? parse<Decided>(input('consolidate'));
const fixed = parse<Fixed>(input('fixed'));

/** Every requirement (R-ID), acceptance example (AE-ID) and condition of approval (AC-ID) of the approved and the current document. */
function documentIds(): string[] {
  const artifacts = process.env.ARTIFACTS_DIR ?? '';
  const docs = [join(artifacts, 'plan', 'approved-doc.md'), join(artifacts, 'doc.md')].filter(existsSync);
  // A line that starts with the ID, as in `R1.`, `- AE1 (R1, R2).` or `### AE2: title`.
  const ids = docs.flatMap(doc => [...readFileSync(doc, 'utf8').matchAll(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+)?(?:\*\*|__)?((?:R|AE|AC)\d+)\b/gm)].map(m => m[1]));
  return [...new Set(ids)];
}

function gate(): { decision: 'fix' | 'blocked' | 'revalidate'; findings: string } | null {
  if (fixed?.status === 'blocked') return { decision: 'blocked', findings: `The fix could not go on: ${fixed.blocker}` };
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
  // `unclear` is not a veto: the consolidation, or the judge, weighs it with the other checks.
  for (const item of requirements?.items ?? []) {
    if (item.status === 'not-met') problems.push(`Requirement ${item.id} is not met: ${item.evidence}`);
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

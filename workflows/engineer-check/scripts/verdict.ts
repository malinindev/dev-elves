// The verdict of a validation. Its gates are code and cannot be argued away: fixes that could not
// move to their pull requests, failed project checks, an unclean checkout, an unmet requirement, a
// condition of approval not shown met, and for a UI change, blind QA that did not pass every
// scenario. Each sends the change to a fix while the check_rounds setting allows one; past that,
// and for what no fix can settle (QA that cannot run here, a stack that cannot be told apart),
// it becomes an open remark and the change is delivered with it. A check that could not judge
// runs once more. A validation of the same code and documents is taken instead of repeated.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, runId } from 'archon:script';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { type Saved, type SavedOutputs, savedFile } from '../../.shared/saved-validation.ts';

type Checked = { passed: boolean; log: string };
type Snapshot = { sha: string; clean: boolean; problems: string };
type Requirements = { items: { id: string; status: string; evidence: string }[] } | null;
type QA = { ran: boolean; passed: boolean; report: string; problem: string } | null;
type Placed = { status: 'nothing' | 'placed' | 'failed' | 'blocked'; findings: string };

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const parse = <T>(text: string): T => (text && text !== 'null' ? JSON.parse(text) : null) as T;
const saved = parse<SavedOutputs | null>(input('saved'));
const requirements = (saved ? saved.requirements : parse(input('requirements'))) as Requirements;
const qa = (saved ? saved.qa : parse(input('qa'))) as QA;
const integrate = parse<Checked>(input('integrate'));
const snapshot = parse<Snapshot>(input('snapshot'));
const placed = parse<Placed>(input('place'));
const ui = input('ui') === 'true';
const fixesLeft = input('fixes_left') === 'true';
const retriesLeft = input('retries_left') === 'true';

// A line that starts with the ID, as in `R1.`, `- AE1 (R1, R2).` or `### AE2: title`.
const idLines = (text: string, prefix: string) =>
  [...text.matchAll(new RegExp(`^\\s*(?:#{1,6}\\s+|[-*+]\\s+|\\d+\\.\\s+)?(?:\\*\\*|__)?((?:${prefix})\\d+)\\b`, 'gm'))].map(m => m[1]);
/** The conditions of the plan: the AC-IDs of its `Conditions of approval` section. */
const conditionIds = (text: string) => idLines(text.split(/^## Conditions of approval\s*$/m)[1]?.split(/^## /m)[0] ?? '', 'AC');
const documents = [join(artifacts, 'plan', 'approved-doc.md'), join(artifacts, 'doc.md')].filter(existsSync).map(doc => readFileSync(doc, 'utf8'));
const conditions = new Set(documents.flatMap(conditionIds));
/** Every requirement (R-ID), acceptance example (AE-ID) and condition of approval (AC-ID) of the documents. */
const documentIds = () => [...new Set([...documents.flatMap(text => idLines(text, 'R|AE')), ...conditions])];

/** What the change must fix, what stays open whatever is fixed, and whether a check must run again. */
function judge(): { fix: string[]; open: string[]; again: string } {
  const fix: string[] = [];
  const open: string[] = [];
  if (placed?.status === 'blocked') open.push(`The fixes stay where they are, not moved to the pull requests of the commits they fix: ${placed.findings}`);
  if (placed?.status === 'failed') fix.push(`The fixes could not move to the pull requests of the commits they fix: ${placed.findings}`);
  if (!integrate.passed) fix.push(`The project's checks failed (${integrate.log}):\n\n${readFileSync(integrate.log, 'utf8').slice(-4000)}`);
  if (!snapshot.clean) fix.push(snapshot.problems);
  if (fix.length) return { fix, open, again: '' };
  if (ui && (!qa || qa.problem === 'not-configured')) open.push(`The change touches UI, but blind QA has no app to start, so it did not run: ${qa?.report ? `see ${qa.report}` : 'qa_start_command and qa_apps are empty'}. Run /setup-repo to set them.`);
  else if (ui && qa?.problem === 'tool-missing') open.push(`Blind QA cannot run on this machine, so it did not run: ${qa.report}`);
  else if (ui && qa?.problem === 'no-scenarios') open.push('The change touches UI, but the plan has no acceptance scenario a tester can check in the app, so blind QA did not run.');
  else if (ui && qa && !qa.passed) fix.push(`Blind QA did not pass every acceptance scenario (${qa.problem || 'failed'}). Report: ${qa.report}`);
  if (!requirements) return { fix, open, again: 'The requirements check did not report.' };
  const checked = new Set(requirements.items.map(item => item.id));
  if (checked.size === 0) return { fix, open, again: 'The requirements check returned no requirements.' };
  const unclear = requirements.items.filter(item => item.status === 'unclear');
  if (unclear.length * 2 > requirements.items.length) return { fix, open, again: `The requirements check could not judge ${unclear.length} of ${requirements.items.length} requirements.` };
  const skipped = documentIds().filter(id => !checked.has(id));
  if (skipped.length) return { fix, open, again: `The requirements check skipped ${skipped.join(', ')}.` };
  for (const item of requirements.items) {
    if (item.status === 'not-met') fix.push(`Requirement ${item.id} is not met: ${item.evidence}`);
    else if (item.status !== 'met' && conditions.has(item.id)) fix.push(`Condition of approval ${item.id} is not shown met: ${item.evidence}`);
    else if (item.status !== 'met') open.push(`Requirement ${item.id} could not be shown met: ${item.evidence}`);
  }
  return { fix, open, again: '' };
}

const { fix, open, again } = judge();
// A fresh validation of clean, checked code is kept for a later round that judges the same code.
if (!saved && !again && integrate.passed && snapshot.clean && requirements) {
  const fingerprint = input('fingerprint');
  const record: Saved = { fingerprint, run: runId(), round: 0, outputs: { requirements, qa } };
  writeFileSync(savedFile(artifacts), JSON.stringify(record, null, 2));
}
mkdirSync(join(artifacts, 'check'), { recursive: true });
const file = join(artifacts, 'check', `findings-${Date.now()}.md`);
let decision: 'accept' | 'fix' | 'revalidate';
if (again && retriesLeft) decision = 'revalidate';
else if (fix.length && fixesLeft) decision = 'fix';
else decision = 'accept';
if (decision === 'accept') {
  const unfixed = fix.map(f => `${f.split('\n')[0]} (no fix of the final check was left for it)`);
  addRemarks(WHOLE, [...open, ...unfixed, ...(again ? [`${again} It ran twice, so the requirements were not judged.`] : [])]);
}
writeFileSync(file, [...fix.map(f => `- ${f}`), again].filter(Boolean).join('\n') || 'None.');
const summary = decision === 'accept' ? `Validated${open.length + (fix.length ? 1 : 0) ? ', with open remarks' : ''}.` : (again || fix[0].split('\n')[0]).slice(0, 300);
emit({ decision, findings: file, summary });

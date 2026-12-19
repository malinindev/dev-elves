// The verdict of a validation. Its gates are code and cannot be argued away: fixes that could not
// move to their pull requests, failed project checks, an unmet requirement, a condition of approval
// not shown met, and for a UI change, blind QA that did not pass every scenario. Each sends the
// change to a fix while the check_rounds setting allows one; past that, and for what no fix can
// settle (QA that cannot run here, a stack that cannot be told apart), it becomes an open remark and
// the change is delivered with it. An unclean checkout or committed planning documents are never
// delivered: past the fixes, the run stops. A check that could not judge runs once more: the
// requirements check, or blind QA that could carry out no scenario (the environment failed, and
// the next round starts its apps and makes its data again); after that it is an open remark, never
// a fix of the code. A validation of the same code and documents is taken instead of repeated.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, runId } from 'archon:script';
import { readCheck } from '../../.shared/check-state.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { type Saved, type SavedOutputs, savedFile } from '../../.shared/saved-validation.ts';

type Checked = { passed: boolean; log: string };
type Snapshot = { sha: string; clean: boolean; problems: string };
type Requirements = { items: { id: string; status: string; evidence: string }[]; unrequested?: string[]; deviations?: string[] } | null;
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
// One retry per validation fingerprint: the same code, documents and QA settings judged again.
const fingerprint = input('fingerprint') || 'unknown';
const retriesLeft = input('retried') !== fingerprint;

// A line that starts with the ID, as in `R1.`, `- AE1 (R1, R2).` or `### AE2: title`.
const idLines = (text: string, prefix: string) =>
  [...text.matchAll(new RegExp(`^\\s*(?:#{1,6}\\s+|[-*+]\\s+|\\d+\\.\\s+)?(?:\\*\\*|__)?((?:${prefix})\\d+)\\b`, 'gm'))].map(m => m[1]);
/** The conditions of the plan: the AC-IDs of its `Conditions of approval` section. */
const conditionIds = (text: string) => idLines(text.split(/^## Conditions of approval\s*$/m)[1]?.split(/^## /m)[0] ?? '', 'AC');
const documents = [join(artifacts, 'plan', 'approved-doc.md'), join(artifacts, 'doc.md')].filter(existsSync).map(doc => readFileSync(doc, 'utf8'));
const conditions = new Set(documents.flatMap(conditionIds));
/** Every requirement (R-ID), acceptance example (AE-ID) and condition of approval (AC-ID) of the documents. */
const documentIds = () => [...new Set([...documents.flatMap(text => idLines(text, 'R|AE')), ...conditions])];

/** What the change must fix, what stays open whatever is fixed, whether a check must run again, and whether blind QA could not run in this environment. */
function judge(): { fix: string[]; open: string[]; again: string; environment: string } {
  const fix: string[] = [];
  const open: string[] = [];
  // What a gate refused in a lower pull request is fixed only once the fix is in that pull request:
  // left on top, the refused commits would be pushed again as they were.
  if (placed?.status === 'blocked' && readCheck().fix_origin === 'gate') fix.push(`The fixes of what a gate refused could not move to the pull requests of the commits they fix, so those pull requests still hold what it refused: ${placed.findings}`);
  else if (placed?.status === 'blocked') open.push(`The fixes stay where they are, not moved to the pull requests of the commits they fix: ${placed.findings}`);
  if (placed?.status === 'failed') fix.push(`The fixes could not move to the pull requests of the commits they fix: ${placed.findings}`);
  if (!integrate.passed) fix.push(`The project's checks failed (${integrate.log}):\n\n${readFileSync(integrate.log, 'utf8').slice(-4000)}`);
  if (!snapshot.clean) fix.push(snapshot.problems);
  // Requirements and blind QA judge only code that passed the checks in a clean checkout.
  if (!integrate.passed || !snapshot.clean) {
    open.push('The requirements check and blind QA did not run, since the project checks failed or the checkout was not clean.');
    return { fix, open, again: '', environment: '' };
  }
  const environment = ui && qa?.problem === 'environment' ? `Blind QA could not carry out any scenario in this environment, so it judged nothing (${qa.report}). Check qa_login, qa_fixtures and qa_seed_command with /setup-repo.` : '';
  if (environment && !retriesLeft) open.push(`${environment} It ran again with its apps and data made again, with the same result.`);
  if (ui && (!qa || qa.problem === 'not-configured')) open.push(`The change touches UI, but blind QA has no app to start, so it did not run: ${qa?.report ? `see ${qa.report}` : 'qa_start_command and qa_apps are empty'}. Run /setup-repo to set them.`);
  else if (ui && qa?.problem === 'tool-missing') open.push(`Blind QA cannot run on this machine, so it did not run: ${qa.report}`);
  else if (ui && qa?.problem === 'no-scenarios') open.push('The change touches UI, but the plan has no acceptance scenario a tester can check in the app, so blind QA did not run.');
  else if (ui && qa && !qa.passed && !environment) fix.push(`Blind QA did not pass every acceptance scenario (${qa.problem || 'failed'}). Report: ${qa.report}`);
  if (!requirements) return { fix, open, again: 'The requirements check did not report.', environment };
  for (const item of requirements.items) {
    if (item.status === 'not-met') fix.push(`Requirement ${item.id} is not met: ${item.evidence}`);
    else if (item.status !== 'met' && conditions.has(item.id)) fix.push(`Condition of approval ${item.id} is not shown met: ${item.evidence}`);
    else if (item.status !== 'met') open.push(`Requirement ${item.id} could not be shown met: ${item.evidence}`);
  }
  for (const text of requirements.unrequested ?? []) open.push(`The change does what no requirement asks: ${text}`);
  for (const text of requirements.deviations ?? []) open.push(`The change departs from the plan: ${text}`);
  // A check that skipped requirements or could not judge most of them is not a judgment of the
  // change; what it did find unmet is fixed first.
  const checked = new Set(requirements.items.map(item => item.id));
  const unclear = requirements.items.filter(item => item.status === 'unclear');
  const skipped = documentIds().filter(id => !checked.has(id));
  let again = '';
  if (checked.size === 0) again = 'The requirements check returned no requirements.';
  else if (unclear.length * 2 > requirements.items.length) again = `The requirements check could not judge ${unclear.length} of ${requirements.items.length} requirements.`;
  else if (skipped.length) again = `The requirements check skipped ${skipped.join(', ')}.`;
  return { fix, open, again, environment };
}

const { fix, open, again, environment } = judge();
// A fresh validation of clean, checked code is kept for a later round that judges the same code;
// one whose blind QA could not run on this machine is not, so a later round runs it. QA the
// environment kept from running after its retry is kept too: a redelivery of the same code does
// not run it a third time.
const qaRan = !ui || !qa || !['tool-missing', 'app-failed', 'incomplete', 'environment'].includes(qa.problem) || Boolean(environment && !retriesLeft);
if (!saved && !again && integrate.passed && snapshot.clean && requirements && qaRan) {
  const record: Saved = { fingerprint: input('fingerprint'), run: runId(), round: 0, outputs: { requirements, qa } };
  writeFileSync(savedFile(artifacts), JSON.stringify(record, null, 2));
}
mkdirSync(join(artifacts, 'check'), { recursive: true });
const file = join(artifacts, 'check', `findings-${Date.now()}.md`);
let decision: 'accept' | 'fix' | 'revalidate' | 'stop';
if (fix.length && fixesLeft) decision = 'fix';
else if ((again || environment) && retriesLeft) decision = 'revalidate';
else if (!snapshot.clean) decision = 'stop';
else decision = 'accept';
// A saved validation that needs to run again is dropped, or the next round would take it again.
if (decision === 'revalidate' && saved) rmSync(savedFile(artifacts), { force: true });
if (decision === 'accept') {
  const unfixed = fix.map(f => `${f.split('\n')[0]} (no fix of the final check was left for it)`);
  addRemarks(WHOLE, [...open, ...unfixed, ...(again ? [`${again} It ran again and still did not judge them all.`] : [])]);
}
writeFileSync(file, [...fix.map(f => `- ${f}`), again].filter(Boolean).join('\n') || 'None.');
const summaries = {
  accept: `Validated${open.length || fix.length || again ? ', with open remarks' : ''}.`,
  fix: fix[0]?.split('\n')[0] ?? '',
  revalidate: again || environment,
  stop: `Not delivered: ${snapshot.problems.split('\n')[0]} No fix of the final check is left for it.`,
};
emit({ decision, findings: file, summary: summaries[decision].slice(0, 300), fingerprint });

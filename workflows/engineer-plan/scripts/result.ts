// The plan stage's result, and the execution data later stages read from disk: the units the
// build loop walks, the frozen acceptance scenarios blind QA checks, and the delivery slices.
// Everything comes from the last extraction, which ran on the document as finally approved.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { lastOutput } from '../../.shared/outcomes.ts';

type Unit = { id: string; title: string; depends_on: string[] };
type Scenario = { id: string; title: string; steps: string };
type Slice = { name: string; units: string[] };
type Extracted = { units: Unit[]; scenarios: Scenario[]; slices: Slice[] };

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const planned = JSON.parse(input('planned')) as { status: string; reason: string };
const reviewText = input('review');
const review = (reviewText && reviewText !== 'null' ? JSON.parse(reviewText) : null) as { clean: boolean; line: string } | null;
const extracted = (lastOutput('extract') ?? lastOutput('extract-auto')) as Extracted | null;

/**
 * What the person approved the plan on: the text they gave with the approval, and the serious
 * findings still open in the review state they saw last. Each becomes a condition (AC-ID) the
 * units meet and the requirements check verifies.
 */
function conditions() {
  // One line, so the person's text cannot end the section with a heading of its own.
  const text = input('decision') === 'approve' ? input('text').trim().replace(/\s*\n\s*/g, ' ') : '';
  const seen = (lastOutput('state') ?? review) as { open: boolean; line: string } | null;
  const items = [text, seen?.open ? `Every serious finding the plan's review left open is settled in the code: ${seen.line}` : ''].filter(Boolean);
  if (items.length === 0) return;
  const lines = items.map((item, i) => `- AC${i + 1}. ${item}`).join('\n');
  appendFileSync(join(artifacts, 'doc.md'), `\n\n## Conditions of approval\n\nThe person approved this plan on these conditions. Every unit meets the ones that touch it.\n\n${lines}\n`);
}

/** The units with each after the ones it depends on, otherwise in the plan's order; a cycle keeps the plan's order, and the build stops on it. */
function dependencyOrder(units: Unit[]) {
  const ordered: Unit[] = [];
  const placed = new Set<string>();
  const known = new Set(units.map(u => u.id));
  while (ordered.length < units.length) {
    const next = units.find(u => !placed.has(u.id) && u.depends_on.every(d => placed.has(d) || !known.has(d))) ?? units.find(u => !placed.has(u.id));
    if (!next) break;
    ordered.push(next);
    placed.add(next.id);
  }
  return ordered;
}

function approved(plan: Extracted) {
  const setting = input('stack');
  const multi = plan.units.length > 1;
  let stack = multi && setting !== 'never';
  if (setting === 'auto') stack = input('size') === 'large' ? multi : plan.slices.length > 1;
  // The plan's slices are used only when they cover every unit exactly once and no unit depends
  // on a later slice, which the build and the stack could not honour; otherwise every unit
  // becomes its own layer, which is always a valid stack.
  const covered = plan.slices.flatMap(slice => slice.units);
  const sliceOf = (id: string) => plan.slices.findIndex(slice => slice.units.includes(id));
  const exact =
    covered.length === plan.units.length &&
    plan.units.every(u => covered.includes(u.id)) &&
    plan.slices.every(slice => slice.units.length > 0) &&
    plan.units.every(u => u.depends_on.every(d => sliceOf(d) <= sliceOf(u.id)));
  const slices = !stack ? [] : plan.slices.length > 1 && exact ? plan.slices : dependencyOrder(plan.units).map(u => ({ name: u.id.toLowerCase(), units: [u.id] }));

  conditions();
  const doc = readFileSync(join(artifacts, 'doc.md'), 'utf8');
  mkdirSync(join(artifacts, 'plan'), { recursive: true });
  mkdirSync(join(artifacts, 'qa'), { recursive: true });
  writeFileSync(join(artifacts, 'plan', 'units.json'), JSON.stringify(plan.units, null, 2));
  writeFileSync(join(artifacts, 'plan', 'slices.json'), JSON.stringify(slices, null, 2));
  writeFileSync(join(artifacts, 'plan', 'approved-doc.md'), doc);
  writeFileSync(join(artifacts, 'plan', 'scenario-ids.json'), JSON.stringify(plan.scenarios.map(s => s.id)));
  writeFileSync(join(artifacts, 'qa', 'scenarios.md'), plan.scenarios.map(s => `## ${s.id}: ${s.title}\n\n${s.steps}\n`).join('\n'));
  emit({ status: 'approved', reason: '', units: plan.units.length, stack, digest: createHash('sha256').update(doc).digest('hex') });
}

if (planned.status !== 'planned') {
  emit({ status: planned.status, reason: planned.reason, units: 0, stack: false, digest: '' });
} else if (input('decision') === 'auto' && review && !review.clean) {
  // Approvals are off, so nobody weighed the open findings: stop rather than build on them.
  emit({ status: 'blocked', reason: review.line, units: 0, stack: false, digest: '' });
} else if (input('decision') === 'stop') {
  emit({ status: 'stopped', reason: `Stopped by a person. ${input('text')}`.trim(), units: 0, stack: false, digest: '' });
} else if (input('decision') === 'reject') {
  // The approval loop ran out of rounds on a request for changes: nobody approved this plan.
  emit({ status: 'blocked', reason: `The plan was not approved; the last answer asked for changes: ${input('text')}`, units: 0, stack: false, digest: '' });
} else if (!extracted || extracted.units.length === 0) {
  refuse('the approved plan has no implementation units');
} else if (new Set(extracted.units.map(u => u.id)).size !== extracted.units.length) {
  emit({ status: 'blocked', reason: `The plan names a unit twice: ${extracted.units.map(u => u.id).join(', ')}`, units: 0, stack: false, digest: '' });
} else if (new Set(extracted.scenarios.map(s => s.id)).size !== extracted.scenarios.length) {
  emit({ status: 'blocked', reason: `The plan names an acceptance scenario twice: ${extracted.scenarios.map(s => s.id).join(', ')}`, units: 0, stack: false, digest: '' });
} else {
  approved(extracted);
}

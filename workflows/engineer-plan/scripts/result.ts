// The plan stage's result, and the execution data later stages read from disk: the units the
// build loop walks, the frozen acceptance scenarios blind QA checks, and the delivery slices.
// What the plan's review left open becomes an open remark of the whole change.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';

type Unit = { id: string; title: string; depends_on: string[] };
type Scenario = { id: string; title: string; steps: string; files?: { name: string; content: string }[] };
type Slice = { name: string; units: string[] };
type Extracted = { units: Unit[]; scenarios: Scenario[]; slices: Slice[] };

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const planned = JSON.parse(input('planned')) as { status: string; reason: string };
const parse = <T>(name: string): T | null => {
  const text = input(name);
  return (text && text !== 'null' ? JSON.parse(text) : null) as T | null;
};
const review = parse<{ clean: boolean; line: string; notes?: string[] }>('review');
const extracted = parse<Extracted>('extracted');

/** The units with each after the ones it depends on, otherwise in the plan's order; a cycle keeps the plan's order. */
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

  if (review) addRemarks(WHOLE, [...(review.clean ? [] : [review.line]), ...(review.notes ?? [])]);
  const doc = readFileSync(join(artifacts, 'doc.md'), 'utf8');
  mkdirSync(join(artifacts, 'plan'), { recursive: true });
  mkdirSync(join(artifacts, 'qa'), { recursive: true });
  writeFileSync(join(artifacts, 'plan', 'units.json'), JSON.stringify(plan.units, null, 2));
  writeFileSync(join(artifacts, 'plan', 'slices.json'), JSON.stringify(slices, null, 2));
  writeFileSync(join(artifacts, 'plan', 'approved-doc.md'), doc);
  writeFileSync(join(artifacts, 'plan', 'scenario-ids.json'), JSON.stringify(plan.scenarios.map(s => s.id)));
  writeFileSync(join(artifacts, 'qa', 'scenarios.md'), plan.scenarios.map(scenarioText).join('\n'));
  emit({ status: 'approved', reason: '', units: plan.units.length, stack, digest: createHash('sha256').update(doc).digest('hex') });
}

/** A scenario as the tester reads it, with the files it adds written out in `file` blocks, which QA makes into files. */
function scenarioText(s: Scenario): string {
  const files = (s.files ?? []).map(f => `\n\`\`\`file ${f.name}\n${f.content.replace(/\n$/, '')}\n\`\`\`\n`).join('');
  return `## ${s.id}: ${s.title}\n\n${s.steps}\n${files}`;
}

const fail = (reason: string) => emit({ status: 'blocked', reason, units: 0, stack: false, digest: '' });
if (planned.status !== 'planned') {
  fail(planned.reason);
} else if (!extracted || extracted.units.length === 0) {
  refuse('the plan has no implementation units');
} else if (new Set(extracted.units.map(u => u.id)).size !== extracted.units.length) {
  fail(`The plan names a unit twice: ${extracted.units.map(u => u.id).join(', ')}`);
} else if (new Set(extracted.scenarios.map(s => s.id)).size !== extracted.scenarios.length) {
  fail(`The plan names an acceptance scenario twice: ${extracted.scenarios.map(s => s.id).join(', ')}`);
} else {
  approved(extracted);
}

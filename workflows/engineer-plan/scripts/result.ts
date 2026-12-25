// The plan stage's result, and the execution data later stages read from disk: the pull requests
// with their branches and units (plan/slices.json), the IDs of the requirements, the MCP servers it
// cannot do without, the frozen acceptance scenarios blind QA checks, and the files the author makes
// for them.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { PLANNED_MCP } from '../../.shared/mcp.ts';
import { lastOutput } from '../../.shared/outcomes.ts';
import { SCENARIO_FILES } from '../../.shared/qa-app.ts';

type Unit = { id: string; title: string; depends_on: string[] };
type Scenario = { id: string; criterion: string; title: string; devices: string[]; units: string[]; steps: string; files?: { name: string; content: string }[]; to_make?: { name: string; how: string }[] };
type Slice = { name: string; title: string; branch: string; units: string[] };
type Extracted = { units: Unit[]; scenarios: Scenario[]; videos: string[]; slices: Slice[]; requirements: string[]; mcp: string[] };

/** Scenarios recorded for the pull request, at most. */
const VIDEOS = 3;
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const planned = JSON.parse(input('planned')) as { status: string; reason: string; sign_in: string };
const text = input('extracted');
const extracted = (text && text !== 'null' ? JSON.parse(text) : null) as Extracted | null;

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

/**
 * The pull requests, bottom first. The plan's slices are used only when they cover every unit
 * exactly once and no unit depends on a later slice, which a stack could not honour. Otherwise a
 * plan that wants a stack gets a pull request per unit, which is always a valid one, and any other
 * plan gets one pull request.
 */
export function pullRequests({ units, slices }: Pick<Extracted, 'units' | 'slices'>, setting: string): Slice[] {
  const ordered = dependencyOrder(units);
  const [only] = slices.length === 1 ? slices : [];
  const one: Slice = { name: only?.name || 'change', title: only?.title || slices.at(-1)?.title || units[0]?.title || '', branch: only?.branch ?? '', units: ordered.map(u => u.id) };
  if (units.length < 2 || setting === 'never') return [one];
  const covered = slices.flatMap(slice => slice.units);
  const sliceOf = (id: string) => slices.findIndex(slice => slice.units.includes(id));
  const exact =
    covered.length === units.length &&
    units.every(u => covered.includes(u.id)) &&
    slices.every(slice => slice.units.length > 0) &&
    new Set(slices.map(slice => slice.name)).size === slices.length &&
    units.every(u => u.depends_on.every(d => sliceOf(d) <= sliceOf(u.id)));
  if (slices.length > 1 && exact) return slices.map(slice => ({ ...slice, units: ordered.map(u => u.id).filter(id => slice.units.includes(id)) }));
  return slices.length > 1 || setting === 'always' ? ordered.map(u => ({ name: u.id.toLowerCase(), title: u.title, branch: '', units: [u.id] })) : [one];
}

function approved(plan: Extracted) {
  const prs = pullRequests(plan, input('stack'));
  const title = (id: string) => plan.units.find(u => u.id === id)?.title ?? '';
  const write = (file: string, content: string) => writeFileSync(join(artifacts, file), content);
  mkdirSync(join(artifacts, 'plan'), { recursive: true });
  mkdirSync(join(artifacts, 'qa'), { recursive: true });
  write('plan/slices.json', JSON.stringify(prs.map(pr => ({ ...pr, units: pr.units.map(id => ({ id, title: title(id) })) })), null, 2));
  write('plan/requirements.json', JSON.stringify([...new Set(plan.requirements)]));
  write(PLANNED_MCP, JSON.stringify([...new Set(plan.mcp)]));
  write('qa/scenarios.md', plan.scenarios.map(s => `## ${s.id}: ${s.title}\n\n${s.steps}\n`).join('\n'));
  const filmed = [...new Set(plan.videos)].filter(id => plan.scenarios.some(s => s.id === id)).slice(0, VIDEOS);
  // Per scenario: the criterion it proves, whether its video goes into the pull request and in which place, the units it exercises.
  write('qa/scenarios.json', JSON.stringify(plan.scenarios.map(({ id, criterion, title, devices, units }) => ({ id, criterion, main: filmed.includes(id), place: filmed.indexOf(id) + 1, title, devices, units })), null, 2));
  const files = plan.scenarios.flatMap(s => (s.files ?? []).map(f => ({ scenario: s.id, name: f.name, content: f.content })));
  if (files.length) write(SCENARIO_FILES, JSON.stringify(files, null, 2));
  const missing = new Map(plan.scenarios.flatMap(s => (s.to_make ?? []).map(f => [f.name, f.how] as const)));
  if (missing.size) write('qa/to-make.md', [...missing].map(([name, how]) => `- \`${name}\`: ${how}`).join('\n'));
  // Last: a run that goes on from this one takes it as the word that the plan is whole.
  write('plan/approved-doc.md', readFileSync(join(artifacts, 'doc.md'), 'utf8'));
  emit({ status: 'approved', reason: '', units: plan.units.length, prs: prs.length, scenarios: plan.scenarios.length });
}

const twice = (ids: string[]) => new Set(ids).size !== ids.length;
const fail = (reason: string, status = 'blocked') => emit({ status, reason, units: 0, prs: 0, scenarios: 0 });
if (import.meta.main) {
  // One that waited for a sign-in was written after it, or finished, in the review's step, if it
  // could be. Only a step that reported says that the plan is whole.
  const later = planned.status !== 'needs-spec' && planned.sign_in.trim() !== '' && Boolean(extracted?.units.length);
  if (later && !lastOutput('review.ask-review')) fail('The plan was not finished after the sign-in: the step that was to finish it failed.');
  else if (planned.status !== 'planned' && !later) fail(planned.reason, planned.status === 'needs-spec' ? 'needs-spec' : 'blocked');
  else if (!extracted?.units.length) refuse('the plan has no implementation units');
  else if (twice(extracted.units.map(u => u.id))) fail(`The plan names a unit twice: ${extracted.units.map(u => u.id).join(', ')}`);
  else if (twice(extracted.scenarios.map(s => s.id))) fail(`The plan names an acceptance scenario twice: ${extracted.scenarios.map(s => s.id).join(', ')}`);
  else approved(extracted);
}

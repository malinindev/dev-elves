// Records the commit the run started on and lays out the specification as the document the plan
// is written into. A specification from a run that did not end well is not used. An item keyed
// by a tracker issue (PDF-123) gives the task key that branch names and PR titles carry. Gives the
// agent steps their MCP servers.
//
// A run started with `--adopt <run>` goes on from that run's approved plan instead: Archon hands
// over its branch, and this script copies its plan, research and build folder. Units that were
// done stay done; a blocked unit starts again with fresh budgets, a full review and the person's
// note. With no blocked unit (the run stopped in the final checks), the last unit opens again with
// the note, and a check of the changes it makes; the validation that run finished last is kept, and
// the final checks take it when the code and documents it judged have not changed.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { emit, input, item, refuse } from 'archon:script';
import { addMoves, type Move, type State } from '../../.shared/build-state.ts';
import { writeStepMcp } from '../../.shared/mcp.ts';
import { fingerprint, QA_SETTINGS, type Saved, savedFile } from '../../.shared/saved-validation.ts';
import { hasMark, markSimplified } from '../../.shared/simplified.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const adopted = process.env.ADOPTED_RUN_DIR ?? '';
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

type RunRecord = {
  adopted_from_run_id?: string;
  checkout_baseline?: { commit?: string };
  metadata?: { inputs?: Record<string, string>; continuation?: { mode?: string } };
};

/** Archon's record of a run, or null. */
function record(id: string): RunRecord | null {
  const answer = spawnSync('archon', ['workflow', 'get', id, '--json'], { encoding: 'utf8' });
  return (answer.status === 0 ? JSON.parse(answer.stdout) : null) as RunRecord | null;
}

/**
 * Archon's record of the first run of the adopted chain (`archon workflow get`; the script API reads
 * no other run's record): a run that adopted another started on that run's work, with a note for a
 * task. Its start commit is the base, never taken from artifacts or git refs, which agents could
 * rewrite: hooks and review rules are read from it. A `--supersedes` run records its predecessor
 * the same way but started on a fresh checkout, so the chain ends there.
 */
function firstRun(): { base: string; task: string } {
  let id = basename(adopted);
  for (let hops = 0; hops < 20; hops += 1) {
    const run = record(id);
    if (run?.adopted_from_run_id && (run.metadata?.continuation?.mode ?? 'adopt') === 'adopt') {
      id = run.adopted_from_run_id;
      continue;
    }
    const commit = run?.checkout_baseline?.commit ?? '';
    return { base: /^[0-9a-f]{40}$/.test(commit) ? commit : '', task: run?.metadata?.inputs?.task ?? '' };
  }
  return { base: '', task: '' };
}

/** Why the adopted run cannot be continued, or '' when it can. */
function unadoptable(base: string): string {
  const run = basename(adopted);
  if (!existsSync(join(adopted, 'plan', 'units.json')) || !existsSync(join(adopted, 'plan', 'approved-doc.md'))) {
    return `Run ${run} has no approved plan to go on from: start a new run instead of adopting it.`;
  }
  if (existsSync(join(adopted, 'ship', 'prs.json'))) {
    return `Run ${run} already opened its pull requests: continue the work in them instead of adopting the run.`;
  }
  if (!base) return `Archon has no record of the commit run ${run} started on: start a new run instead of adopting it.`;
  return '';
}

type Outcome = { node_id: string; state: string; output?: Record<string, unknown> | null; loop_group_path?: { groupId: string; iteration: number }[] };

/**
 * Keeps the validation the adopted run finished last: its latest whole round of the final checks,
 * which has every check's output (the judge's when the checks disagreed), a finished review and,
 * when QA was due, a QA run, on a clean commit that passed the project's checks. A run is stopped
 * by hand, so the round after it may have only begun. Archon's node outcomes of that run say what
 * each step returned.
 */
function keepValidation() {
  const nodes = outcomes().filter(n => n.node_id.startsWith('check__rounds.'));
  const round = (n: Outcome) => n.loop_group_path?.find(p => p.groupId === 'check__rounds')?.iteration ?? 0;
  const rounds = [...new Set(nodes.map(round))].sort((a, b) => b - a);
  for (const last of rounds) {
    if (keepRound(nodes.filter(n => round(n) === last), last, last !== rounds[0])) return;
  }
}

/** What each step of the adopted run returned, from Archon's latest record of its node outcomes. */
function outcomes(): Outcome[] {
  const dir = join(adopted, '.archon', 'node-outcomes');
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => join(dir, f)) : [];
  const latest = files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  return latest ? (JSON.parse(readFileSync(latest, 'utf8')) as { nodes: Outcome[] }).nodes : [];
}

/**
 * Keeps one round of the adopted run's final checks when it is whole; says whether it did. QA
 * evidence is kept only from the last round begun: a later one's QA moves it aside, and Archon's
 * record may not show that QA yet.
 */
function keepRound(nodes: Outcome[], last: number, later: boolean): boolean {
  const at = (id: string) => nodes.find(n => n.node_id === `check__rounds.${id}`);
  const done = (id: string) => (at(id)?.state === 'completed' ? (at(id)?.output ?? null) : null);
  const previous = savedFile(adopted);
  const keep = (write: () => void) => {
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    write();
    return true;
  };
  const skipped = (id: string) => !at(id) || at(id)?.state === 'skipped';
  // Fixes that could not move leave a pull request without them, whatever the checks said.
  const placed = skipped('place') || ['nothing', 'placed'].includes(String(done('place')?.status));
  // A blocked decision waits for a person: taken again, it would block every later run.
  const decided = (outputs: Saved['outputs']) => {
    const consolidated = outputs.consolidate as { contradictions?: boolean; decision?: string } | null;
    const judged = outputs.judge as { decision?: string } | null;
    return (consolidated?.contradictions === true ? judged?.decision : consolidated?.decision) ?? '';
  };
  // A round that took an earlier validation itself passes that one on.
  if (done('reuse')?.hit === true) {
    const inherited = existsSync(previous) ? (JSON.parse(readFileSync(previous, 'utf8')) as Saved) : null;
    const usable = inherited !== null && placed && decided(inherited.outputs) !== 'blocked' && !(later && inherited.outputs.qa?.ran === true);
    return usable && keep(() => cpSync(previous, savedFile(artifacts)));
  }
  const snapshot = done('snapshot');
  const consolidate = done('consolidate');
  const whole =
    done('integrate')?.passed === true && snapshot?.clean === true && consolidate !== null &&
    done('code-review')?.complete === true && done('requirements') !== null && done('tests') !== null &&
    (done('qa__finish')?.ran === true ? !later : skipped('qa__finish')) &&
    placed &&
    (consolidate.contradictions === true ? done('judge') !== null : skipped('judge')) &&
    (skipped('fix') || done('fix')?.status === 'complete');
  const outputs: Saved['outputs'] = {
    code_review: done('code-review'),
    requirements: done('requirements'),
    tests: done('tests'),
    qa: done('qa__finish'),
    consolidate,
    judge: done('judge'),
  };
  const tree = whole && decided(outputs) !== 'blocked' ? spawnSync('git', ['rev-parse', '--verify', '--quiet', `${String(snapshot?.sha)}^{tree}`], { encoding: 'utf8' }).stdout.trim() : '';
  if (!tree) return false;
  // The round recorded what it judged. A round of a pack before 0.9.7 did not, and the documents
  // as they are now stand for what it judged only in the last round begun: a later one may change them.
  const recorded = done('reuse')?.fingerprint;
  if (!(typeof recorded === 'string' && recorded) && later) return false;
  const inputs = record(basename(adopted))?.metadata?.inputs ?? {};
  const saved: Saved = {
    fingerprint: typeof recorded === 'string' && recorded ? recorded : fingerprint(artifacts, tree, Object.fromEntries(QA_SETTINGS.map(name => [name, inputs[name] ?? '']))),
    run: basename(adopted),
    round: last,
    outputs,
  };
  return keep(() => writeFileSync(savedFile(artifacts), JSON.stringify(saved, null, 2)));
}

/** Takes over the adopted run's plan, research, build state, blind QA evidence and last validation. */
function adopt() {
  // The build folder with its state, its reports and each unit's history, which later decisions read.
  // Not the earlier run's app processes: their IDs may belong to others by now.
  const own = (path: string) => basename(path) !== 'app.pids';
  for (const name of ['doc.md', 'research.md', 'research.json', 'deviations.md', 'plan', 'qa', 'build']) {
    if (existsSync(join(adopted, name))) cpSync(join(adopted, name), join(artifacts, name), { recursive: true, filter: own });
  }
  // A run of a pack before 0.9.7 did not mark the code it simplified: its outcomes tell, and only
  // validated fixes follow simplify.
  if (!hasMark(artifacts) && existsSync(join(artifacts, 'build')) && outcomes().some(n => n.node_id === 'build__simplify' && n.state === 'completed')) markSimplified(artifacts);
  const note = input('task').trim();
  const file = join(artifacts, 'build', 'state.json');
  if (!existsSync(file)) return;
  const state = JSON.parse(readFileSync(file, 'utf8')) as State;
  const fresh = { status: 'pending', rounds: 0, checks: 0, consults: 0, mode: 'retry', findings: '', review: '', serious: [], review_failures: 0 };
  const finished = state.units.every(u => u.status === 'done');
  // Moves an implementer listed in an iteration the run stopped in before recording it.
  const iteration = (n: Outcome) => n.loop_group_path?.find(p => p.groupId === 'build__units')?.iteration ?? 0;
  const steps = outcomes().filter(n => n.state === 'completed' && n.node_id.startsWith('build__units.'));
  const recorded = new Set(steps.filter(n => n.node_id === 'build__units.record').map(iteration));
  addMoves(state, steps.filter(n => n.node_id === 'build__units.implement' && !recorded.has(iteration(n))).flatMap(n => (n.output?.moves ?? []) as Move[]));
  for (const unit of state.units.filter(u => u.status === 'blocked')) {
    const why = `The earlier run stopped here: ${state.blocked}. A person continued it${note ? ` with this note: ${note}` : ''}.`;
    const work = unit.start_sha ? ` The unit's earlier work since ${unit.start_sha} is in the checkout: go on from it.` : '';
    Object.assign(unit, fresh, { guidance: why + work, reviewed_sha: null });
  }
  // A state an earlier pack version wrote has no `last_done`: its last iteration's token,
  // `<unit>-<time>`, names the unit done last.
  const lastId = state.last_done ?? state.token.replace(/-\d+$/, '');
  const last = state.units.find(u => u.id === lastId) ?? state.units.at(-1);
  if (note && finished && last) {
    // The run stopped in the final checks. What the note asks for is done as more of the last
    // unit, and only those changes are checked.
    Object.assign(last, fresh, { guidance: `The run stopped in its final checks after every unit was done. A person continued it with this note: ${note}`, reviewed_sha: git('rev-parse', 'HEAD') });
  }
  state.blocked = '';
  writeFileSync(file, JSON.stringify(state, null, 2));
  if (finished) keepValidation();
}

const skipped = await writeStepMcp();
if (skipped.length) console.error(`MCP servers left out: ${skipped.join(', ')}`);

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
const key = item()?.item.key ?? '';
const taskKey = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '';
const first = adopted ? firstRun() : { base: git('rev-parse', 'HEAD'), task: input('task') };
const why = adopted ? unadoptable(first.base) : '';

if (why) {
  refuse(why);
} else if (adopted) {
  adopt();
  // The task the later steps work on is the first run's; this run's input is a note on going on.
  const task = `${first.task || 'The task planned in the document.'}\n\nContinued after the run stopped, with this note: ${input('task').trim()}`;
  emit({ base: first.base, task, has_spec: false, spec_approved: false, task_key: taskKey, adopted: true });
} else {
  if (usable) writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
  emit({ base: first.base, task: first.task, has_spec: usable, spec_approved: usable && spec?.approved === true, task_key: taskKey, adopted: false });
}

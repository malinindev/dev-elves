// Runs once the machine is checked (preflight.ts): records the commit the run started on and
// lays out the specification as the document the plan is written into. A specification from a run
// that did not end well is not used. An item keyed by a tracker issue (PDF-123) gives the task key
// that branch names and PR titles carry. Gives the agent steps their MCP servers.
//
// A run started with `--adopt <run>` goes on from that run's plan instead: Archon hands over its
// branch, and this script copies its plan, build and open remarks. Finished work is never redone:
// done units stay done, and a pull request whose review loop ended stays reviewed; validation and
// delivery run again. The person's note goes to the work still ahead: the pull request being built,
// the review loop under way, or validation's fixes.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { emit, input, item, refuse } from 'archon:script';
import { addMoves, exists, type Move, pullRequests, read, write } from '../../.shared/build-state.ts';
import { recordRefusal } from '../../.shared/refusals.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { recordRunBranch } from '../../.shared/run-branch.ts';
import { writeStepMcp } from '../../.shared/mcp.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const adopted = process.env.ADOPTED_RUN_DIR ?? '';
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

type RunRecord = {
  adopted_from_run_id?: string;
  checkout_baseline?: { commit?: string };
  metadata?: { inputs?: Record<string, string>; continuation?: { mode?: string } };
};

/** Archon's record of a run, or what Archon answered instead. */
function record(id: string): { run: RunRecord } | { error: string } {
  const answer = spawnSync('archon', ['workflow', 'get', id, '--json'], { encoding: 'utf8' });
  if (answer.status !== 0) return { error: (answer.stderr || answer.stdout || answer.error?.message || `exit ${answer.status}`).trim().split('\n')[0] ?? '' };
  try {
    return { run: JSON.parse(answer.stdout) as RunRecord };
  } catch {
    return { error: `not JSON: ${answer.stdout.trim().slice(0, 200)}` };
  }
}

/**
 * Archon's record of the first run of the adopted chain (`archon workflow get`; the script API reads
 * no other run's record): a run that adopted another started on that run's work, with a note for a
 * task. Its start commit is the base, never taken from artifacts or git refs, which agents could
 * rewrite: hooks and review rules are read from it. A `--supersedes` run records its predecessor
 * the same way but started on a fresh checkout, so the chain ends there. The chain is followed to
 * its end however long it is; `problem` says why no base was found.
 */
function firstRun(): { base: string; task: string; problem: string } {
  const seen: string[] = [];
  let id = basename(adopted);
  while (!seen.includes(id)) {
    seen.push(id);
    const got = record(id);
    if ('error' in got) return { base: '', task: '', problem: `Archon gave no record of run ${id}, ${seen.length === 1 ? 'the run to adopt' : `run ${seen.length} of the chain of adopted runs`} (${got.error})` };
    const { run } = got;
    if (run.adopted_from_run_id && (run.metadata?.continuation?.mode ?? 'adopt') === 'adopt') {
      id = run.adopted_from_run_id;
      continue;
    }
    const commit = run.checkout_baseline?.commit ?? '';
    const base = /^[0-9a-f]{40}$/.test(commit) ? commit : '';
    return { base, task: run.metadata?.inputs?.task ?? '', problem: base ? '' : `Archon's record of run ${id}, the first of the ${seen.length} adopted runs, has no commit it started on` };
  }
  return { base: '', task: '', problem: `The chain of adopted runs comes back to run ${id} after ${seen.length} runs` };
}

/** Why the adopted run cannot be continued, or '' when it can. */
function unadoptable(base: string, problem: string): string {
  const run = basename(adopted);
  if (!existsSync(join(adopted, 'plan', 'units.json')) || !existsSync(join(adopted, 'plan', 'approved-doc.md'))) {
    return `Run ${run} has no plan to go on from: start a new run instead of adopting it.`;
  }
  // A run of this pack keeps the state of its final check, which goes on after a publish too.
  if (existsSync(join(adopted, 'ship', 'prs.json')) && !existsSync(join(adopted, 'check', 'state.json'))) {
    return `Run ${run} already opened its pull requests: continue the work in them instead of adopting the run.`;
  }
  if (!base) return `${problem}: start a new run instead of adopting it.`;
  return '';
}

type Outcome = { node_id: string; state: string; output?: Record<string, unknown> | null; loop_group_path?: { groupId: string; iteration: number }[] };

type Round = { loop_group_path: Outcome['loop_group_path']; nodes: { node_id: string; state: string; structured_output?: Record<string, unknown> | null }[] };
let known: Outcome[] | null = null;
/**
 * What each step of the adopted run returned. The steps of its loops come from Archon's record of
 * each iteration (`archon workflow get --verbose`), which holds a step that completed just before
 * the run stopped; the rest, and a run Archon gives no such record of, from its latest snapshot of
 * node outcomes, which Archon writes before each step.
 */
function outcomes(): Outcome[] {
  if (known) return known;
  const dir = join(adopted, '.archon', 'node-outcomes');
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => join(dir, f)) : [];
  const latest = files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  const snapshot = latest ? (JSON.parse(readFileSync(latest, 'utf8')) as { nodes: Outcome[] }).nodes : [];
  const answer = spawnSync('archon', ['workflow', 'get', basename(adopted), '--verbose', '--json'], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  // A record that could not be read whole would silently lose the steps it holds.
  if (answer.error) refuse(`Archon's record of run ${basename(adopted)} could not be read: ${answer.error.message}. Adopt the run again.`);
  let rounds: Round[] = [];
  try {
    rounds = answer.status === 0 ? ((JSON.parse(answer.stdout) as { loop_rounds?: Round[] }).loop_rounds ?? []) : [];
  } catch {
    rounds = [];
  }
  const recorded = rounds.flatMap(r => r.nodes.map(n => ({ node_id: n.node_id, state: n.state, output: n.structured_output ?? null, loop_group_path: r.loop_group_path })));
  const key = (n: Outcome) => `${n.node_id}@${JSON.stringify(n.loop_group_path ?? [])}`;
  const seen = new Set(recorded.map(key));
  known = [...recorded, ...snapshot.filter(n => !seen.has(key(n)))];
  return known;
}
const iterationIn = (group: string) => (n: Outcome) => n.loop_group_path?.find(p => p.groupId === group)?.iteration ?? 0;

/** Moves that steps of a loop listed in iterations the run stopped in before its `recorder` step applied them. */
function unrecordedMoves(group: string, steps: string[], recorder: string): Move[] {
  const iteration = iterationIn(group);
  const done = outcomes().filter(n => n.state === 'completed' && n.node_id.startsWith(`${group}.`));
  const recorded = new Set(done.filter(n => n.node_id === `${group}.${recorder}`).map(iteration));
  return done.filter(n => steps.includes(n.node_id.slice(group.length + 1)) && !recorded.has(iteration(n))).flatMap(n => (n.output?.moves ?? []) as Move[]);
}

/**
 * Takes over the adopted run's plan, build and open remarks, and gives the note to the work ahead.
 * Validation and delivery run again from the start: they are one pass each, and the code may have
 * changed since.
 */
function adopt(note: string, base: string) {
  // Not the earlier run's app processes and ports: those may belong to others by now, or to its
  // apps still running on its code.
  const own = (path: string) => !['app.pids', 'apps.json'].includes(basename(path));
  for (const name of ['doc.md', 'deviations.md', 'remarks.json', 'remarks.md', 'plan', 'qa', 'build', 'ship', 'revmux']) {
    if (existsSync(join(adopted, name))) cpSync(join(adopted, name), join(artifacts, name), { recursive: true, filter: own });
  }
  // A refusal the earlier run saved but did not record (it stopped in between) is recorded now:
  // left as it is, it would stop this run's first delivery as a refusal of its own.
  if (existsSync(join(artifacts, 'ship', 'refusal.md'))) recordRefusal('A gate refused a push of the earlier run.', base);
  // Validation and delivery run again, so only the remarks from before the earlier run's
  // validation stay (a run of a pack before 0.12.1 did not count them: all stay).
  const before = join(adopted, 'check', 'remarks-before');
  const remarksFile = join(artifacts, 'remarks.json');
  if (existsSync(before) && existsSync(remarksFile)) {
    const kept = (JSON.parse(readFileSync(remarksFile, 'utf8')) as unknown[]).slice(0, Number(readFileSync(before, 'utf8')));
    writeFileSync(remarksFile, JSON.stringify(kept, null, 2));
  }
  // These name files by path: they point at the copies, which stay when the earlier run's files go.
  for (const name of ['build/state.json', 'ship/refused.json', 'remarks.json']) {
    const file = join(artifacts, name);
    if (existsSync(file)) writeFileSync(file, readFileSync(file, 'utf8').replaceAll(adopted, artifacts));
  }
  // remarks.md is written again from the JSON.
  rmSync(join(artifacts, 'remarks.md'), { force: true });
  addRemarks(WHOLE, []);
  // A plan extracted before 0.12.0 has its scenarios only as text: each becomes a browser scenario
  // whose video goes to the pull request, and the desktop alone is checked.
  const scenarios = join(artifacts, 'qa', 'scenarios.md');
  if (existsSync(scenarios) && !existsSync(join(artifacts, 'qa', 'scenarios.json'))) {
    const listed = [...readFileSync(scenarios, 'utf8').matchAll(/^## ([^:\n]+):\s*(.*)$/gm)].map(m => ({ id: m[1].trim(), criterion: '', main: true, title: m[2].trim() }));
    writeFileSync(join(artifacts, 'qa', 'scenarios.json'), JSON.stringify(listed, null, 2));
  }
  // A published run goes on from its own branch, the one Archon hands over, brought up to GitHub's
  // copy of its top pull request's branch: delivery may have pushed fixes there.
  const prsFile = join(artifacts, 'ship', 'prs.json');
  const top = existsSync(prsFile) ? (JSON.parse(readFileSync(prsFile, 'utf8')) as { head: string }[]).at(-1)?.head : undefined;
  // A placement that rewrote the stack and stopped before pushing it leaves the local branch ahead
  // of GitHub's on another history: its transaction record vouches for it, and it stays as it is.
  const placedFile = join(artifacts, 'build', 'placed.json');
  // Placement records the top it set as HEAD, and the top GitHub still shows as `top_before`.
  const placed = existsSync(placedFile) ? (JSON.parse(readFileSync(placedFile, 'utf8')) as { refs?: Record<string, string>; top_before?: string }) : {};
  const sha = (ref: string) => spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8' }).stdout.trim();
  if (top) {
    const fetched = spawnSync('git', ['fetch', '--quiet', 'origin', top]).status === 0;
    const rewritten = fetched && Boolean(placed.refs?.HEAD) && placed.refs?.HEAD === sha('HEAD') && placed.top_before === sha('FETCH_HEAD');
    const moved = fetched && (rewritten || spawnSync('git', ['merge', '--ff-only', '--quiet', 'FETCH_HEAD']).status === 0);
    if (!moved) refuse(`Run ${basename(adopted)} published its pull requests, but its branch cannot be brought up to the top one's branch ${top} at GitHub's copy. Bring it up to date (\`git merge --ff-only origin/${top}\`) and adopt the run again.`);
    // The local branch of the top pull request follows, when that only moves it forward.
    const local = sha(`refs/heads/${top}`);
    if (local && !rewritten && spawnSync('git', ['merge-base', '--is-ancestor', local, 'HEAD']).status === 0) spawnSync('git', ['update-ref', `refs/heads/${top}`, sha('HEAD'), local]);
  }
  if (!exists()) return;
  const stored = JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8')) as { blocked?: string };
  const state = read();
  addMoves(state, unrecordedMoves('build__units', ['implement', 'work', 'fix'], 'record'));
  // A unit an earlier pack stopped at goes on from its work, with why it stopped.
  for (const unit of state.units.filter(u => u.status === 'pending' && u.start_sha)) {
    unit.guidance = [stored.blocked ? `The earlier run stopped here: ${stored.blocked}` : '', unit.guidance].filter(Boolean).join(' ');
  }
  const prs = pullRequests(state);
  const at = prs.findIndex((_, index) => state.loops[index]?.phase !== 'done');
  if (at >= 0) {
    // The build is not finished: the note goes to its next step.
    const loop = state.loops[at];
    const unit = prs[at].units.find(u => u.status === 'pending');
    const said = `A person continued the run with this note: ${note}`;
    if (note && unit) unit.guidance = [unit.guidance, said].filter(Boolean).join(' ');
    if (note && loop) {
      loop.note = note;
      if (loop.phase === 'work') loop.guidance = [loop.guidance, said].filter(Boolean).join(' ');
    }
    write(state);
    return;
  }
  write(state);
  // The build is finished: the note goes to validation, whose fixes read it.
  if (note) writeFileSync(join(artifacts, 'note.md'), `A person continued the run after it stopped, with this note. Do what it asks too:\n\n${note}\n`);
}

const skipped = await writeStepMcp();
if (skipped.length) console.error(`Warning, not an error: these MCP servers are left out of the agent steps: ${skipped.join(', ')}`);

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
const key = item()?.item.key ?? '';
const taskKey = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '';
const first = adopted ? firstRun() : { base: git('rev-parse', 'HEAD'), task: input('task'), problem: '' };
const why = adopted ? unadoptable(first.base, first.problem) : '';
recordRunBranch();

if (why) {
  refuse(why);
} else if (adopted) {
  const note = input('task').trim();
  adopt(note, first.base);
  // The task the later steps work on is the first run's; this run's input is a note on going on.
  const task = `${first.task || 'The task planned in the document.'}${note ? `\n\nContinued after the run stopped, with this note: ${note}` : ''}`;
  emit({ base: first.base, task, has_spec: false, spec_approved: false, task_key: taskKey, adopted: true });
} else {
  if (usable) writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
  emit({ base: first.base, task: first.task, has_spec: usable, spec_approved: usable && spec?.approved === true, task_key: taskKey, adopted: false });
}

// Runs once the machine is checked (preflight.ts): records the commit the run started on and
// lays out the specification as the document the plan is written into. A specification from a run
// that did not end well is not used. An item keyed by a tracker issue (PDF-123) gives the task key
// that branch names and PR titles carry. Gives the agent steps their MCP servers.
//
// A run started with `--adopt <run>` goes on from that run's plan instead: Archon hands over its
// branch, and this script copies its plan, research, build, final check state and open remarks.
// Finished work is never redone: done units stay done, a pull request whose review loop ended
// stays reviewed, and a validation of the same code is taken. The person's note goes to the work
// still ahead: the next unit, the review loop under way, or a fix of the final check.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { emit, input, item, refuse } from 'archon:script';
import { addMoves, exists, type Move, pullRequests, read, write } from '../../.shared/build-state.ts';
import { checkStart, gateFindings, readCheck, recordRefusal, refusalOf, writeCheck } from '../../.shared/check-state.ts';
import { recordRunBranch } from '../../.shared/run-branch.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { writeStepMcp } from '../../.shared/mcp.ts';
import { startLoop } from '../../.shared/review-loop.ts';
import { type Saved, savedFile } from '../../.shared/saved-validation.ts';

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
    return `Run ${run} has no plan to go on from: start a new run instead of adopting it.`;
  }
  // A run of this pack keeps the state of its final check, which goes on after a publish too.
  if (existsSync(join(adopted, 'ship', 'prs.json')) && !existsSync(join(adopted, 'check', 'state.json'))) {
    return `Run ${run} already opened its pull requests: continue the work in them instead of adopting the run.`;
  }
  if (!base) return `Archon has no record of the commit run ${run} started on: start a new run instead of adopting it.`;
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
 * The final check of a run from a pack before 0.10.0, as this pack's state: its fixes after the
 * last code review that completed go through the review loop first, from the commit that review
 * judged (its round's snapshot), and the change is validated after. Its last whole validation of
 * the requirements and blind QA is kept for the same code.
 */
function adoptOldCheck() {
  const nodes = outcomes().filter(n => n.node_id.startsWith('check__rounds.'));
  if (!nodes.length) return;
  const round = iterationIn('check__rounds');
  const at = (id: string, r: number) => nodes.find(n => n.node_id === `check__rounds.${id}` && round(n) === r);
  const done = (id: string, r: number) => (at(id, r)?.state === 'completed' ? (at(id, r)?.output ?? null) : null);
  const rounds = [...new Set(nodes.map(round))].sort((a, b) => b - a);
  const state = checkStart();
  state.fixes = nodes.filter(n => n.node_id === 'check__rounds.fix' && n.state === 'completed').length;
  // The fix of the last round that the run stopped before placing.
  const lastFix = rounds.find(r => done('fix', r));
  if (lastFix && !done('place', lastFix)) state.fix_moves = (done('fix', lastFix)?.moves ?? []) as Move[];
  const reviewed = rounds.find(r => done('code-review', r)?.complete === true && typeof done('snapshot', r)?.sha === 'string');
  // A round's fix answers the round before, whose snapshot is the commit it started on. With no
  // completed review, every fix goes through the loop from the commit the first one started on.
  const firstFix = [...rounds].reverse().find(r => done('fix', r));
  const from = reviewed ?? (firstFix && typeof done('snapshot', firstFix - 1)?.sha === 'string' ? firstFix - 1 : undefined);
  const judged = from ? String(done('snapshot', from)?.sha) : '';
  // What the last completed review left open, when no fix after it is reviewed here, stays open.
  const review = reviewed ? done('code-review', reviewed) : null;
  if (review && review.clean !== true && git('rev-parse', `${judged}^{tree}`) === git('rev-parse', 'HEAD^{tree}')) {
    addRemarks(WHOLE, [`The code review of the earlier run left critical or major findings open: ${String(review.report ?? 'see its report')}`]);
  }
  const carried = join(adopted, 'build', 'carried.md');
  const text = existsSync(carried) ? readFileSync(carried, 'utf8').trim() : '';
  if (text && !text.startsWith('No findings carried')) {
    // One remark a finding: a section `### <ID> (<unit>): <title>` with its `- Where:` line, or a line.
    const sections = (/^### /m.test(text) ? text.split(/^### /m) : text.split('\n')).map(section => section.trim()).filter(Boolean);
    addRemarks(WHOLE, sections.map(section => {
      const where = /^- Where: (.+)$/m.exec(section)?.[1];
      return `The earlier run carried this documentation finding to the end: ${section.split('\n')[0]}${where ? ` (${where})` : ''}`;
    }));
  }
  if (judged && git('rev-parse', `${judged}^{tree}`) !== git('rev-parse', 'HEAD^{tree}')) {
    // The fixes since that review answered the findings of each round from it on.
    const names = rounds
      .filter(r => r >= (from ?? 0) && r < (lastFix ?? 0))
      .sort((a, b) => a - b)
      .map(r => String(done('round', r)?.findings ?? ''))
      .filter(Boolean)
      .map(file => basename(file));
    state.findings = names.map(name => join(artifacts, 'check', name)).join(', ');
    state.loop = startLoop(
      `check-fixes-${state.fixes}`,
      'whole change',
      judged,
      `These commits fix what the validation of the whole change found${names.length ? `, listed in ${names.map(name => `context/${name}`).join(' and ')}` : ''}. They settle those findings within the requirements and the plan in context/doc.md, and break nothing else. Judge them also by the repository rules its AGENTS.md files and rule documents set for the files they touch, and by their tests.`,
      false,
    );
    state.phase = 'review';
  }
  writeCheck(state);
  keepValidation(rounds, done);
}

/**
 * The latest validation of the requirements and blind QA on clean, checked code, kept for the same
 * code and documents. Only a round that recorded what it judged (its `reuse` fingerprint, from pack
 * 0.9.7 on) is kept: a fixer of a later round may have amended the documents since, so a
 * fingerprint taken now could pass the round for requirements it never checked. A round whose QA
 * recordings a later round moved aside is not kept either.
 */
function keepValidation(rounds: number[], done: (id: string, r: number) => Record<string, unknown> | null) {
  const ui = outcomes().some(n => n.node_id === 'check__context' && n.output?.ui === true);
  const qaRounds = outcomes().filter(n => n.state !== 'skipped' && n.node_id.startsWith('check__rounds.qa__')).map(iterationIn('check__rounds'));
  for (const r of rounds) {
    const recorded = done('reuse', r)?.fingerprint;
    const qa = done('qa__finish', r) as { ran?: boolean; problem?: string; report?: string } | null;
    if (done('integrate', r)?.passed !== true || done('snapshot', r)?.clean !== true || !done('requirements', r)) continue;
    if (typeof recorded !== 'string' || !recorded) continue;
    if (qa?.ran === true && qaRounds.some(q => q > r)) continue;
    // Blind QA that started in this round and did not finish is no validation of it.
    if (!qa && qaRounds.includes(r)) continue;
    // Nor is QA that could not run, or a UI change's round with no QA at all.
    if (qa && !qaJudged(qa)) continue;
    if (!qa && ui) continue;
    const saved: Saved = { fingerprint: recorded, run: basename(adopted), round: r, outputs: { requirements: done('requirements', r), qa } };
    writeFileSync(savedFile(artifacts), JSON.stringify(saved, null, 2));
    return;
  }
}

/**
 * Whether blind QA judged the change: not when this machine could not run it, nor when it carried
 * out no check (each blocked or not checked), which before pack 0.11 counted as failed QA. Its own
 * report is all that tells; failed QA without one is not taken either.
 */
function qaJudged(qa: { problem?: string; report?: string }): boolean {
  if (['tool-missing', 'app-failed', 'incomplete', 'environment'].includes(qa.problem ?? '')) return false;
  if (qa.problem !== 'failed') return true;
  if (!qa.report || !existsSync(qa.report)) return false;
  const statuses = [...readFileSync(qa.report, 'utf8').matchAll(/^- \*\*[^*]+: ([A-Z ]+)\*\*/gm)].map(match => match[1]);
  return statuses.some(status => status === 'PASS' || status === 'FAIL');
}

/** Takes over the adopted run's plan, research, build and final check, and gives the note to the work ahead. */
function adopt(note: string) {
  // Not the earlier run's app processes: their IDs may belong to others by now.
  const own = (path: string) => basename(path) !== 'app.pids';
  for (const name of ['doc.md', 'research.md', 'research.json', 'deviations.md', 'remarks.json', 'remarks.md', 'plan', 'qa', 'build', 'check', 'checks', 'ship', 'revmux']) {
    if (existsSync(join(adopted, name))) cpSync(join(adopted, name), join(artifacts, name), { recursive: true, filter: own });
  }
  // The state names files by path: they point at the copies, which stay when the earlier run's files go.
  for (const name of ['build/state.json', 'check/state.json', 'check/saved.json', 'ship/refused.json']) {
    const file = join(artifacts, name);
    if (existsSync(file)) writeFileSync(file, readFileSync(file, 'utf8').replaceAll(adopted, artifacts));
  }
  // A validation an earlier run saved is taken only if its QA judged the change.
  const saved = savedFile(artifacts);
  const savedQa = existsSync(saved) ? (JSON.parse(readFileSync(saved, 'utf8')) as Saved).outputs.qa : null;
  if (savedQa && !qaJudged(savedQa)) rmSync(saved);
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
  // A refusal a delivery step saved before the run stopped is recorded now, against the code it refused.
  if (existsSync(join(artifacts, 'ship', 'refusal.md'))) recordRefusal('A gate of the repository refused the push.');
  if (!exists()) return;
  const stored = JSON.parse(readFileSync(join(artifacts, 'build', 'state.json'), 'utf8')) as { blocked?: string; loops?: unknown };
  const fromOldPack = !stored.loops;
  const state = read();
  addMoves(state, unrecordedMoves('build__units', ['implement', 'fix'], 'record'));
  // A unit an earlier pack stopped at goes on from its work, with why it stopped.
  for (const unit of state.units.filter(u => u.status === 'pending' && u.start_sha)) {
    unit.mode = 'retry';
    unit.guidance = [stored.blocked ? `The earlier run stopped here: ${stored.blocked}` : '', unit.guidance].filter(Boolean).join(' ');
  }
  const prs = pullRequests(state);
  const at = prs.findIndex((_, index) => state.loops[index]?.phase !== 'done');
  if (at >= 0) {
    // The build is not finished: the note goes to its next step.
    const loop = state.loops[at];
    const unit = prs[at].units.find(u => u.status === 'pending');
    if (note && unit) unit.guidance = [unit.guidance, `A person continued the run with this note: ${note}`].filter(Boolean).join(' ');
    else if (note && loop) loop.note = note;
    write(state);
    return;
  }
  write(state);
  if (fromOldPack) adoptOldCheck();
  const check = readCheck();
  // The person who continued the run may have fixed what kept blind QA from running: it gets its retry again.
  check.retried = '';
  const lost = unrecordedMoves('check__rounds', ['fix-findings', 'fix-round'], 'apply');
  if (lost.length) check.fix_moves = [...(check.fix_moves ?? []), ...lost];
  // A final check that failed to deliver, or that a gate kept from publishing, goes on from its last
  // validation, with its gate fixes anew.
  if (check.phase === 'done' && (check.outcome === 'failed' || check.outcome === 'not-published')) Object.assign(check, { phase: 'validate', outcome: '', reason: '', gate_fixes: 0 });
  // Code a gate refused is fixed before it is validated and pushed again, also when the run
  // stopped before it recorded the refusal.
  const refused = check.phase === 'validate' ? refusalOf(git('rev-parse', 'HEAD^{tree}')) : '';
  if (refused) Object.assign(check, { phase: 'fix', findings: gateFindings(refused), fix_base: '', fix_origin: 'gate', gate_fixes: 1 });
  if (note) noteToCheck(check, note);
  writeCheck(check);
}

/** The note of a person who continued a run whose build was finished: the review loop under way reads it, or the next fix does it. */
function noteToCheck(check: ReturnType<typeof readCheck>, note: string) {
  if (check.phase === 'review' && check.loop) {
    check.loop.note = note;
  } else if (check.phase === 'fix' && check.findings && existsSync(check.findings)) {
    // A fix under way keeps its findings and where its commits started; the note is one more.
    writeFileSync(check.findings, `${readFileSync(check.findings, 'utf8').trimEnd()}\n\nA person continued the run after it stopped, with this note. Do what it asks too:\n\n${note}\n`);
  } else {
    const file = join(artifacts, 'check', `findings-note-${Date.now()}.md`);
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    writeFileSync(file, `A person continued the run after it stopped, with this note. Do what it asks:\n\n${note}\n`);
    Object.assign(check, { phase: 'fix', findings: file, fix_base: '' });
  }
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
recordRunBranch();

if (why) {
  refuse(why);
} else if (adopted) {
  const note = input('task').trim();
  adopt(note);
  // The task the later steps work on is the first run's; this run's input is a note on going on.
  const task = `${first.task || 'The task planned in the document.'}${note ? `\n\nContinued after the run stopped, with this note: ${note}` : ''}`;
  emit({ base: first.base, task, has_spec: false, spec_approved: false, task_key: taskKey, adopted: true });
} else {
  if (usable) writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
  emit({ base: first.base, task: first.task, has_spec: usable, spec_approved: usable && spec?.approved === true, task_key: taskKey, adopted: false });
}

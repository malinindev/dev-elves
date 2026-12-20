// Picks what this iteration does. Pull requests go bottom first, each in phases: ce-work builds its
// units in one session, then ce-simplify-code over its diff, then its review loop (a review round,
// a fix), before the next pull request starts.
import { execFileSync } from 'node:child_process';
import { emit } from 'archon:script';
import { head, MAX_CONSULTS, pullRequests, read, write } from '../../.shared/build-state.ts';
import { roundGoal, startLoop } from '../../.shared/review-loop.ts';

/** Where a pull request's diff starts: before its earliest started unit (a continued run's), else HEAD. */
const loopStart = (starts: string[]) => {
  const behind = (sha: string) => Number(execFileSync('git', ['rev-list', '--count', `${sha}..HEAD`], { encoding: 'utf8' }));
  return starts.sort((a, b) => behind(b) - behind(a))[0] ?? head();
};

const none = {
  finished: true, phase: 'finished', units: '', mode: 'implement', attempt: 0, start: '', guidance: '',
  can_consult: false, task: '', profile: 'comprehensive', scope: '', goal: '', report: '', previous: '',
  code: '', checks: '', note: '',
};

const state = read();
const prs = pullRequests(state);
const at = prs.findIndex((_, index) => state.loops[index]?.phase !== 'done');
if (!state.token || state.applied.includes(state.token)) state.token = `iteration-${Date.now()}`;

if (at < 0) {
  write(state);
  emit(none);
} else {
  const pr = prs[at];
  const pending = pr.units.filter(u => u.status === 'pending');
  const later = prs.slice(at + 1).flatMap(p => p.units.map(u => `${u.id} (${u.title})`));
  // The loop starts with the pull request's build: its diff runs from there.
  const loop = state.loops[at] ?? startLoop(
    `pr-${at + 1}`,
    pr.scope,
    loopStart(pr.units.flatMap(u => (u.start_sha ? [u.start_sha] : []))),
    [
      `Pull request ${at + 1} of ${prs.length} of the plan in context/doc.md: units ${pr.units.map(u => `${u.id} (${u.title})`).join(', ')}, built to their requirements and the plan's verification contract, and, in a plan from a run before pack 0.10.0, the conditions of approval (AC-IDs) that touch them.`,
      'Judge it also by the repository rules its AGENTS.md files and rule documents set for the files it touches, and by its tests: each requirement has a test that would fail without it, and no test was weakened.',
      later.length ? `Out of scope, written down for every round: the units of the pull requests above this one, ${later.join(', ')}. Their absence here is no finding.` : '',
    ].filter(Boolean).join(' '),
    pending.length ? 'work' : 'review',
  );
  // A loop an earlier pack started with units still pending builds them first.
  if (pending.length && loop.phase !== 'work' && loop.round === 0) loop.phase = 'work';
  state.loops[at] = loop;
  if (loop.phase === 'work') {
    for (const unit of pending) unit.start_sha ??= head();
    write(state);
    const consults = loop.consults ?? 0;
    const retry = pending.some(u => u.start_sha && u.start_sha !== head()) || consults > 0;
    emit({
      ...none,
      finished: false,
      phase: 'work',
      units: pending.map(u => `${u.id} (${u.title})`).join(', '),
      mode: retry ? 'retry' : 'implement',
      attempt: consults + 1,
      start: loop.start,
      guidance: [loop.guidance ?? '', ...pending.map(u => u.guidance).filter(Boolean)].filter(Boolean).join(' '),
      can_consult: consults < MAX_CONSULTS,
    });
  } else {
    if (loop.phase === 'fix') loop.before = head();
    write(state);
    emit({
      ...none,
      finished: false,
      phase: loop.phase,
      start: loop.start,
      task: loop.key,
      profile: loop.profile,
      scope: `Review the changes of pull request ${at + 1} of ${prs.length} (${pr.scope}), with the fixes made in this loop. Diff command: git diff ${loop.start} HEAD`,
      goal: roundGoal(loop),
      report: loop.report,
      previous: loop.previous,
      code: loop.code === null ? '' : String(loop.code),
      checks: loop.checks,
      note: loop.note,
    });
  }
}

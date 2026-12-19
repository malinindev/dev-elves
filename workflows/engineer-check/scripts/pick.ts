// Picks what this iteration of the final check does, from its state: validate (and deliver), fix
// what validation or CI found, or a phase of the review loop over that fix's commits.
import { execFileSync } from 'node:child_process';
import { emit, input } from 'archon:script';
import { fixedMoves, readCheck, writeCheck } from '../../.shared/check-state.ts';
import { roundGoal } from '../../.shared/review-loop.ts';

const state = readCheck();
if (!state.token || state.applied.includes(state.token)) state.token = `iteration-${Date.now()}`;
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const loop = state.loop?.phase === 'done' ? null : state.loop;
const phase = state.phase === 'review' && loop ? (loop.phase === 'fix' ? 'review-fix' : 'review') : state.phase;
// Where the fix's commits start; kept when a stopped run repeats the fix, so its review sees them all.
if (state.phase === 'fix' && !state.fix_base) state.fix_base = head;
if (loop?.phase === 'fix') loop.before = head;
writeCheck(state);

const limit = Number(input('check_rounds')) || 3;
emit({
  finished: phase === 'done',
  phase,
  findings: state.findings,
  fix_moves: JSON.stringify(fixedMoves(state)),
  // Whether validation may still send the change back for a fix, or run again after a check that
  // could not judge; past that, what is open goes to the pull requests' open remarks.
  fixes_left: state.fixes < limit,
  retries_left: state.retries < 1,
  qa_retry_left: state.qa_retries < 1,
  integration: input('integration_command').trim(),
  task: loop?.key ?? '',
  profile: loop?.profile ?? 'comprehensive',
  start: loop?.start ?? '',
  scope: loop ? `Review the fixes made after the validation of the whole change, with the fixes made in this loop. Diff command: git diff ${loop.start} HEAD` : '',
  goal: loop ? roundGoal(loop) : '',
  report: loop?.report ?? '',
  previous: loop?.previous ?? '',
  code: !loop || loop.code === null ? '' : String(loop.code),
  checks: loop?.checks ?? '',
  note: loop?.note ?? '',
});

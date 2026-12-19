// State of the final check: a phase per iteration. `validate` checks the whole change against its
// requirements and with blind QA, and delivers it once accepted; `fix` fixes what validation or
// CI found; `review` runs revmux's "fix until clean" loop over the commits of that fix, after which
// the change is validated again. A file in the run's artifacts, written atomically; like the
// build's, each iteration gets a token at `pick` and `record` applies it once.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Move } from './build-state.ts';
import type { Loop } from './review-loop.ts';

export type CheckState = {
  phase: 'validate' | 'fix' | 'review' | 'done';
  token: string;
  applied: string[];
  /** Fixes of validation findings so far, of the `check_rounds` the setting allows. */
  fixes: number;
  /**
   * The fingerprint of the last validation that judged nothing (a check that could not complete,
   * blind QA that could carry out no scenario) and so ran again: one retry per fingerprint, so a
   * change of the code, the documents or the QA settings gets its own.
   */
  retried: string;
  /** Deliveries whose code moved. */
  deliveries: number;
  /** Whether a delivery GitHub did not confirm was already made once more. */
  redelivered: boolean;
  /** Fixes of what a gate of the repository refused at the push, apart from `fixes`: without them nothing is published. */
  gate_fixes: number;
  /** Whether the fix under way answers a gate's refusal (see `refusals`). */
  fix_origin: 'validation' | 'gate';
  fix_failures: number;
  /** The findings file the next fix works from, and where its commits start. */
  findings: string;
  fix_base: string;
  /** Moves the fixes listed since the last placement, or null when no fix ran since. */
  fix_moves: Move[] | null;
  /** The review loop over the commits of the last fix. */
  loop: Loop | null;
  pr_urls: string[];
  /** How the check ended; set with `phase: done`. `not-published`: a gate of the repository refused the push. */
  outcome: '' | 'published' | 'not-published' | 'failed';
  reason: string;
};

/** What `pick` hands `place`: the moves the fixes listed since the last placement, or null when no fix ran since. */
export type FixedMoves = { moves: Move[] } | null;
export const fixedMoves = (state: CheckState): FixedMoves => (state.fix_moves === null ? null : { moves: state.fix_moves });

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'check', 'state.json');

export const checkStart = (): CheckState => ({
  phase: 'validate', token: '', applied: [], fixes: 0, retried: '', deliveries: 0, redelivered: false, gate_fixes: 0, fix_origin: 'validation', fix_failures: 0, findings: '', fix_base: '',
  fix_moves: null, loop: null, pr_urls: [], outcome: '', reason: '',
});

export function readCheck(): CheckState {
  return existsSync(file()) ? { ...checkStart(), ...(JSON.parse(readFileSync(file(), 'utf8')) as Partial<CheckState>) } : checkStart();
}

type Refusal = { tree: string; refusal: string };
const refusalsFile = () => join(process.env.ARTIFACTS_DIR ?? '', 'ship', 'refused.json');

/**
 * Every push a gate of the repository refused, oldest first: the code tree it refused and the
 * gate's output. Delivery writes it when the gate refuses, before anything else can stop the run,
 * and code a gate refused is never pushed again: a gate may let a second push of the same commits
 * through.
 */
export const refusals = (): Refusal[] => (existsSync(refusalsFile()) ? (JSON.parse(readFileSync(refusalsFile(), 'utf8')) as Refusal[]) : []);
export function addRefusal(refusal: Refusal) {
  mkdirSync(dirname(refusalsFile()), { recursive: true });
  writeFileSync(`${refusalsFile()}.tmp`, JSON.stringify([...refusals(), refusal], null, 2));
  renameSync(`${refusalsFile()}.tmp`, refusalsFile());
}
/**
 * Records the refusal a delivery step saved in `ship/refusal.md` against the code checked out now,
 * keeping the gate's output under a name of its own; without that file, the note stands for it.
 * The file goes only once the refusal is on record, so a run stopped in between records it again.
 */
export function recordRefusal(note: string): string {
  const ship = join(process.env.ARTIFACTS_DIR ?? '', 'ship');
  const saved = join(ship, 'refusal.md');
  const kept = join(ship, `refusal-${Date.now()}.md`);
  if (existsSync(saved)) copyFileSync(saved, kept);
  const output = existsSync(kept) ? kept : note;
  addRefusal({ tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim(), refusal: output });
  rmSync(saved, { force: true });
  return output;
}
/** The gate's output for the code tree it refused, or an empty string when it refused none. */
export const refusalOf = (tree: string) => refusals().filter(r => r.tree === tree).at(-1)?.refusal ?? '';

/** The findings a fix gets for a push a gate of the repository refused: the gate's output. */
export function gateFindings(refusal: string): string {
  const dir = join(process.env.ARTIFACTS_DIR ?? '', 'check');
  const file = join(dir, `findings-${Date.now()}.md`);
  mkdirSync(dir, { recursive: true });
  const output = existsSync(refusal) ? `It is in ${refusal}: read all of it.` : `It said:\n\n${refusal}`;
  writeFileSync(file, `A gate of the repository (a git hook, or a hook of Claude Code or Codex on the push) refused the push of the pull requests, so the change is not published as it is. Fix every finding it names, in the commits that wrote those lines, as the rules of this step say: each fix moves to the pull request of the commit it fixes. Fix each class of finding across the whole change, not only the lines named. A finding you judge wrong is kept only as the rules of this step say for a dispute. Never turn the gate off or get around it. ${output}\n`);
  return file;
}

export function writeCheck(state: CheckState) {
  mkdirSync(join(process.env.ARTIFACTS_DIR ?? '', 'check'), { recursive: true });
  writeFileSync(`${file()}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${file()}.tmp`, file());
}

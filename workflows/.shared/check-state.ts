// State of the final check: a phase per iteration. `validate` checks the whole change against its
// requirements and with blind QA, and delivers it once accepted; `fix` fixes what validation or
// CI found; `review` runs revmux's "fix until clean" loop over the commits of that fix, after which
// the change is validated again. A file in the run's artifacts, written atomically; like the
// build's, each iteration gets a token at `pick` and `record` applies it once.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Move } from './build-state.ts';
import type { Loop } from './review-loop.ts';

export type CheckState = {
  phase: 'validate' | 'fix' | 'review' | 'done';
  token: string;
  applied: string[];
  /** Fixes of validation findings so far, of the `check_rounds` the setting allows. */
  fixes: number;
  /** Validations of the same code that judged nothing (a check that could not complete, blind QA that could carry out no scenario); a change of the code starts it anew. */
  retries: number;
  /** Deliveries whose code moved. */
  deliveries: number;
  /** Whether a delivery GitHub did not confirm was already made once more. */
  redelivered: boolean;
  /** Fixes of what a gate of the repository refused at the push, apart from `fixes`: without them nothing is published. */
  gate_fixes: number;
  /** Whether the fix under way answers a gate's refusal; every code tree a gate refused, never pushed again; the last refusal's output. */
  fix_origin: 'validation' | 'gate';
  refused_trees: string[];
  refusal: string;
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
  phase: 'validate', token: '', applied: [], fixes: 0, retries: 0, deliveries: 0, redelivered: false, gate_fixes: 0, fix_origin: 'validation', refused_trees: [], refusal: '', fix_failures: 0, findings: '', fix_base: '',
  fix_moves: null, loop: null, pr_urls: [], outcome: '', reason: '',
});

export function readCheck(): CheckState {
  return existsSync(file()) ? { ...checkStart(), ...(JSON.parse(readFileSync(file(), 'utf8')) as Partial<CheckState>) } : checkStart();
}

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

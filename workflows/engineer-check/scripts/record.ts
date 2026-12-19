// Applies one iteration of the final check and decides the next phase. Nothing here waits for a
// person: what the check cannot settle within its limits becomes an open remark of the pull
// requests, and the change is delivered with it. A push a gate of the repository refuses is fixed
// like a validation finding and published again; only when the gate still refuses after
// MAX_GATE_FIXES fixes is the change not published. Any other delivery that cannot publish fails.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { discardTo, type Move } from '../../.shared/build-state.ts';
import { readCheck, writeCheck } from '../../.shared/check-state.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { afterChecks, afterFix, afterReview, type Fixed, type Reviewed, roundsCap, startLoop } from '../../.shared/review-loop.ts';

type Checked = { passed: boolean; log: string };
type Fix = { status: 'complete' | 'blocked' | 'failed'; summary: string; blocker: string; moves: Move[] };
type Verdict = { decision: 'accept' | 'fix' | 'revalidate' | 'stop'; findings: string; summary: string };
type Shipped = { status: 'ready' | 'needs-human' | 'regression' | 'refused' | 'failed'; pr_urls: string[]; moved: boolean; problem: string; note: string; residuals: string };
const parse = <T>(name: string): T | null => {
  const text = input(name);
  return (text && text !== 'null' ? JSON.parse(text) : null) as T | null;
};
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const tree = () => execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
// Deliveries whose code moved after validation, each validated again; past them it ships as it is.
const MAX_DELIVERIES = 3;
// Fixes of what a gate refused at the push, on top of check_rounds: without them nothing is published.
const MAX_GATE_FIXES = 2;

const state = readCheck();
const phase = input('phase');
if (phase === 'done' || state.applied.includes(state.token)) {
  emit({ finished: state.phase === 'done' });
} else {
  state.applied.push(state.token);
  const limit = Number(input('check_rounds')) || 3;
  const fixesLeft = state.fixes < limit;
  const done = (outcome: 'published' | 'not-published' | 'failed', reason: string) => {
    state.phase = 'done';
    state.outcome = outcome;
    state.reason = reason;
  };
  const toFix = (findings: string, origin: 'validation' | 'gate' = 'validation') => {
    state.phase = 'fix';
    state.findings = findings;
    state.fix_base = '';
    state.fix_origin = origin;
  };
  const gate = state.fix_origin === 'gate';
  const addMoves = (moves: Move[] | undefined) => {
    state.fix_moves = [...(state.fix_moves ?? []), ...(moves ?? [])];
  };

  if (phase === 'fix') {
    const fixed = parse<Fix>('fixed');
    if (fixed?.status !== 'complete') {
      // What an unfinished fix committed is undone: once more from where it started, then the
      // findings stay open and validation ships the change without it.
      discardTo(state.fix_base);
      // A fixer that found it cannot be fixed (blocked) is not asked again.
      state.fix_failures += fixed?.status === 'blocked' ? 2 : 1;
      if (state.fix_failures >= 2) {
        state.fix_failures = 0;
        if (!gate) state.fixes = Math.max(state.fixes + 1, limit);
        addRemarks(WHOLE, [`The fix of what validation found stopped twice (${fixed?.status ?? 'no report'}): ${fixed?.blocker || fixed?.summary || 'the step did not report'}. Those findings stay open: ${existsSync(state.findings) ? readFileSync(state.findings, 'utf8').trim().slice(0, 2000) : 'see the report'}`]);
        state.phase = 'validate';
      }
    } else {
      state.fix_failures = 0;
      if (!gate) state.fixes += 1;
      addMoves(fixed.moves);
      if (head() === state.fix_base) {
        // A fix that changed no code meets the same code again: one more validation, for what it may
        // have amended in the documents, and then what stays open is a remark, not another fix.
        if (!gate) state.fixes = Math.max(state.fixes, limit);
        state.phase = 'validate';
      } else {
        const findings = relative(artifacts, state.findings);
        state.loop = startLoop(
          gate ? `gate-fixes-${state.gate_fixes}` : `check-fixes-${state.fixes}`,
          WHOLE,
          state.fix_base,
          `These commits fix what ${gate ? 'a gate of the repository refused at the push' : 'the validation of the whole change found'}, listed in context/${findings.split('/').pop()}. They settle those findings within the requirements and the plan in context/doc.md, and break nothing else. Judge them also by the repository rules its AGENTS.md files and rule documents set for the files they touch, and by their tests.`,
          false,
        );
        afterChecks(state.loop, parse<Checked>('checked'));
        state.phase = 'review';
      }
    }
  } else if (phase === 'review' || phase === 'review-fix') {
    const loop = state.loop;
    if (!loop) refuse(`phase ${phase} with no review loop`);
    else if (phase === 'review') {
      addRemarks(WHOLE, afterReview(loop, parse<Reviewed>('reviewed'), roundsCap(input('review_rounds'))));
    } else {
      const fixed = parse<Fixed>('review_fixed');
      const { remarks, undo } = afterFix(loop, fixed);
      if (undo && loop.before) discardTo(loop.before);
      else {
        afterChecks(loop, parse<Checked>('checked'));
        addMoves(fixed?.moves);
      }
      addRemarks(WHOLE, remarks);
    }
    if (loop?.phase === 'done') state.phase = 'validate';
  } else if (phase === 'validate') {
    // The placement this iteration ran took the fixes' moves.
    state.fix_moves = null;
    const verdict = parse<Verdict>('verdict');
    const shipped = parse<Shipped>('shipped');
    if (shipped?.pr_urls.length) state.pr_urls = shipped.pr_urls;
    if (shipped && shipped.status !== 'refused' && shipped.status !== 'failed') state.refused_tree = '';
    // What each delivery left unanswered (bot comments, bots that did not answer) stays open, also
    // when a later delivery follows: it requests no review a bot already had its rounds of. A
    // regression's residuals are its diagnosis, which goes to the fix.
    if (shipped && shipped.status !== 'regression') addRemarks(WHOLE, shipped.residuals.split('\n'));
    if (!verdict) {
      done('failed', 'Validation recorded no verdict.');
    } else if (verdict.decision === 'revalidate') {
      state.retries += 1;
    } else if (verdict.decision === 'fix') {
      toFix(verdict.findings);
    } else if (verdict.decision === 'stop') {
      done('failed', verdict.summary);
    } else if (shipped?.status === 'refused') {
      state.refused_tree = tree();
      state.refusal = shipped.problem;
      if (state.gate_fixes < MAX_GATE_FIXES) {
        state.gate_fixes += 1;
        toFix(gateFindings(shipped.problem), 'gate');
      } else {
        done('not-published', `A gate of the repository refused the push again after ${MAX_GATE_FIXES} fixes of what it found, so the change is not published. Its last output: ${shipped.problem}. ${shipped.note}`.trim());
      }
    } else if (!shipped || shipped.status === 'failed') {
      done('failed', ['Delivery failed.', shipped?.problem, shipped?.note].filter(Boolean).join(' '));
    } else if (shipped.status === 'regression') {
      // What babysitting found (the tests, how they ran, the pull request and head) is in residuals.
      const diagnosis = [shipped.residuals, shipped.note].filter(Boolean).join('\n');
      if (fixesLeft) toFix(regressionFindings(diagnosis));
      else {
        addRemarks(WHOLE, [`CI found tests this run broke in a lower pull request of the stack than the one whose CI shows them, and no fix of the final check was left for them: ${diagnosis}`]);
        done('published', verdict.summary);
      }
    } else if (shipped.moved && state.deliveries + 1 < MAX_DELIVERIES) {
      // Delivery changed the code (a fix for CI or a bot's comment): it is validated again.
      state.deliveries += 1;
    } else if (shipped.problem && !shipped.moved && !state.redelivered) {
      // GitHub does not show what the delivery should have made: one more delivery, after a
      // validation that takes the last one of the same code.
      state.redelivered = true;
    } else if (shipped.status === 'needs-human') {
      addRemarks(WHOLE, [shipped.problem || 'Delivery could not settle everything, such as CI red in tests that are not this change\'s; the remarks below say what.']);
      if (shipped.moved) addRemarks(WHOLE, [`Delivery changed the code after the last of ${MAX_DELIVERIES} validations: ${shipped.note}`]);
      done('published', verdict.summary);
    } else {
      if (shipped.moved) addRemarks(WHOLE, [`Delivery changed the code after the last of ${MAX_DELIVERIES} validations: ${shipped.note}`]);
      done('published', [verdict.summary, shipped.note].filter(Boolean).join('\n'));
    }
  } else {
    refuse(`unknown phase ${phase}`);
  }
  // A push the gate refused is never repeated with the same code: a gate may let a second push of
  // the same commits through. A fix that could not change the code ends the run here.
  if (state.phase === 'validate' && state.refused_tree && tree() === state.refused_tree) {
    done('not-published', `The fix of what a gate of the repository refused left the code as the gate refused it, so it is not pushed again. What the gate found: ${state.refusal}`);
  }
  writeCheck(state);
  emit({ finished: state.phase === 'done' });
}

/** The findings a fix gets for a push a gate of the repository refused: the gate's output. */
function gateFindings(refusal: string): string {
  const file = join(artifacts, 'check', `findings-${Date.now()}.md`);
  mkdirSync(join(artifacts, 'check'), { recursive: true });
  const output = existsSync(refusal) ? `It is in ${refusal}: read all of it.` : `It said:\n\n${refusal}`;
  writeFileSync(file, `A gate of the repository (a git hook, or a hook of Claude Code or Codex on the push) refused the push of the pull requests, so nothing is published yet. Fix every finding it names, in the commits that wrote those lines, as the rules of this step say: each fix moves to the pull request of the commit it fixes. Fix each class of finding across the whole change, not only the lines named. A finding you judge wrong is kept only as the rules of this step say for a dispute. Never turn the gate off or get around it. ${output}\n`);
  return file;
}

/** The findings a fix gets for a test CI found broken in a lower pull request of the stack. */
function regressionFindings(note: string): string {
  const file = join(artifacts, 'check', `findings-${Date.now()}.md`);
  mkdirSync(join(artifacts, 'check'), { recursive: true });
  writeFileSync(file, `CI found tests this run broke in a lower pull request of the stack than the one whose CI shows them. Find the commit that broke them by bisecting from the commit the run started from to the head named below, not to HEAD, which a later pull request may have changed. Fix it and list the fix in \`moves\`, as the rules of this step say. What delivery found:\n\n${note}\n`);
  return file;
}

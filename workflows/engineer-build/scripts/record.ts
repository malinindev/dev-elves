// Applies one iteration's results to the unit: done once the project's checks pass and the review
// is clean, another round with the findings of both, a retry with an independent consultant's
// guidance, or blocked past the limits. The first review of a unit is a full revmux review; after
// a fix, Codex checks the fix, and the verdict on that check is computed here from its
// dispositions. Serious findings about documentation only are carried to the final check instead
// of holding the unit, and a review that could not complete costs no review round. Once the
// unit's rounds run out, every further round needs an independent decision, and a unit gets
// MAX_CONSULTS of them in all.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { addMoves, amendSpec, head, MAX_CONSULTS, type Move, read, summary, write } from '../../.shared/build-state.ts';
import { aboutDocumentation, type FixCheck, judgeFix, type Serious } from '../../.shared/fix-check.ts';

type Implemented = { status: 'complete' | 'blocked' | 'failed'; summary: string; blocker: string; spec_conflict: string; moves?: Move[] };
type Consulted = { decision: 'continue' | 'stop'; guidance: string; spec_amendment: string };
type Checked = { ran: boolean; passed: boolean; log: string };
type Reviewed = { complete: boolean; clean: boolean; report: string; serious: string };

// Reviews in a row that could not complete, each already retried once inside the review step.
const MAX_REVIEW_FAILURES = 2;
const parse = <T>(text: string): T | null => (text && text !== 'null' ? (JSON.parse(text) as T) : null);

const state = read();
const unit = state.units.find(u => u.id === input('unit'));
if (!input('unit')) {
  // The iteration picked nothing: every unit is done, or the build is blocked.
  emit(summary(state));
} else if (!unit) {
  refuse(`unknown unit ${input('unit')}`);
} else if (state.applied.includes(state.token)) {
  emit(summary(state));
} else {
  state.applied.push(state.token);
  const implemented = parse<Implemented>(input('implemented'));
  const consulted = parse<Consulted>(input('consulted'));
  const consultedRounds = parse<Consulted>(input('consulted_rounds'));
  const checked = parse<Checked>(input('checked'));
  const reviewed = parse<Reviewed>(input('reviewed'));
  const fixChecked = parse<FixCheck>(input('fix_checked'));
  const limit = Number(input('review_rounds')) || 3;
  // This iteration's number, as `pick` gave it; every iteration that checks a fix raises it, so
  // its report and finding IDs never repeat within the unit.
  const iteration = unit.rounds + unit.checks + 1;
  // Another round on the review findings: the code they were found in is the base of the next check.
  const reviewRound = (report: string, serious: Serious[]) => {
    unit.rounds += 1;
    unit.mode = 'fix';
    unit.review = report;
    unit.serious = serious;
    unit.reviewed_sha = head();
  };
  // A completed review: findings about documentation only go to the final check, the rest hold
  // the unit. Any fix still gets the whole report, so a cheap documentation fix lands here.
  const applyReview = (report: string, clean: boolean, serious: Serious[], passed: boolean) => {
    unit.review_failures = 0;
    for (const f of serious.filter(aboutDocumentation)) {
      state.carried.push({ unit: unit.id, id: f.id, title: f.title, file: f.file ?? '', report });
    }
    const holding = serious.filter(f => !aboutDocumentation(f));
    if (clean || (serious.length > 0 && holding.length === 0)) reviewClean(passed, clean ? '' : report);
    else reviewRound(report, holding);
  };
  // The review could not complete (a reviewer or the review tool failed): no round is spent, the
  // findings from before stand, the next iteration reviews again, and the unit stops once that
  // keeps happening.
  const reviewFailed = (what: string) => {
    unit.review_failures += 1;
    unit.mode = 'fix';
    unit.findings = [unit.findings, `${what} Change nothing for that.`].filter(Boolean).join('\n\n');
    if (unit.review_failures >= MAX_REVIEW_FAILURES) {
      unit.status = 'blocked';
      state.blocked = `${unit.id}: the review could not complete ${unit.review_failures} times in a row. ${what}`;
    }
  };
  // A clean review ends the unit when the checks passed; otherwise the fix for the checks is
  // checked from here on, with no review finding left to settle, and with the report of the
  // carried findings, if any, to read.
  const reviewClean = (passed: boolean, report: string) => {
    if (passed) {
      unit.status = 'done';
      return;
    }
    unit.review = report;
    unit.serious = [];
    unit.reviewed_sha = head();
  };

  // The unit's history, a line per round and per decision, which every decision on it reads.
  const history = (line: string) => {
    mkdirSync(join(process.env.ARTIFACTS_DIR ?? '', 'build'), { recursive: true });
    appendFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'build', `${unit.id}-history.md`), `- ${line}\n`);
  };
  // Why a unit whose rounds ran out stops: its rounds and what is open now.
  const stillOpen = () => {
    const open = [unit.serious.length > 0 ? `review findings, ${unit.review}` : '', unit.findings].filter(Boolean).join('; ');
    return `${unit.id}: its rounds ran out (${unit.rounds} on review findings, ${unit.checks} on failing project checks). Still open: ${open}`;
  };
  // An independent decision: counted, its requirement change recorded, and kept in the history.
  const decided = (why: string, decision: Consulted) => {
    unit.consults += 1;
    if (decision.spec_amendment) amendSpec(unit.id, decision.spec_amendment);
    history(`Decision ${unit.consults} (${why}): ${decision.decision}. ${decision.guidance}`);
  };
  const blocker = implemented?.blocker || implemented?.spec_conflict || 'implementation failed';
  // Fixes for what earlier commits broke: the final check moves them to their pull requests.
  if (implemented?.moves?.length) {
    const full = (ref: string) => spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).stdout.trim() || ref;
    addMoves(state, implemented.moves.map(m => ({ commit: full(m.commit), into: full(m.into) })));
    history(`Moves for the final check: ${implemented.moves.map(m => `${m.commit} into the pull request of ${m.into}`).join('; ')}`);
  }

  if (unit.mode === 'consult') {
    // The rounds ran out; the decision says whether one more round goes on, and how.
    if (consultedRounds) decided('the rounds ran out', consultedRounds);
    if (!consultedRounds || consultedRounds.decision === 'stop') {
      unit.status = 'blocked';
      state.blocked = `${stillOpen()}. An independent reviewer stopped it: ${consultedRounds?.guidance || 'no decision'}`;
    } else {
      unit.mode = 'fix';
      unit.guidance = consultedRounds.guidance;
    }
  } else if (!implemented || implemented.status !== 'complete') {
    // No decision when none is left for the unit.
    if (consulted) decided(`the implementer stopped: ${blocker}`, consulted);
    if (!consulted || consulted.decision === 'stop') {
      unit.status = 'blocked';
      const why = consulted ? consulted.guidance : `No independent decision is left of the ${MAX_CONSULTS} a unit gets.`;
      state.blocked = `${unit.id}: ${blocker} ${why}`.trim();
    } else {
      unit.mode = 'retry';
      unit.guidance = consulted.guidance;
    }
  } else {
    // The attempt followed the guidance it was given; the next one gets a decision of its own.
    unit.guidance = '';
    const passed = !checked || checked.passed;
    if (passed) {
      unit.findings = '';
    } else {
      unit.checks += 1;
      unit.mode = 'fix';
      unit.findings = `The project's checks failed after this unit. Read the log: ${checked.log}`;
    }
    let step = 'the review step failed before it reported';
    if (reviewed?.complete === false) {
      // Not a base for a check of the fix: the next review is a full one again.
      step = `the review could not complete, ${reviewed.report}`;
      reviewFailed(`The review could not complete (why, and any findings it got: ${reviewed.report}).`);
    } else if (reviewed) {
      step = `review, ${reviewed.report || 'clean'}`;
      applyReview(reviewed.report, reviewed.clean, JSON.parse(reviewed.serious || '[]'), passed);
    } else if (fixChecked) {
      const report = join(process.env.ARTIFACTS_DIR ?? '', 'build', `${unit.id}-fix-check-${iteration}.md`);
      step = `check of the fix, ${report}`;
      const verdict = judgeFix(unit.serious ?? [], fixChecked, iteration, report);
      applyReview(report, verdict.clean, verdict.serious, passed);
    } else {
      reviewFailed('The review step failed before it reported.');
    }
    if (unit.status === 'done') {
      unit.review = '';
      unit.serious = [];
      state.last_done = unit.id;
    }
    const open = unit.serious.map(f => f.id).join(', ') || 'none';
    const checks = !checked?.ran ? 'not run' : passed ? 'passed' : `failed, ${checked.log}`;
    history(`Round ${iteration}: project checks ${checks}; ${step}; serious findings open: ${open}${unit.status === 'done' ? '; unit done' : ''}`);
    // Two budgets of the same size: rounds that fix review findings, and rounds that fix failing
    // project checks. Once one is spent, an independent consultant decides on each further round.
    if (unit.status === 'pending' && (unit.rounds >= limit || unit.checks >= limit)) {
      if (unit.consults < MAX_CONSULTS) {
        unit.mode = 'consult';
      } else {
        unit.status = 'blocked';
        state.blocked = `${stillOpen()}. No independent decision is left of the ${MAX_CONSULTS} a unit gets.`;
      }
    }
  }
  write(state);
  emit(summary(state));
}

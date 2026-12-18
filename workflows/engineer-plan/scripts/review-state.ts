// Where the plan's independent review stands, for the person at approval: the revmux review of
// the plan and the checks of the planner's fixes after it, or none for a small plan. After their
// request for changes, Codex's check of that change comes first, and what the review or an earlier
// change left open stays in view. A failed check never falls back to an earlier result. With approvals off,
// a review that did not end clean stops the run instead of reaching the code.
import { emit } from 'archon:script';
import { iteration, lastOutput, type NodeEntry, runsOf } from '../../.shared/outcomes.ts';

type Finding = { severity: string; issue: string };
type Serious = { id: string; title: string };
// `open`: serious findings were found and remain, as opposed to a review or check that did not run.
type State = { reviewed: boolean; clean: boolean; open: boolean; line: string };

const titles = (serious: unknown) => (JSON.parse(String(serious || '[]')) as Serious[]).map(f => `${f.id}: ${f.title}`).join(' | ');

function reviewState(): State {
  const review = lastOutput('plan-review');
  if (!review) return { reviewed: false, clean: true, open: false, line: "Small plan: no separate review beyond ce-plan's own document review." };
  const name = 'Independent review (revmux, Claude and Codex)';
  // Reviewers that did finish may still have found serious problems.
  if (review.complete === false) return { reviewed: true, clean: false, open: Number(review.blocking) > 0, line: `${name} did not complete: ${review.report}` };
  if (review.clean === true) {
    const notes = Number(review.minor) > 0 ? `nothing serious; ${review.minor} minor notes, read them for questions to you: ${review.report}` : 'clean.';
    return { reviewed: true, clean: true, open: false, line: `${name}: ${notes}` };
  }
  const found = `${name} found ${review.blocking} critical or major problem${review.blocking === 1 ? '' : 's'}`;
  const verdict = lastOutput('fix-verdict');
  if (!verdict) return { reviewed: true, clean: false, open: true, line: `${found}; the review_rounds setting allows no fix: ${review.report}` };
  if (verdict.clean === true) {
    const notes = Number(verdict.minor) > 0 ? ` The last check left ${verdict.minor} minor notes: ${verdict.report}` : '';
    return { reviewed: true, clean: true, open: false, line: `${found}; the planner fixed them and Codex checked the fix: nothing serious remains.${notes}` };
  }
  return { reviewed: true, clean: false, open: true, line: `${found}; after round ${verdict.round} these remain: ${titles(verdict.serious)} (${verdict.report})` };
}

function changeState(rework: NodeEntry, before: State): State {
  const earlier = before.clean ? '' : ` Before your changes: ${before.line}`;
  const check = runsOf('recheck').find(n => iteration(n) === iteration(rework));
  const findings = (check?.output?.findings ?? []) as Finding[];
  if (check?.state !== 'completed' || !check.output) {
    return { reviewed: false, clean: false, open: before.open, line: `Codex could not check your changes (${check?.state ?? 'not started'}): read the changes yourself before approving.${earlier}` };
  }
  if (check.output.clean === true) {
    return { reviewed: true, clean: before.clean, open: before.open, line: `Codex checked your changes: nothing serious${findings.length ? `, ${findings.length} minor notes` : ''}.${earlier}` };
  }
  const serious = findings.filter(f => f.severity !== 'minor').map(f => f.issue).join(' | ');
  const repaired = runsOf('repair').some(n => iteration(n) === iteration(rework) && n.state === 'completed');
  const after = repaired ? "the planner fixed them, not checked again, or listed them under the plan's open questions" : 'fixing them failed, so they stand';
  return { reviewed: true, clean: false, open: true, line: `Codex found serious problems in your changes; ${after}: ${serious}${earlier}` };
}

// Each request for changes builds on the state the person saw before it, so what an earlier change
// left open stays open.
const reworks = runsOf('rework').filter(n => n.state === 'completed');
emit(reworks.reduce((before, rework) => changeState(rework, before), reviewState()));

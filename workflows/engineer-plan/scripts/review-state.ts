// Where the plan's independent review stands, for the person at approval. After their request
// for changes, it is Codex's check of that change, or the news that the check did not run.
// Otherwise it is the revmux review of the plan and the checks of the planner's fixes after it,
// or none for a small plan. A failed check never falls back to an earlier result. With
// approvals off, a review that did not end clean stops the run instead of reaching the code.
import { emit } from 'archon:script';
import { iteration, lastOutput, runsOf } from '../../.shared/outcomes.ts';

type Finding = { severity: string; issue: string };
type Serious = { id: string; title: string };

const rework = runsOf('rework').filter(n => n.state === 'completed').at(-1);
const review = lastOutput('plan-review');
const titles = (serious: unknown) => (JSON.parse(String(serious || '[]')) as Serious[]).map(f => `${f.id}: ${f.title}`).join(' | ');

if (rework) {
  const check = runsOf('recheck').find(n => iteration(n) === iteration(rework));
  const findings = (check?.output?.findings ?? []) as Finding[];
  if (check?.state !== 'completed' || !check.output) {
    emit({ reviewed: false, clean: false, line: `Codex could not check your changes (${check?.state ?? 'not started'}): read the changes yourself before approving.` });
  } else if (check.output.clean === true) {
    emit({ reviewed: true, clean: true, line: `Codex checked your changes: nothing serious${findings.length ? `, ${findings.length} minor notes` : ''}.` });
  } else {
    const serious = findings.filter(f => f.severity !== 'minor').map(f => f.issue).join(' | ');
    const repaired = runsOf('repair').some(n => iteration(n) === iteration(rework) && n.state === 'completed');
    const after = repaired ? "the planner fixed them or listed them under the plan's open questions" : 'fixing them failed, so they stand';
    emit({ reviewed: true, clean: false, line: `Codex found serious problems in your changes; ${after}: ${serious}` });
  }
} else if (!review) {
  emit({ reviewed: false, clean: true, line: "Small plan: no separate review beyond ce-plan's own document review." });
} else if (review.complete === false) {
  emit({ reviewed: true, clean: false, line: `Independent review (revmux, Claude and Codex) did not complete: ${review.report}` });
} else if (review.clean === true) {
  emit({ reviewed: true, clean: true, line: 'Independent review (revmux, Claude and Codex): clean.' });
} else {
  const found = `Independent review (revmux, Claude and Codex) found ${review.blocking} critical or major problems`;
  const verdict = runsOf('fix-verdict').at(-1);
  if (!verdict) {
    emit({ reviewed: true, clean: false, line: `${found}; the review_rounds setting allows no fix: ${review.report}` });
  } else if (verdict.state !== 'completed' || verdict.output?.checked !== true) {
    emit({ reviewed: true, clean: false, line: `${found}; the planner's fix or Codex's check of it did not run. Read the review yourself: ${review.report}` });
  } else if (verdict.output.clean === true) {
    emit({ reviewed: true, clean: true, line: `${found}; the planner fixed them and Codex checked the fix: nothing serious remains.` });
  } else {
    emit({ reviewed: true, clean: false, line: `${found}; after round ${verdict.output.round} these remain: ${titles(verdict.output.serious)} (${verdict.output.report})` });
  }
}

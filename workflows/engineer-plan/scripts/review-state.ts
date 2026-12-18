// Where the plan's independent review stands, for the person at approval. After their request
// for changes, it is Codex's check of that change, or the news that the check did not run.
// Otherwise it is the latest revmux review of the plan, or none for a small plan. With approvals
// off, an unconverged review stops the run instead of reaching the code.
import { emit } from 'archon:script';
import { iteration, lastOutput, runsOf } from '../../.shared/outcomes.ts';

type Finding = { severity: string; issue: string };

const rework = runsOf('rework').filter(n => n.state === 'completed').at(-1);
const review = lastOutput('review');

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
  emit({ reviewed: false, clean: true, line: 'Small plan: no separate review beyond ce-plan\'s own document review.' });
} else if (review.clean === true) {
  emit({ reviewed: true, clean: true, line: `Independent review (revmux, Claude and Codex): clean after round ${review.round}.` });
} else {
  const why = review.complete === false ? 'did not complete' : `still reports ${review.blocking} critical or major findings`;
  emit({ reviewed: true, clean: false, line: `Independent review ${why} after round ${review.round}: ${review.report}` });
}

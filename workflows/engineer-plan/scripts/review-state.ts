// Where the plan's independent review stands: the latest review of the plan (after a person's
// changes, the recheck), or none for a small plan. A person sees this line at approval; with
// approvals off, an unconverged review stops the run instead of reaching the code.
import { emit } from 'archon:script';
import { lastOutput } from '../../.shared/outcomes.ts';

const review = lastOutput('recheck') ?? lastOutput('review');
if (!review) {
  emit({ reviewed: false, clean: true, line: 'Small plan: no separate review beyond ce-plan\'s own document review.' });
} else if (review.clean === true) {
  emit({ reviewed: true, clean: true, line: `Independent review (revmux, Claude and Codex): clean after round ${review.round}.` });
} else {
  const why = review.complete === false ? 'did not complete' : `still reports ${review.blocking} critical or major findings`;
  emit({ reviewed: true, clean: false, line: `Independent review ${why} after round ${review.round}: ${review.report}` });
}

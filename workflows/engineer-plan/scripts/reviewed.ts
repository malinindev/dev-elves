// The review of the plan, read from revmux's own files once its author has ended it: the serious
// findings the plan does not answer go to the author of the code, and a review that failed is said
// in the pull request. A login that expired leaves it open: a person signs in, and it goes on.
import { emit, input } from 'archon:script';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { handOverFindings, PLAN_TASK, reviewEnd } from '../../.shared/review.ts';

const said = JSON.parse(input('said') || 'null') as { sign_in: string; fixed: string[] } | null;
if (said?.sign_in) emit({ done: false });
else {
  const { problem } = reviewEnd(PLAN_TASK);
  handOverFindings(said?.fixed ?? []);
  if (problem) addRemarks(WHOLE, [`The plan was not reviewed to the end: ${problem}.`]);
  emit({ done: true });
}

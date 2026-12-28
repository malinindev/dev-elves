// The review of the plan, read from revmux's own files once its author has ended it: the serious
// findings the plan does not answer go to the author of the code, and a review that failed is said
// in the pull request. A login that expired leaves it open, whether the author saw it or not, and so
// does a needed MCP server that does not answer (`question`): a person sees to it, and it goes on.
import { emit, input } from 'archon:script';
import { expiredLogin } from '../../.shared/logins.ts';
import { latestOutput } from '../../.shared/outcomes.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { handOverFindings, PLAN_TASK, reviewEnd } from '../../.shared/review.ts';

// From the listing: a binding to a step that failed would fail this one with it.
const said = latestOutput('review.ask-review') as { sign_in: string; fixed: string[] } | null;
const { problem } = reviewEnd(PLAN_TASK);
// A step that failed has ended the loop: nobody could go on after a sign-in.
const signIn = input('question') || (said ? said.sign_in.trim() || (problem && expiredLogin()) : '');
if (signIn) emit({ done: false, sign_in: signIn });
else {
  handOverFindings(said?.fixed ?? []);
  if (problem) addRemarks(WHOLE, [`The plan was not reviewed to the end: ${problem}.`]);
  emit({ done: true, sign_in: '' });
}

// Where the plan's independent review ended: the revmux review of the plan, Codex's rating of its
// serious findings against the plan's severity bar, and the checks of the planner's fixes after
// it, or none for a small plan. What it leaves open becomes an open remark; nothing waits for a
// person.
import { emit } from 'archon:script';
import { lastOutput } from '../../.shared/outcomes.ts';

type Serious = { id: string; title: string };
const titles = (serious: unknown) => (typeof serious === 'string' ? (JSON.parse(serious || '[]') as Serious[]) : ((serious ?? []) as Serious[])).map(f => `${f.id}: ${f.title}`).join(' | ');

function reviewState(): { clean: boolean; line: string } {
  const review = lastOutput('plan-review');
  if (!review) return { clean: true, line: "Small plan: no separate review beyond ce-plan's own document review." };
  const name = 'The plan review (revmux, Claude and Codex)';
  if (review.complete === false) return { clean: false, line: `${name} did not complete, so the plan went on without it: ${review.report}` };
  const minor = Number(review.minor) > 0 ? ` ${review.minor} minor notes: ${review.report}` : '';
  if (review.clean === true) return { clean: true, line: `${name}: nothing serious.${minor}` };
  const rate = lastOutput('rate');
  if (!rate) return { clean: false, line: `${name} found ${review.blocking} critical or major problems, and their rating failed: ${review.report}` };
  if (rate.open !== true) return { clean: true, line: `${name}: its ${review.blocking} critical or major findings are code-level by the plan's severity bar, which the build's checks catch: ${review.report}` };
  const verdict = lastOutput('fix-verdict');
  if (!verdict) return { clean: false, line: `${name} found problems the review_rounds setting allows no fix for: ${titles(rate.serious)} (${review.report})` };
  if (verdict.clean === true) return { clean: true, line: `${name} found problems; the planner fixed them and Codex checked the fix.` };
  return { clean: false, line: `${name} found problems; after round ${verdict.round} these remain: ${titles(verdict.serious)} (${verdict.report})` };
}

emit(reviewState());

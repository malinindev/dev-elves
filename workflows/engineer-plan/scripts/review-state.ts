// Where the plan's independent review ended: the revmux review of the plan, Codex's rating of its
// serious findings against the plan's severity bar, and the checks of the planner's fixes after
// it, or none for a small plan. What it leaves open becomes an open remark, and so do its minor
// and demoted findings; nothing waits for a person.
import { emit } from 'archon:script';
import { lastOutput } from '../../.shared/outcomes.ts';
import { findingLines } from '../../.shared/review-loop.ts';

type Serious = { id: string; title: string };
const titles = (serious: unknown) => (typeof serious === 'string' ? (JSON.parse(serious || '[]') as Serious[]) : ((serious ?? []) as Serious[])).map(f => `${f.id}: ${f.title}`).join(' | ');

function reviewState(): { clean: boolean; line: string; notes: string[] } {
  const review = lastOutput('plan-review');
  if (!review) return { clean: true, line: "Small plan: no separate review beyond ce-plan's own document review.", notes: [] };
  const name = 'The plan review (revmux, Claude and Codex)';
  if (review.complete === false) return { clean: false, line: `${name} did not complete, so the plan went on without it: ${review.report}`, notes: [] };
  const minor = findingLines(String(review.list ?? ''), f => f.severity !== 'critical' && f.severity !== 'major').map(f => `Plan review: ${f}`);
  if (review.clean === true) return { clean: true, line: `${name}: nothing serious.`, notes: minor };
  const rated = lastOutput('rated');
  if (!rated) return { clean: false, line: `${name} found ${review.blocking} critical or major problems, and their rating failed: ${review.report}`, notes: minor };
  const demoted = (JSON.parse(String(rated.demoted || '[]')) as { id: string; title: string; why: string }[]).map(d => `Plan review, minor by the plan's severity bar: ${d.title} (${d.why})`);
  const notes = [...minor, ...demoted];
  const invalid = rated.valid === true ? '' : ' Codex did not rate every finding once, so none was demoted.';
  if (rated.open !== true) return { clean: true, line: `${name}: its ${review.blocking} critical or major findings are code-level by the plan's severity bar, which the build's checks catch.`, notes };
  const verdict = lastOutput('fix-verdict');
  if (!verdict) return { clean: false, line: `${name} found problems the review_rounds setting allows no fix for: ${titles(rated.serious)} (${review.report}).${invalid}`, notes };
  if (verdict.clean === true) return { clean: true, line: `${name} found problems; the planner fixed them and Codex checked the fix.`, notes };
  return { clean: false, line: `${name} found problems; after round ${verdict.round} these remain: ${titles(verdict.serious)} (${verdict.report}).${invalid}`, notes };
}

emit(reviewState());

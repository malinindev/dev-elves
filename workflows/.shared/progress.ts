// `$ARTIFACTS_DIR/progress.md`: a line for each part of the work that is over, for the person who
// waits. The agent that started the run passes each new line on (skills/_shared/run-and-follow.md).
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Journal } from './journal.ts';
import { published } from './pull-requests.ts';

/** What is over by now, in order. A line once reached stays reached, and its place in the list with it. */
export function reached(journal: Journal, urls: string[]): string[] {
  const { prs, scenarios, lite } = journal;
  const which = (at: number) => (prs.length > 1 ? ` of pull request ${at + 1} of ${prs.length}` : '');
  const passed = scenarios.filter(s => s.status === 'pass').length;
  return [
    lite ? 'The author plans the task in a few lines and does it.' : `The plan is ready: ${prs.length} ${prs.length === 1 ? 'pull request' : 'pull requests'}, ${scenarios.length} QA scenarios.`,
    ...prs.flatMap((pr, at) => [
      ...(pr.status === 'building' ? [] : [`The code${which(at)} is written${lite && prs.length < 2 ? '' : `: ${pr.title}`}.`]),
      ...(pr.status === 'done' ? [`The review${which(at)} is over${pr.review ? `: ${pr.review}` : ''}.`] : []),
    ]),
    ...(['publish', 'finished'].includes(journal.stage) && !journal.stopped && !lite ? [scenarios.length ? `QA is over: ${passed} of ${scenarios.length} scenarios pass.` : 'QA is over: the plan has no scenario for it.'] : []),
    ...(journal.pushes > 0 && urls.length ? [`Open on GitHub: ${urls.join(', ')}. CI and the review bots are next.`] : []),
  ];
}

/** Adds the lines reached since the last call. */
export function appendProgress(journal: Journal) {
  const file = join(process.env.ARTIFACTS_DIR ?? '', 'progress.md');
  const said = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).length : 0;
  const fresh = reached(journal, published().map(pr => pr.url)).slice(said);
  if (fresh.length) appendFileSync(file, `${fresh.join('\n')}\n`);
}

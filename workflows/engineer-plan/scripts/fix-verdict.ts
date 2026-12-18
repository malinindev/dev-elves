// The verdict on one check of the planner's fix. The loop goes on while serious findings stay
// open and the review_rounds budget lasts. A fix or a check that did not run ends the loop and
// is never clean.
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { type FixCheck, judgeFix, type Serious } from '../../.shared/fix-check.ts';

const round = Number(input('round'));
const check = input('check');
if (!check || check === 'null') {
  emit({ checked: false, clean: false, done: true, report: '', serious: input('serious'), round });
} else {
  const report = join(process.env.ARTIFACTS_DIR ?? '', 'plan', `fix-check-${round}.md`);
  const given = JSON.parse(input('serious') || '[]') as Serious[];
  const verdict = judgeFix(given, JSON.parse(check) as FixCheck, round, report);
  const done = verdict.clean || round >= (Number(input('review_rounds')) || 3);
  emit({ checked: true, clean: verdict.clean, done, report, serious: JSON.stringify(verdict.serious), round });
}

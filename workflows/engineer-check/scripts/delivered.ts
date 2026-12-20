// What a delivery ended with. Published (ready, or with what babysitting left open as remarks)
// ends the check. A push a gate of the repository refused goes to a fix and is published again,
// up to MAX_GATE_FIXES fixes in this run; past that, or when the fix left the code as a gate
// refused it (`head` found it, so nothing was pushed), the change is not published: the pack never
// gets around a gate. Anything else that kept the pull requests from GitHub failed the delivery.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { gateFindings, refusalOf } from '../../.shared/refusals.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';

const MAX_GATE_FIXES = 2;
type Shipped = { status: 'ready' | 'remarks' | 'refused' | 'failed'; pr_urls: string[]; moved: boolean; problem: string; note: string; residuals: string } | null;
const shipped = latestOutput('deliver.ship__result') as Shipped;
const dir = join(process.env.ARTIFACTS_DIR ?? '', 'check');
mkdirSync(dir, { recursive: true });
// This run's fixes: the refusals on record include an adopted run's, which spent their own.
const counter = join(dir, 'gate-fixes');
const fixesSoFar = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
const finish = (outcome: 'published' | 'not-published' | 'failed', reason: string, fix = '') => {
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ outcome, reason, pr_urls: shipped?.pr_urls ?? [] }, null, 2));
  if (fix) writeFileSync(counter, String(fixesSoFar + 1));
  emit({ done: fix === '', fix, outcome });
};

if (input('refused') === 'true') {
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
  finish('not-published', `The fix of what a gate of the repository refused left the code as a gate refused it, so it is not pushed again. What the gate found: ${refusalOf(tree)}`);
} else if (!shipped) finish('failed', 'Delivery did not report.');
else {
  addRemarks(WHOLE, shipped.residuals.split('\n'));
  if (shipped.status === 'ready' || shipped.status === 'remarks') {
    if (shipped.problem) addRemarks(WHOLE, [shipped.problem]);
    if (shipped.moved) addRemarks(WHOLE, [`Delivery changed the code after validation (fixes for CI or the bots' comments): ${shipped.note}`]);
    finish('published', shipped.note);
  } else if (shipped.status === 'failed') finish('failed', ['Delivery failed.', shipped.problem, shipped.note].filter(Boolean).join(' '));
  else if (fixesSoFar >= MAX_GATE_FIXES) finish('not-published', `A gate of the repository refused the push again after ${MAX_GATE_FIXES} fixes of what it found, so the change is not published. Its last output: ${shipped.problem}. ${shipped.note}`.trim());
  else finish('failed', 'A gate refused the push; its fix is under way.', gateFindings(shipped.problem));
}

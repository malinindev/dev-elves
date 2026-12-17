// Learnings are captured once per run: on the first delivery that reaches ready, counted from
// the engine's record of a completed compound step, so a failed attempt is tried again.
// A stack's babysitting walks its layers; the checkout goes back to the top layer first, at
// GitHub's copy. A failed checkout or a diverged branch stops here, before any learnings commit.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { ran } from '../../.shared/outcomes.ts';

const prs = join(process.env.ARTIFACTS_DIR ?? '', 'ship', 'prs.json');
const top = existsSync(prs) ? (JSON.parse(readFileSync(prs, 'utf8')) as { head: string }[]).at(-1)?.head : undefined;
if (top) {
  for (const args of [['checkout', '--quiet', top], ['fetch', '--quiet', 'origin', top], ['merge', '--ff-only', '--quiet', 'FETCH_HEAD']]) {
    execFileSync('git', args, { stdio: ['ignore', 'ignore', 'inherit'] });
  }
}
emit({ first: !ran('compound') });

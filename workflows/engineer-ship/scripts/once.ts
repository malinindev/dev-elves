// Learnings are captured once per run: on the first delivery that publishes, counted from the
// engine's record of a completed compound step, so a failed attempt is tried again. The checkout
// goes to the top layer first, at GitHub's copy. A failed checkout, a fetch that fails twice or a
// diverged branch stops here, before any learnings commit.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { ran } from '../../.shared/outcomes.ts';

const prs = join(process.env.ARTIFACTS_DIR ?? '', 'ship', 'prs.json');
const top = existsSync(prs) ? (JSON.parse(readFileSync(prs, 'utf8')) as { head: string }[]).at(-1)?.head : undefined;
if (top) {
  const git = (...args: string[]) => execFileSync('git', args, { stdio: ['ignore', 'ignore', 'inherit'] });
  git('checkout', '--quiet', top);
  if (spawnSync('git', ['fetch', '--quiet', 'origin', top]).status !== 0) {
    Bun.sleepSync(10_000);
    git('fetch', '--quiet', 'origin', top);
  }
  git('merge', '--ff-only', '--quiet', 'FETCH_HEAD');
}
emit({ first: !ran('compound') });

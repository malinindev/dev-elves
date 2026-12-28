// The run's last step puts the checkout back on the branch Archon gave the run: Archon fails a run that
// ends on another one, and the pack works on the branches of its pull requests. After the hook of the
// end, which finds the finished code checked out.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { HEAD_FILE, OWN_BRANCH_FILE } from '../../.shared/earlier-run.ts';
import { commitOf, currentBranch, git, isClean } from '../../.shared/git-stack.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const file = join(artifacts, OWN_BRANCH_FILE);
const own = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
const head = currentBranch();
if (own && head !== own) {
  if (isClean()) git('checkout', '--quiet', own);
  else {
    // HEAD alone moves, so what is not committed stays as it is; take-over.ts puts HEAD back.
    writeFileSync(join(artifacts, HEAD_FILE), `${head || commitOf('HEAD')}\n`);
    git('symbolic-ref', 'HEAD', `refs/heads/${own}`);
  }
}
emit({ branch: own });

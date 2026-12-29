// The run's last step leaves the checkout as the run found it, for the next stage and the chat it may
// belong to: clean, on the branch Archon gave the run. Archon fails a run that ends on another one, and
// Engineering works on the branches of its pull requests. After the hook of the end, which finds the
// finished code checked out.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, runId } from 'archon:script';
import { OWN_BRANCH_FILE } from '../earlier-run.ts';
import { clearAway, currentBranch, git, isClean, midOperation } from '../git-stack.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const file = join(artifacts, OWN_BRANCH_FILE);
const own = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
if (midOperation() || !isClean()) clearAway(`${runId()}/end`, artifacts, 'at the end of the run');
if (own && currentBranch() !== own) git('checkout', '--quiet', own);
emit({ branch: own });

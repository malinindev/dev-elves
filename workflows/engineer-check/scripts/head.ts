// The code a delivery publishes, checked before the push: code a gate of the repository already
// refused is never pushed again (a gate may let a second push of the same commits through), so a
// fix that left the code as the gate refused it ends the delivery unpublished. Also the commit the
// final checks accepted (`validated`), which delivery compares the published code with: a gate's
// fix changes the code after validation, and the pull requests say so.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { emit } from 'archon:script';
import { refusalOf, VALIDATED_FILE } from '../../.shared/refusals.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha = git('rev-parse', 'HEAD');
const validated = existsSync(VALIDATED_FILE()) ? readFileSync(VALIDATED_FILE(), 'utf8').trim() : sha;
emit({ sha, validated, refused: refusalOf(git('rev-parse', 'HEAD^{tree}')) !== '' });

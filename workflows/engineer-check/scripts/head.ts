// The code a delivery publishes, checked before the push: what a gate of the repository already
// refused (the same commits' trees and messages, see pushedState) is never pushed again, as a gate
// may let a second push of the same commits through, so a fix that left it as the gate refused it
// ends the delivery unpublished. Also the commit the
// final checks accepted (`validated`), which delivery compares the published code with: a gate's
// fix changes the code after validation, and the pull requests say so.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { emit, input } from 'archon:script';
import { refusalOfHead, VALIDATED_FILE } from '../../.shared/refusals.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha = git('rev-parse', 'HEAD');
// Final checks that stopped before accepting a commit leave none: the code delivery first saw
// stands in, so a gate's later fix of it is still said.
if (!existsSync(VALIDATED_FILE())) {
  mkdirSync(dirname(VALIDATED_FILE()), { recursive: true });
  writeFileSync(VALIDATED_FILE(), sha);
}
const validated = readFileSync(VALIDATED_FILE(), 'utf8').trim();
emit({ sha, validated, refused: refusalOfHead(input('base')) !== '' });

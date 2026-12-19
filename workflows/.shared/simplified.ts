// The code that needs no simplifying again: what the build's simplify step left, or what the final
// checks judged since. A continued run simplifies only code that differs from it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = (artifacts: string) => join(artifacts, 'build', 'simplified');
const tree = () => execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();

/** Marks the checkout's code as needing no simplifying again. */
export function markSimplified(artifacts: string) {
  mkdirSync(join(artifacts, 'build'), { recursive: true });
  writeFileSync(file(artifacts), tree());
}

/** Whether the checkout's code is the code last marked. */
export const isSimplified = (artifacts: string) => existsSync(file(artifacts)) && readFileSync(file(artifacts), 'utf8').trim() === tree();

/** Whether any code was marked. */
export const hasMark = (artifacts: string) => existsSync(file(artifacts));

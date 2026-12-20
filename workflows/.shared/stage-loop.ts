// The state of a stage's "fix until clean" loop (the plan's, the validation fixes'), one file per
// loop under loops/: the build keeps its pull requests' loops in its own state instead.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Loop, startLoop } from './review-loop.ts';

const file = (key: string) => join(process.env.ARTIFACTS_DIR ?? '', 'loops', `${key}.json`);

export function readLoop(key: string): Loop {
  const path = file(key);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Loop) : startLoop(key, '', '', '', 'review');
}

export function writeLoop(key: string, loop: Loop) {
  mkdirSync(join(process.env.ARTIFACTS_DIR ?? '', 'loops'), { recursive: true });
  writeFileSync(file(key), JSON.stringify(loop, null, 2));
}

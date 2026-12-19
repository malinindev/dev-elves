// The build loop's final state, and whether its code still needs simplifying: a continued run whose
// earlier build ended simplified and whose own build changed nothing keeps that code.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { head, read, summary } from '../../.shared/build-state.ts';

const build = join(process.env.ARTIFACTS_DIR ?? '', 'build');
const started = join(build, 'started-on');
const simplified = join(build, 'simplified');
// Code this run changed is no longer what an earlier build simplified, even if this one is blocked.
if (!existsSync(started) || readFileSync(started, 'utf8').trim() !== head()) rmSync(simplified, { force: true });
emit({ ...summary(read()), changed: !existsSync(simplified) });

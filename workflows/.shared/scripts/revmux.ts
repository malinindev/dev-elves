// One revmux review round as a step: of the plan, or of a specification. A round that could not
// complete is an answer too, never a failed step, which would fail the loop it is in.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { reviewRound } from '../revmux-round.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
// The task as it was given: a document written from it cannot show what it left out.
writeFileSync(join(artifacts, 'request.md'), `${input('request')}\n`);
const names = input('context_files').split(/[\n,]/).map(name => name.trim()).filter(Boolean);
emit(reviewRound({
  artifacts,
  workdir: process.cwd(),
  task: input('task'),
  profile: input('profile'),
  base: input('base'),
  scope: input('scope'),
  goal: input('goal'),
  context_files: names,
}));

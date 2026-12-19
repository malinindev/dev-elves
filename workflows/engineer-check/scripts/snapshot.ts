// Fixes the commit this validation judges, and refuses to judge a checkout that is not clean or a
// change that commits planning documents; one only its history holds is an open remark.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
const sha = git('rev-parse', 'HEAD');
const dir = join(process.env.ARTIFACTS_DIR ?? '', 'check');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'checked-sha'), sha);

const dirty = git('status', '--porcelain').split('\n').filter(Boolean);
// `-z` keeps non-ASCII paths unquoted.
const planning = (path: string) => /^docs\/(plans|brainstorms|ideation)\//.test(path);
const forbidden = git('diff', '--name-only', '-z', input('base'), 'HEAD').split('\0').filter(planning);
// A document a commit added and a later one deleted is still in the pull request's history. A fix
// cannot take it out without rewriting the stack, so it is an open remark, not a block.
const added = new Map<string, string>();
let commit = '';
for (const field of git('log', '--reverse', '--diff-merges=first-parent', '--format=%x00:commit %h', '--name-only', '--diff-filter=AMR', '-z', `${input('base')}..HEAD`, '--', 'docs/plans', 'docs/brainstorms', 'docs/ideation').split('\0')) {
  const line = field.replace(/^\n+/, '');
  if (line.startsWith(':commit ')) commit = line.slice(':commit '.length);
  else if (planning(line) && !added.has(line) && !forbidden.includes(line)) added.set(line, commit);
}
addRemarks(WHOLE, [...added].map(([path, by]) => `Commit ${by} added the planning document ${path}, and a later commit deleted it: it stays in the pull request's history unless the pull request is squash-merged.`));
const problems = [
  dirty.length ? `Uncommitted changes in the checkout: ${dirty.join(', ')}. Commit them where they belong or remove them.` : '',
  forbidden.length ? `Planning documents are committed and must not be: ${forbidden.join(', ')}. Remove them from the branch.` : '',
].filter(Boolean).join('\n');

emit({ sha, clean: problems === '', problems });

// Fixes the commit this validation round judges, and refuses to judge a checkout that is not
// clean or a change that commits planning documents.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { markSimplified } from '../../.shared/simplified.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha = git('rev-parse', 'HEAD');
const dir = join(process.env.ARTIFACTS_DIR ?? '', 'check');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'checked-sha'), sha);

const dirty = git('status', '--porcelain').split('\n').filter(Boolean);
const forbidden = git('diff', '--name-only', input('base'), 'HEAD')
  .split('\n')
  .filter(f => /^docs\/(plans|brainstorms|ideation)\//.test(f));
const problems = [
  dirty.length ? `Uncommitted changes in the checkout: ${dirty.join(', ')}. Commit them where they belong or remove them.` : '',
  forbidden.length ? `Planning documents are committed and must not be: ${forbidden.join(', ')}. Remove them from the branch.` : '',
].filter(Boolean).join('\n');

// Code the checks judge is not simplified again by a continued run.
if (!problems) markSimplified(process.env.ARTIFACTS_DIR ?? '');
emit({ sha, clean: problems === '', problems });

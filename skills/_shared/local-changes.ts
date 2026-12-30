#!/usr/bin/env bun
// What /elf-review reviews when it gets no link: the current branch against its base branch, together
// with everything that is not committed. Prints one JSON:
//
//   bun local-changes.ts
//
// revmux takes a range of commits or a plain `git diff`, which shows no file git does not track, and
// changes under the reviewers when the user goes on working. So what is not committed becomes a commit
// that is on no branch, made with an index of its own: the reviewers get two hashes, and the files, the
// index and the branch of the checkout stay as they are.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gh } from '../../workflows/.shared/pull-requests.ts';

/** `commit-tree` refuses to work without a name; this commit is never published. */
const NOBODY = { GIT_AUTHOR_NAME: 'elf-review', GIT_AUTHOR_EMAIL: 'elf-review@localhost', GIT_COMMITTER_NAME: 'elf-review', GIT_COMMITTER_EMAIL: 'elf-review@localhost' };

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

let root = process.cwd();
function git(args: string[], env: Record<string, string> = {}, input = ''): string {
  const done = spawnSync('git', args, { cwd: root, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env } });
  return done.status === 0 ? done.stdout.replace(/\n$/, '') : fail(`git ${args.join(' ')} failed: ${done.stderr?.trim() || done.error?.message}`);
}

function askGitHub(...args: string[]): string {
  const { ok, out, error } = gh(...args);
  return ok ? out.trim() : fail(`GitHub could not be asked about this branch: ${error}`);
}

/** Where the current branch goes, and whether it is the user's: its open pull request says both, also one from a fork. */
function target(): { base: string; mine: boolean } {
  const { currentBranch: pull } = JSON.parse(askGitHub('pr', 'status', '--json', 'baseRefName,state,author')) as { currentBranch: { baseRefName: string; state: string; author: { login: string } } | null };
  return pull?.state === 'OPEN'
    ? { base: pull.baseRefName, mine: pull.author.login === askGitHub('api', 'user', '--jq', '.login') }
    : { base: askGitHub('repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'), mine: true };
}

/** The checkout as it is now, as a commit on top of HEAD, from the paths that differ from it. */
function snapshot(paths: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'elf-review-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const index = { GIT_INDEX_FILE: join(dir, 'index') };
  copyFileSync(git(['rev-parse', '--path-format=absolute', '--git-path', 'index']), index.GIT_INDEX_FILE);
  git(['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], index, paths.join('\0'));
  return git(['commit-tree', git(['write-tree'], index), '-p', 'HEAD', '-m', 'Changes that are not committed, for a review'], NOBODY);
}

root = git(['rev-parse', '--show-toplevel']);
const branch = git(['branch', '--show-current']);
const { base, mine } = target();
git(['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
const from = git(['merge-base', `origin/${base}`, 'HEAD']);
// Each entry is two letters of status, a space and the path. The archive of revmux is no change, and a repository may
// not ignore it. A path that ends in a slash is another checkout inside this one, such as a worktree.
const uncommitted = git(['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', '.', ':(exclude).revmux/tasks']).split('\0').filter(Boolean).map(entry => entry.slice(3)).filter(path => !path.endsWith('/'));
const commit = uncommitted.length ? snapshot(uncommitted) : git(['rev-parse', 'HEAD']);
// Lines added, lines deleted and the path; a binary file has dashes for numbers.
const files = git(['diff', '--numstat', from, commit]).split('\n').filter(Boolean).map(line => line.split('\t', 2).map(count => Number(count) || 0));
console.log(JSON.stringify({ branch, base, mine, from, commit, uncommitted, size: { files: files.length, lines: files.flat().reduce((sum, count) => sum + count, 0) } }, null, 1));

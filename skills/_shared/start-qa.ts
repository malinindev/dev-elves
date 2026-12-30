#!/usr/bin/env bun
// Starts the browser check of a pull request (workflows/qa) from a chat, for /elf-qa:
//
//   bun start-qa.ts <the chat's directory> [<link>] [--request <the user's words>] [--again <an earlier check's run>] [--input <setting>=<value>]... [--source <checkout of the pack>]
//
// Without a link it is the pull request of the current branch, at the commit the branch is on, pushed or not;
// with one, that pull request as GitHub has it. Archon makes a checkout of its own at that commit and deletes
// it when the run ends, so the chat's is only read. start-run.ts is for the other case, a run that writes code
// where the chat is. Refuses what must not be checked: somebody else's pull request, for the app starts with
// this machine's secrets, and changes that are not committed, for the testers would not see them.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isMain, mainCheckout, uncommitted } from '../../workflows/.shared/checkout.ts';
import { commitOf, git, midOperation, within } from '../../workflows/.shared/git-stack.ts';
import { gh } from '../../workflows/.shared/pull-requests.ts';
import { LINK } from '../../workflows/.shared/settled.ts';
import { archonJson, projectOf, startOf } from './archon.ts';
import { cleanUp } from './clean-up.ts';

/** Every check of a project is on this item, and Archon runs one at a time of a workflow on an item: two would share the test accounts and the data. */
const ITEM = 'browser-qa';
type Run = { id: string; workflow_name: string; working_path: string | null; completed_at: string | null };
/** How long the chat of a check that failed has to go on with it. */
const GIVEN_UP_MS = 60 * 60_000;
type Pull = { url: string; number: number; title: string; body: string; state: string; author: { login: string }; baseRefName: string; headRefOid: string };

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
process.on('uncaughtException', error => fail(error.message));

/** Takes `name <value>` out of the flags; '' when it is not there. */
function take(flags: string[], name: string): string {
  const at = flags.indexOf(name);
  return at < 0 ? '' : (flags.splice(at, 2)[1] ?? fail(`${name} has no value.`));
}
const [chat = '', ...rest] = process.argv.slice(2);
const link = rest[0]?.startsWith('--') ? '' : (rest.shift() ?? '');
const [request, again] = [take(rest, '--request'), take(rest, '--again')];
if (!chat || chat.startsWith('-')) fail("usage: bun start-qa.ts <the chat's directory> [<link>] [--request <the user's words>] [--again <run>]");
// Any other flag of Archon could give the run a checkout with somebody's work in it, and the run undoes everything there.
const other = rest.find((flag, at) => at % 2 === 0 && !['--input', '--source'].includes(flag));
if (other) fail(`Not a flag of start-qa.ts: ${other}.`);
if (link && !LINK.test(link)) fail(`Not a link to a pull request: ${link}. It looks like https://github.com/<owner>/<repo>/pull/<number>.`);
process.chdir(chat);
process.chdir(git('rev-parse', '--show-toplevel'));
const [here, main] = [process.cwd(), mainCheckout()];
const project = projectOf(main);
const json = <T>(...args: string[]) => archonJson<T>(main, ...args);

function askGitHub(...args: string[]): string {
  const { ok, out, error } = gh(...args);
  return ok ? out.trim() : fail(`GitHub could not be asked about the pull request${link ? '' : ' of this branch'}: ${error}`);
}

/** The user's open pull request. */
function pullRequest(): Pull {
  const pull = JSON.parse(askGitHub('pr', 'view', ...(link ? [link] : []), '--json', 'url,number,title,body,state,author,baseRefName,headRefOid')) as Pull;
  if (pull.state !== 'OPEN') fail(`${pull.url} is ${pull.state.toLowerCase()}: only an open pull request is checked.`);
  if (pull.author.login !== askGitHub('api', 'user', '--jq', '.login')) fail(`${pull.url} is ${pull.author.login}'s. The app starts with the secrets of this machine, so only your own pull requests are checked.`);
  return pull;
}

/** The commit to check, where it left the branch it goes into, and whether GitHub has it. */
function commitToCheck(pull: Pull): { commit: string; base: string; pushed: boolean } {
  // By their hashes: another start from this checkout may write FETCH_HEAD meanwhile.
  const remote = pull.headRefOid;
  git('fetch', '--quiet', 'origin', `refs/pull/${pull.number}/head`);
  if (!commitOf(remote)) fail(`${main} is not a checkout of the repository of ${pull.url}.`);
  // A branch that is behind has nothing of its own: what was pushed from elsewhere is newer.
  const commit = link || within('HEAD', remote) ? remote : commitOf('HEAD');
  const [target = ''] = git('ls-remote', 'origin', `refs/heads/${pull.baseRefName}`).split('\t');
  git('fetch', '--quiet', 'origin', `refs/heads/${pull.baseRefName}`);
  return { commit, base: git('merge-base', target, commit), pushed: within(commit, remote) };
}

/** The files the testers would not see. */
function notCommitted(): string[] {
  // `uncommitted` takes a new file that the main checkout has too for a copy; in the main checkout that is the file itself.
  const own = isMain() ? git('ls-files', '-z', '--others', '--exclude-standard').split('\0').filter(Boolean) : [];
  // A path that ends in a slash is another checkout inside this one, such as a worktree.
  return [...uncommitted(main), ...own].filter(file => !file.endsWith('/'));
}

const pull = pullRequest();
if (!link) {
  if (midOperation()) fail(`A rebase, merge or cherry-pick is not finished in ${here}. Finish or abort it, then start again.`);
  const files = notCommitted();
  if (files.length) fail(`${here} has changes that are not committed, and the testers would not see them: ${files.slice(0, 20).join(', ')}${files.length > 20 ? ` and ${files.length - 20} more` : ''}. Commit them, then start again.`);
}
const { commit, base, pushed } = commitToCheck(pull);

cleanUp(here);
// Archon would keep the checkout of a check that failed or was cancelled until the pull request is merged.
for (const { id, workflow_name, working_path, completed_at } of ['failed', 'cancelled'].flatMap(status => json<{ runs: Run[] }>('workflow', 'runs', '--status', status, '--limit', '100').runs)) {
  if (!/(^|:)qa$/.test(workflow_name) || !working_path || working_path === here || !existsSync(working_path) || Date.now() - Date.parse(completed_at ?? '') < GIVEN_UP_MS) continue;
  const { status, stdout, stderr } = spawnSync('archon', ['workflow', 'abandon', '--run', id], { cwd: main, encoding: 'utf8' });
  if (status !== 0) console.error(`Warning, not an error: the checkout of an earlier check, ${working_path}, could not be deleted: ${(stderr || stdout).trim().slice(-500)}`);
}
const inputs = { pr: pull.url, commit, base, pushed: String(pushed), description: `${pull.title}\n\n${pull.body}`, commits: git('log', '--reverse', '--format=- %s', `${base}..${commit}`), request, again };
const { runId, status } = json<{ runId: string; status: string }>(
  ...startOf('qa', rest), '--project', project.id, '--item', ITEM, '--from', commit,
  ...Object.entries(inputs).flatMap(([name, value]) => ['--input', `${name}=${value}`]), ...rest, '--no-follow',
);
console.log(JSON.stringify({ runId, status, repo: main, pr: pull.url, commit, pushed }));

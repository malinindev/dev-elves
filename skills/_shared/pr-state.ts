#!/usr/bin/env bun
// What a pull request needs now, for /elf-pr and /elf-pr-watch: one JSON, without a model.
//
//   bun pr-state.ts [<link>]                  this pull request, or the one of the current branch
//   bun pr-state.ts <link> --watch            looks every 20 minutes and ends once there is something
//                                             to do or to say, or after two hours
//   bun pr-state.ts <link> --settled <id>...  what a pass is done with: comments outside threads, red
//                                             checks, a conflict, each by its `id`
//
// A thread is settled on GitHub, by resolving it. The rest has no such mark there, so it is kept in a
// file on this machine; a check and a conflict only for the commit they were seen on.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { paced } from '../../workflows/.shared/pace.ts';
import { type Bot, botsOf, type Check, checksOf, type Note, openNotes, plain, said, type Said } from '../../workflows/.shared/pull-request-view.ts';
import { gh } from '../../workflows/.shared/pull-requests.ts';

const LOOK_MS = paced('EW_POLL_MS', 20 * 60_000);
/** Below the two hours after which Claude Code stops a command in the background. */
const WATCH_MS = paced('EW_WAIT_MS', 110 * 60_000);
const LINK = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]\S*)?$/;
const FIELDS = 'url,number,title,state,isDraft,author,headRefName,headRefOid,baseRefName,isCrossRepository,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,autoMergeRequest,additions,deletions,changedFiles';
/** How the usual review bots are asked for a review; the project's `review_bots` come before these. */
const USUAL_BOTS = `chatgpt-codex-connector[bot]: gh pr comment {number} --body '@codex review'
cursor[bot]: gh pr comment {number} --body 'bugbot run'
copilot-pull-request-reviewer[bot]: gh pr edit {number} --add-reviewer @copilot`;

type View = {
  url: string; number: number; title: string; state: string; isDraft: boolean; author: { login: string }; headRefName: string; headRefOid: string; baseRefName: string; isCrossRepository: boolean;
  mergeable: string; mergeStateStatus: string; reviewDecision: string; statusCheckRollup: Check[]; autoMergeRequest: object | null; additions: number; deletions: number; changedFiles: number;
};
/** `theirs`: somebody else's. `work`: something waits for a pass. `wait`: others have to act. `blocked`: only its author can move it on. */
type Status = 'closed' | 'theirs' | 'work' | 'wait' | 'blocked' | 'ready';

function fail(why: string, code = 1): never {
  console.error(why);
  process.exit(code);
}

/** The link in the one form the rest works with, or that of the current branch's pull request. */
function linkOf(argument: string | undefined): string {
  if (argument === undefined) {
    const own = gh('pr', 'view', '--json', 'url', '--jq', '.url');
    return own.ok ? own.out.trim() : fail(`The current branch has no pull request: ${own.error}`, 2);
  }
  const [, owner, repo, number] = LINK.exec(argument) ?? fail(`Not a link to a pull request: ${argument}. It looks like https://github.com/<owner>/<repo>/pull/<number>.`, 2);
  return `https://github.com/${owner}/${repo}/pull/${number}`;
}

const settledFile = (link: string) => join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'dev-elves', `${LINK.exec(link)?.slice(1, 4).join('-')}.json`);
const settledOf = (link: string) => new Set(existsSync(settledFile(link)) ? (JSON.parse(readFileSync(settledFile(link), 'utf8')) as string[]) : []);
function settle(link: string, ids: string[]) {
  mkdirSync(dirname(settledFile(link)), { recursive: true });
  writeFileSync(settledFile(link), JSON.stringify([...new Set([...settledOf(link), ...ids])]));
}

/** The review bots and how to ask them: the project's settings, when this is its checkout, then the usual ones. */
function knownBots(link: string): Bot[] {
  const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8' }).stdout?.trim() ?? '';
  const [, owner, repo] = LINK.exec(link) ?? [];
  const settings = join(dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir') || '.'), '.archon', 'packs', 'malinindev.dev-elves.yaml');
  const here = git('remote', 'get-url', 'origin').toLowerCase().replace(/\.git$/, '').endsWith(`${owner}/${repo}`.toLowerCase());
  const own = here && existsSync(settings) ? ((Bun.YAML.parse(readFileSync(settings, 'utf8')) as { settings?: { review_bots?: string } } | null)?.settings?.review_bots ?? '') : '';
  const bots = botsOf(own);
  return [...bots, ...botsOf(USUAL_BOTS).filter(usual => !bots.some(bot => plain(bot.login) === plain(usual.login)))];
}

/** The pull request as GitHub has it, or why it cannot be read. */
function look(link: string): { view: View; found: Said; me: string } | string {
  let view: View | undefined;
  // GitHub works out whether a pull request can be merged only once it is asked.
  for (let i = 0; i < 5 && (!view || (view.state === 'OPEN' && view.mergeable === 'UNKNOWN')); i++) {
    if (i) Bun.sleepSync(paced('EW_POLL_MS', 5000));
    const got = gh('pr', 'view', link, '--json', FIELDS);
    if (!got.ok) return got.error;
    view = JSON.parse(got.out) as View;
  }
  const found = said(link);
  const me = gh('api', 'user', '--jq', '.login');
  return view && found && me.ok ? { view, found, me: me.out.trim() } : me.error || 'GitHub did not give the comments of the pull request.';
}

/** Whoever has approved it and not taken that back since. */
function approvers(notes: Note[]): Set<string> {
  const last = new Map<string, string>();
  for (const n of [...notes].sort((a, b) => a.at - b.at)) if (n.state && !['COMMENTED', 'PENDING'].includes(n.state)) last.set(plain(n.author), n.state);
  return new Set([...last].filter(([, state]) => state === 'APPROVED').map(([login]) => login));
}

const shown = (n: Note) => ({ id: n.id, author: n.author, person: n.human, url: n.url, body: n.body.replace(/<!--[\s\S]*?-->/g, '').trim().slice(0, 3000) });

function stateOf(link: string, { view, found, me }: { view: View; found: Said; me: string }) {
  const bots = knownBots(link);
  const settled = settledOf(link);
  const mine = plain(view.author.login) === plain(me);
  const at = view.headRefOid.slice(0, 7);
  const checks = checksOf(view.statusCheckRollup);
  const red = checks.filter(c => c.red).map(c => ({ id: `check:${c.name}@${at}`, name: c.name, url: c.url }));
  const running = checks.filter(c => !c.over).map(c => c.name);
  const conflict = view.mergeable === 'CONFLICTING' ? `conflict@${at}` : '';
  // The last word is this account's: an answer that was left open, or what the user wrote there.
  const threads = found.threads.map(t => ({ id: t.id, path: t.path, line: t.line, waits: t.comments.length === 1 || t.comments.at(-1)?.author !== me, comments: t.comments.map(shown) }));
  // What a bot says over its own threads only sums them up.
  const notes = openNotes(found.notes, mine ? settled : new Set(), mine ? me : '', bots).filter(n => n.human || !n.inline);
  const approved = approvers(found.notes);
  const isApproved = view.reviewDecision ? view.reviewDecision === 'APPROVED' : found.below === null || approved.size > 0;

  const waiting = threads.filter(t => t.waits);
  const work = [
    ...(waiting.length ? [`${waiting.length} open threads wait for an answer`] : []),
    ...(notes.length ? [`${notes.length} comments outside threads are not dealt with`] : []),
    ...red.filter(c => !settled.has(c.id)).map(c => `${c.name} is red`),
    ...(conflict && !settled.has(conflict) ? [`it conflicts with ${view.baseRefName}`] : []),
  ];
  const pending = [
    ...(running.length ? [`checks still run: ${running.join(', ')}`] : []),
    ...(view.mergeable === 'UNKNOWN' ? ['GitHub does not say yet whether it can be merged'] : []),
  ];
  const left = red.map(c => `${c.name} is red, and a pass left it so`);
  const status = ((): [Status, string[]] => {
    if (view.state !== 'OPEN') return ['closed', [view.state.toLowerCase()]];
    if (!mine) return ['theirs', []];
    if (work.length) return ['work', work];
    if (pending.length) return ['wait', pending];
    if (conflict) return ['blocked', [`it conflicts with ${view.baseRefName}, and a pass left it so`]];
    if (view.isDraft) return ['blocked', ['it is a draft', ...left]];
    if (!isApproved) return ['wait', [view.reviewDecision === 'CHANGES_REQUESTED' ? 'a reviewer who asked for changes has not looked again' : 'nobody has approved it yet', ...left]];
    if (left.length) return ['blocked', left];
    if (view.mergeStateStatus === 'BLOCKED') return ['blocked', ['a rule of the base branch still holds it']];
    return ['ready', found.below === null ? [] : [`it stands on #${found.below}, which goes first`]];
  })();

  // Those whose words this pass deals with, or who asked for changes; who approved is left alone.
  const heard = [...waiting.flatMap(t => t.comments), ...notes].map(n => n.author);
  const refused = found.notes.filter(n => n.state === 'CHANGES_REQUESTED').map(n => n.author);
  const again = [...new Set([...heard, ...refused])].filter(login => plain(login) !== plain(me) && !approved.has(plain(login)));
  const people = new Set([...found.notes, ...found.threads.flatMap(t => t.comments)].filter(n => n.human).map(n => n.author));
  const [, owner, repo] = LINK.exec(link) ?? [];
  return {
    status: status[0], why: status[1], url: link, title: view.title, author: view.author.login, mine, draft: view.isDraft, auto_merge: view.autoMergeRequest !== null,
    branch: view.headRefName, commit: view.headRefOid, base: view.baseRefName, from_fork: view.isCrossRepository, stands_on: found.below,
    size: { files: view.changedFiles, lines: view.additions + view.deletions },
    threads, notes: notes.map(shown), red, running, conflict,
    ask_again: mine ? { people: again.filter(login => people.has(login)), bots: bots.filter(bot => again.some(login => plain(login) === plain(bot.login))).map(bot => `GH_REPO=${owner}/${repo} ${bot.command.replaceAll('{number}', String(view.number))}`) } : undefined,
  };
}

function main(args: string[]) {
  const flag = args.findIndex(arg => arg.startsWith('--'));
  const [positional, flags] = flag < 0 ? [args, []] : [args.slice(0, flag), args.slice(flag)];
  if (positional.length > 1 || (flags.length && !['--watch', '--settled'].includes(flags[0] ?? ''))) fail('usage: pr-state.ts [<link>] [--watch | --settled <id>...]', 2);
  const link = linkOf(positional[0]);
  if (flags[0] === '--settled') return settle(link, flags.slice(1));

  const started = Date.now();
  for (let failures = 0; ; ) {
    const got = look(link);
    if (typeof got === 'string') {
      failures += 1;
      if (flags[0] !== '--watch' || failures === 5) fail(`GitHub could not be asked about ${link}: ${got}`);
      Bun.sleepSync(paced('EW_POLL_MS', 60_000));
      continue;
    }
    failures = 0;
    const state = stateOf(link, got);
    if (flags[0] !== '--watch' || state.status !== 'wait' || Date.now() - started + LOOK_MS > WATCH_MS) return console.log(JSON.stringify(state, null, 1));
    Bun.sleepSync(LOOK_MS);
  }
}

main(process.argv.slice(2));

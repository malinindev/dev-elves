#!/usr/bin/env bun
// What a pull request needs now, for /elf-pr, /elf-pr-watch and /elf-review: one JSON, without a model.
//
//   bun pr-state.ts [<link>]                  this pull request, or the one of the current branch
//   bun pr-state.ts <link> --watch [<time>]   looks every 20 minutes and ends once there is something
//                                             to do or to say, when the time is over (`time_over`), or
//                                             after two hours, to be started again. The time is a
//                                             length (4h, the usual one, 90m, 2d) or the moment a look
//                                             printed as `until`
//   bun pr-state.ts <link> --settled <id>...  what a pass is done with, by its `id`: a comment, a red
//                                             check, a conflict (see workflows/.shared/settled.ts)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { paced } from '../../workflows/.shared/pace.ts';
import { type Bot, botsOf, type Check, checksOf, type Note, openNotes, plain, said, type Said, sumsUpThreads, type Thread } from '../../workflows/.shared/pull-request-view.ts';
import { gh } from '../../workflows/.shared/pull-requests.ts';
import { keyOf, LINK, settle, settledOf } from '../../workflows/.shared/settled.ts';

const LOOK_MS = paced('EW_POLL_MS', 20 * 60_000);
/** Below the two hours after which Claude Code stops a command in the background. */
const WATCH_MS = paced('EW_WAIT_MS', 110 * 60_000);
/** How long a watch goes on when nobody says otherwise. */
const USUAL_TIME = '4h';
/** How long after its last change a pull request without checks may still get some. */
const APPEAR_MS = 5 * 60_000;
const FIELDS = 'url,number,title,state,isDraft,author,updatedAt,headRefName,headRefOid,headRepository,baseRefName,isCrossRepository,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,autoMergeRequest,additions,deletions,changedFiles';
/** How the usual review bots are asked for a review; the project's `review_bots` come before these. */
const USUAL_BOTS = `chatgpt-codex-connector[bot]: gh pr comment {number} --body '@codex review'
cursor[bot]: gh pr comment {number} --body 'bugbot run'
copilot-pull-request-reviewer[bot]: gh pr edit {number} --add-reviewer @copilot`;

type View = {
  url: string; number: number; title: string; state: string; isDraft: boolean; author: { login: string }; updatedAt: string; headRefName: string; headRefOid: string; headRepository: { nameWithOwner?: string } | null; baseRefName: string; isCrossRepository: boolean;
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

const isUnknown = (view: View) => [view.mergeable, view.mergeStateStatus].includes('UNKNOWN');

/** The pull request as GitHub has it, or why it cannot be read. */
function look(link: string): { view: View; found: Said; me: string } | string {
  let view: View | undefined;
  // GitHub works out whether a pull request can be merged only once it is asked.
  for (let i = 0; i < 5 && (!view || (view.state === 'OPEN' && isUnknown(view))); i++) {
    if (i) Bun.sleepSync(paced('EW_POLL_MS', 5000));
    const got = gh('pr', 'view', link, '--json', FIELDS);
    if (!got.ok) return got.error;
    view = JSON.parse(got.out) as View;
  }
  const found = said(link);
  if (typeof found === 'string') return found;
  const me = gh('api', 'user', '--jq', '.login');
  return view && me.ok ? { view, found, me: me.out.trim() } : me.error;
}

/** Whose last verdict is this one; a comment after it takes nothing back. */
function verdict(notes: Note[], state: 'APPROVED' | 'CHANGES_REQUESTED'): string[] {
  const last = new Map<string, string>();
  for (const n of [...notes].sort((a, b) => a.at - b.at)) if (n.state && !['COMMENTED', 'PENDING'].includes(n.state)) last.set(n.author, n.state);
  return [...last].filter(([, given]) => given === state).map(([login]) => login);
}

const shown = (n: Note) => ({ id: keyOf(n), author: n.author, person: n.human, url: n.url, body: n.body.replace(/<!--[\s\S]*?-->/g, '').trim() });

function stateOf(link: string, { view, found, me }: { view: View; found: Said; me: string }) {
  const bots = knownBots(link);
  const settled = settledOf(link);
  const mine = plain(view.author.login) === plain(me);
  const at = view.headRefOid.slice(0, 7);
  const checks = checksOf(view.statusCheckRollup);
  const red = checks.filter(c => c.red).map(c => ({ id: `check:${c.name}@${at}`, name: c.name, url: c.url })).map(c => ({ ...c, settled: settled.has(c.id) }));
  const running = checks.filter(c => !c.over).map(c => c.name);
  const conflict = view.mergeable === 'CONFLICTING' ? `conflict@${at}` : '';
  // In the user's own, a thread waits until it is resolved or a pass is done with its last comment; in somebody
  // else's, while the last word is not the user's.
  const waits = ({ comments }: Thread) => {
    const last = comments.at(-1);
    return mine ? !last || !settled.has(keyOf(last)) : last?.author !== me;
  };
  // Of the resolved ones: in the user's own, those a pass had dealt with and somebody went on in, while one resolved
  // by hand is over; in somebody else's, those the user began, for the author may have resolved them.
  const resolved = found.resolved.filter(t => (mine ? t.comments.some(n => settled.has(n.id)) && waits(t) : t.comments[0]?.author === me));
  const thread = (t: Thread, isResolved: boolean) => ({ id: `${t.id}@${t.comments.map(keyOf).at(-1)}`, path: t.path, line: t.line, resolved: isResolved, waits: waits(t), comments: t.comments.map(shown) });
  const threads = [...found.threads.map(t => thread(t, false)), ...resolved.map(t => thread(t, true))];
  const notes = openNotes(found.notes, new Set(), mine ? me : '', bots).filter(n => !sumsUpThreads(n) && !(mine && settled.has(keyOf(n))));
  const approved = verdict(found.notes, 'APPROVED');
  const refused = verdict(found.notes, 'CHANGES_REQUESTED');
  const isApproved = view.reviewDecision ? view.reviewDecision === 'APPROVED' : found.below === null || approved.length > 0;

  const waiting = threads.filter(t => t.waits);
  const work = [
    ...(waiting.length ? [`open threads that wait: ${waiting.length}`] : []),
    ...(notes.length ? [`comments outside threads that wait: ${notes.length}`] : []),
    ...red.filter(c => !c.settled).map(c => `${c.name} is red`),
    ...(conflict && !settled.has(conflict) ? [`it conflicts with ${view.baseRefName}`] : []),
  ];
  const pending = [
    ...(running.length ? [`checks still run: ${running.join(', ')}`] : []),
    ...(!checks.length && Date.now() - Date.parse(view.updatedAt) < APPEAR_MS ? ['no check has started yet, if it has any'] : []),
    ...(isUnknown(view) ? ['GitHub does not say yet whether it can be merged'] : []),
  ];
  const left = [
    ...red.map(c => `${c.name} is red, and a pass left it so`),
    ...(threads.length > waiting.length ? [`threads still open that a pass is done with: ${threads.length - waiting.length}`] : []),
  ];
  const status = ((): [Status, string[]] => {
    if (view.state !== 'OPEN') return ['closed', [view.state.toLowerCase()]];
    if (!mine) return ['theirs', []];
    if (work.length) return ['work', work];
    if (conflict) return ['blocked', [`it conflicts with ${view.baseRefName}, and a pass left it so`]];
    if (pending.length) return ['wait', pending];
    if (view.isDraft) return ['blocked', ['it is a draft', ...left]];
    if (!isApproved) return ['wait', [view.reviewDecision === 'CHANGES_REQUESTED' ? 'a reviewer who asked for changes has not looked again' : 'nobody has approved it yet', ...left]];
    if (left.length) return ['blocked', left];
    // Only now, when nothing else is missing: the base branch moves all the time.
    if (view.mergeStateStatus === 'BEHIND') return ['work', [`it is behind ${view.baseRefName}, which has to be merged in before it can go`]];
    if (view.mergeStateStatus === 'BLOCKED') return ['blocked', ['a rule of the base branch still holds it']];
    return ['ready', found.below === null ? [] : [`it stands on #${found.below}, which goes first`]];
  })();

  // Those whose words this pass deals with, or who asked for changes; who approved is left alone.
  const heard = [...waiting.flatMap(t => t.comments), ...notes].map(n => n.author);
  const again = [...new Set([...heard, ...refused])].filter(login => login !== me && !approved.includes(login));
  const people = new Set([...found.notes, ...found.threads.flatMap(t => t.comments)].filter(n => n.human).map(n => n.author));
  const [, owner, repo] = LINK.exec(link) ?? [];
  return {
    status: status[0], why: status[1], url: link, title: view.title, author: view.author.login, mine, draft: view.isDraft, auto_merge: view.autoMergeRequest !== null,
    branch: view.headRefName, commit: view.headRefOid, base: view.baseRefName, fork: view.isCrossRepository ? (view.headRepository?.nameWithOwner ?? 'deleted') : '', stands_on: found.below,
    size: { files: view.changedFiles, lines: view.additions + view.deletions },
    threads, notes: notes.map(shown), red, running, conflict, asked_for_changes: refused,
    ask_again: mine ? { people: again.filter(login => people.has(login)), bots: bots.filter(bot => again.some(login => plain(login) === plain(bot.login))).map(bot => `GH_REPO=${owner}/${repo} ${bot.command.replaceAll('{number}', String(view.number))}`) } : undefined,
  };
}

/** The moment a watch ends, from a length of time or from that moment itself. */
function endOf(time: string, now: number): number {
  const [, count, unit] = /^(\d+(?:\.\d+)?)\s*(m|h|d)$/.exec(time) ?? [];
  const end = count ? now + Number(count) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[unit as 'm' | 'h' | 'd'] : /^\d{4}-\d\d-\d\dT/.test(time) ? Date.parse(time) : NaN;
  return Number.isNaN(end) ? fail(`Not a time to watch for: ${time}. It looks like 4h, 90m or 2d.`, 2) : end;
}

function main(args: string[]) {
  const flag = args.findIndex(arg => arg.startsWith('--'));
  const [positional, flags] = flag < 0 ? [args, []] : [args.slice(0, flag), args.slice(flag)];
  if (positional.length > 1 || (flags.length && !['--watch', '--settled'].includes(flags[0] ?? '')) || (flags[0] === '--watch' && flags.length > 2)) fail('usage: pr-state.ts [<link>] [--watch [<time>] | --settled <id>...]', 2);
  const started = Date.now();
  const watching = flags[0] === '--watch';
  const end = watching ? endOf(flags[1] ?? USUAL_TIME, started) : started;
  const link = linkOf(positional[0]);
  if (flags[0] === '--settled') return settle(link, flags.slice(1));

  for (let failures = 0; ; ) {
    const got = look(link);
    if (typeof got === 'string') {
      failures += 1;
      if (!watching || failures === 5) fail(`GitHub could not be asked about ${link}: ${got}`);
      Bun.sleepSync(paced('EW_POLL_MS', 60_000));
      continue;
    }
    failures = 0;
    const state = stateOf(link, got);
    if (!watching) return console.log(JSON.stringify(state, null, 1));
    const isOver = Date.now() >= end;
    if (state.status !== 'wait' || isOver || Date.now() - started + LOOK_MS > WATCH_MS) return console.log(JSON.stringify({ until: new Date(end).toISOString(), time_over: isOver, ...state }, null, 1));
    Bun.sleepSync(Math.min(LOOK_MS, Math.max(0, end - Date.now())));
  }
}

main(process.argv.slice(2));

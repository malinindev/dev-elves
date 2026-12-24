// After a push: asks the review bots for a review, then waits for CI and their answers on every
// pull request, an hour at most, without a model. Returns the red checks and how many comments
// wait for an answer; the author reads them all in ship/watch.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { LIMITS } from '../../.shared/flow.ts';
import { type Journal, read, type Red } from '../../.shared/journal.ts';
import { expiredLogin } from '../../.shared/logins.ts';
import { paced } from '../../.shared/pace.ts';
import { gh, published, type Published, SEEN, SEEN_NEXT } from '../../.shared/pull-requests.ts';

type Check = { __typename?: string; name?: string; workflowName?: string; context?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string; startedAt?: string };
type View = { headRefOid: string; mergeable: string; statusCheckRollup: Check[] };
type Note = { id: string; author: string; human: boolean; at: number; body: string; url: string; commit?: string };
type Thread = { id: string; path: string; line: number | null; comments: Note[] };
type Said = { threads: Thread[]; notes: Note[]; requested: string[] };
export type Bot = { login: string; command: string };

const POLL_MS = paced('EW_POLL_MS', 60_000);
/** How long CI and the bots have, and how long a check has to show up at all. */
const WAIT_MS = paced('EW_WAIT_MS', 60 * 60_000);
const APPEAR_MS = Math.min(WAIT_MS, 5 * 60_000);

export const botsOf = (setting: string): Bot[] =>
  setting.split('\n').map(line => /^\s*(\S+?):\s+(.+?)\s*$/.exec(line)).filter(m => m !== null).map(m => ({ login: m[1] ?? '', command: m[2] ?? '' }));
const plain = (login: string) => login.toLowerCase().replace(/\[bot\]$/, '').replace(/^app\//, '');

/** The latest run of each check, and whether it is over and red. */
export function checksOf(rollup: Check[]): { name: string; over: boolean; red: boolean; url: string }[] {
  const latest = new Map<string, Check>();
  for (const check of rollup) {
    // Two workflows may each have a job of one name.
    const name = [check.workflowName, check.name ?? check.context ?? 'a check'].filter(Boolean).join(' / ');
    const before = latest.get(name);
    if (!before || (check.startedAt ?? '') >= (before.startedAt ?? '')) latest.set(name, check);
  }
  return [...latest].map(([name, c]) => {
    const status = c.__typename === 'StatusContext';
    const over = status ? !['PENDING', 'EXPECTED'].includes(c.state ?? '') : c.status === 'COMPLETED';
    const fine = status ? c.state === 'SUCCESS' : ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? '');
    return { name, over, red: over && !fine, url: c.detailsUrl ?? c.targetUrl ?? '' };
  });
}

const QUERY = `query($owner: String!, $repo: String!, $number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
  reviewThreads(last: 100) { nodes { id isResolved path line comments(first: 50) { nodes { id author { login __typename } createdAt body url commit { oid } } } } }
  reviews(last: 50) { nodes { id author { login __typename } createdAt body url commit { oid } } }
  comments(last: 50) { nodes { id author { login __typename } createdAt body url } }
  reviewRequests(last: 50) { nodes { requestedReviewer { ... on Bot { login } ... on User { login } } } } } } }`;
type Raw = { id: string; author: { login: string; __typename: string } | null; createdAt: string; body: string; url: string; commit?: { oid: string } | null };
const note = (raw: Raw): Note => ({ id: raw.id, author: raw.author?.login ?? 'ghost', human: raw.author?.__typename === 'User', at: Date.parse(raw.createdAt), body: raw.body, url: raw.url, commit: raw.commit?.oid });

function said(pr: Published): Said | null {
  const [, owner, repo] = /github\.com\/([^/]+)\/([^/]+)\/pull/.exec(pr.url) ?? [];
  const asked = gh('api', 'graphql', '-f', `query=${QUERY}`, '-F', `owner=${owner}`, '-F', `repo=${repo}`, '-F', `number=${pr.number}`);
  if (!asked.ok) return null;
  const found = JSON.parse(asked.out).data.repository.pullRequest as {
    reviewThreads: { nodes: { id: string; isResolved: boolean; path: string; line: number | null; comments: { nodes: Raw[] } }[] };
    reviews: { nodes: Raw[] }; comments: { nodes: Raw[] }; reviewRequests: { nodes: { requestedReviewer: { login?: string } | null }[] };
  };
  return {
    threads: found.reviewThreads.nodes.filter(t => !t.isResolved).map(t => ({ id: t.id, path: t.path, line: t.line, comments: t.comments.nodes.map(note) })),
    notes: [...found.reviews.nodes, ...found.comments.nodes].map(note),
    requested: found.reviewRequests.nodes.map(n => n.requestedReviewer?.login ?? '').filter(Boolean),
  };
}

/**
 * The top-level comments of known review bots that ask for nothing: a clean verdict of Codex,
 * Bugbot or Copilot, a stale review, a summary of what stands in the threads. A text that is none
 * of these waits for an answer.
 */
const NOTHING_TO_ANSWER = [
  /^Codex Review: Didn.t find any major issues/,
  /^<!-- codex-pull-request-review-summary -->/,
  /^✅ Bugbot reviewed your changes and found no new issues/,
  /^<!-- BUGBOT_REVIEW_STALE -->/,
  /^## PR Summary\s*<!-- CURSOR_SUMMARY -->/,
  /^### 🟢 Approval recommended/,
];
const BOT_MARK = /^<!-- (?:codex-review-receipt:v\d+|BUGBOT_REVIEW|ccr-overview-v\d+) -->\s*/;
const asksNothing = (n: Note) => !n.human && NOTHING_TO_ANSWER.some(text => text.test(n.body.trim().replace(BOT_MARK, '')));

/**
 * What still waits for an answer: an open thread or a top-level comment of a person or a review bot
 * with something not seen on an earlier watch. What the run itself wrote needs none, but a thread
 * a person opened under the run's own GitHub account does.
 */
export function waiting(found: Said, seen: Set<string>, me: string, bots: Bot[]): { threads: Thread[]; notes: Note[] } {
  const reviewer = (n: Note) => n.author !== me && (n.human || bots.some(b => plain(b.login) === plain(n.author)));
  return {
    threads: found.threads.filter(t => t.comments.some((c, i) => !seen.has(c.id) && (i === 0 || c.author !== me))),
    notes: found.notes.filter(n => n.body.trim() && !seen.has(n.id) && reviewer(n) && !asksNothing(n)),
  };
}

type Asked = { number: number; login: string; command: string; since: number };
/** Asks each bot to review each pull request, once per push; says which could not be asked. A watch that goes on asks those again. */
function request(prs: Published[], bots: Bot[], push: number, file: string): { asked: Asked[]; remarks: string[] } {
  const before = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { push: number; asked: Asked[] }) : null;
  const asked = before?.push === push ? before.asked : [];
  const remarks: string[] = [];
  for (const bot of bots) {
    for (const pr of prs.filter(({ number }) => !asked.some(a => a.number === number && a.login === bot.login))) {
      // GitHub's clock may run a little ahead of or behind this machine's.
      const since = Date.now() - 30_000;
      const run = () => Bun.spawnSync(['bash', '-c', bot.command.replaceAll('{number}', String(pr.number))], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
      if (run() || run()) asked.push({ number: pr.number, login: bot.login, command: bot.command, since });
      else remarks.push(`The review bot ${bot.login} could not be asked for a review of ${pr.url}.`);
    }
  }
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify({ push, asked }));
  return { asked, remarks };
}
/** Whether the bot answered: a review of this commit, or a comment since it was asked. */
const answered = (a: Asked, found: Said | null, head: string) =>
  [...(found?.notes ?? []), ...(found?.threads ?? []).flatMap(t => t.comments)].some(n => plain(n.author) === plain(a.login) && (n.commit ? n.commit === head : n.at >= a.since));
/** GitHub accepts the request of a reviewer it then does not add, so one neither asked nor heard from is not waited for. */
const isReviewer = (command: string) => /requested_reviewers|--add-reviewer/.test(command);

const quote = (text: string) => text.trim().split('\n').map(line => `> ${line}`).join('\n');
function told(prs: Published[], red: Red[], open: { pr: Published; threads: Thread[]; notes: Note[] }[]): string {
  const checks = red.map(r => `- ${r.name} on #${r.pr}: ${r.url}`);
  const comments = open.flatMap(({ pr, threads, notes }) => [
    ...threads.map(t => `### Thread \`${t.id}\` on #${pr.number}, ${t.path}${t.line ? `:${t.line}` : ''}\n\n${t.comments.map(c => `${c.author} (${c.url}):\n\n${quote(c.body)}`).join('\n\n')}`),
    ...notes.map(n => `### Comment on #${pr.number} by ${n.author} (${n.url})\n\n${quote(n.body)}`),
  ]);
  return `# After the push\n\nPull requests, bottom first: ${prs.map(pr => `#${pr.number} (\`${pr.head}\`)`).join(', ')}\n\n## Red checks\n\n${checks.join('\n') || 'None.'}\n\n## Comments that wait for an answer\n\n${comments.join('\n\n') || 'None.'}\n`;
}

async function watch(journal: Journal) {
  const prs = published();
  // After the last push that answers comments, nothing a bot says would be answered.
  const bots = botsOf(input('review_bots'));
  const listening = journal.pushes <= LIMITS.pushes;
  const dir = join(process.env.ARTIFACTS_DIR ?? '', 'ship');
  const seen = new Set(existsSync(SEEN()) ? (JSON.parse(readFileSync(SEEN(), 'utf8')) as string[]) : []);
  let me = '';
  const started = Date.now();
  const { asked, remarks } = request(prs, listening ? bots : [], journal.pushes, join(dir, 'asked.json'));
  const hasCi = existsSync('.github/workflows');
  let views: (View | null)[] = [];
  let found: (Said | null)[] = [];
  let silent: Asked[] = [];
  let slow: string[] = [];
  /** No check at all, though the repository has workflows; a conflict keeps them from starting. */
  const noCi = (i: number) => hasCi && views[i] !== null && !views[i]?.statusCheckRollup?.length && views[i]?.mergeable !== 'CONFLICTING';
  let signIn = '';
  for (;;) {
    views = prs.map(pr => {
      const got = gh('pr', 'view', pr.url, '--json', 'headRefOid,mergeable,statusCheckRollup');
      return got.ok ? (JSON.parse(got.out) as View) : null;
    });
    found = prs.map(said);
    me ||= gh('api', 'user', '--jq', '.login').out.trim();
    // Every question of the hour would fail the same way.
    if (views.some(view => !view) || !me) signIn = expiredLogin();
    if (signIn) return emit({ red: [], comments: 0, unsure: [], remarks: [], sign_in: signIn });
    const waited = Date.now() - started;
    slow = prs.flatMap((pr, i) => {
      const checks = checksOf(views[i]?.statusCheckRollup ?? []);
      if (!views[i] || !found[i] || !me || (noCi(i) && waited < APPEAR_MS)) return [`GitHub's answer on #${pr.number}`];
      return checks.filter(c => !c.over).map(c => `${c.name} on #${pr.number}`);
    });
    silent = asked.filter(a => {
      const i = prs.findIndex(pr => pr.number === a.number);
      if (answered(a, found[i] ?? null, views[i]?.headRefOid ?? '')) return false;
      const ignored = isReviewer(a.command) && waited >= APPEAR_MS && !(found[i]?.requested ?? []).some(login => plain(login) === plain(a.login));
      return !ignored;
    });
    if ((!slow.length && !silent.length) || waited >= WAIT_MS) break;
    await Bun.sleep(POLL_MS);
  }
  const red: Red[] = prs.flatMap((pr, i) => [
    ...(views[i]?.mergeable === 'CONFLICTING' ? [{ name: `conflict with ${pr.base}`, pr: pr.number, at: i, url: pr.url }] : []),
    ...checksOf(views[i]?.statusCheckRollup ?? []).filter(c => c.red).map(c => ({ name: c.name, pr: pr.number, at: i, url: c.url })),
  ]);
  const open = prs.map((pr, i) => ({ pr, ...waiting((me && found[i]) || { threads: [], notes: [], requested: [] }, seen, me, bots) }));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'watch.md'), told(prs, red, open));
  // Comments nobody could be given an answer to are not seen yet.
  writeFileSync(SEEN_NEXT(), JSON.stringify([...seen, ...(me ? found : []).flatMap(f => [...(f?.notes ?? []), ...(f?.threads ?? []).flatMap(t => t.comments)].map(n => n.id))]));
  const late = Math.round(WAIT_MS / 60_000);
  const unsure = prs.flatMap((pr, i) => [
    ...(noCi(i) ? [`CI gave no check on #${pr.number}, though the repository has workflows: they may not run for its base branch, ${pr.base}.`] : []),
    ...(found[i] && me ? [] : [`GitHub did not give the comments of #${pr.number}, so none of them was answered.`]),
  ]);
  if (slow.length) unsure.push(`CI did not finish within ${late} minutes of push ${journal.pushes}: ${slow.join(', ')}.`);
  if (silent.length) remarks.push(`These review bots did not answer within ${late} minutes of push ${journal.pushes}: ${silent.map(a => `${a.login} on #${a.number}`).join(', ')}.`);
  emit({ red, comments: open.reduce((n, o) => n + o.threads.length + o.notes.length, 0), unsure, remarks, sign_in: '' });
}

if (import.meta.main) await watch(read());

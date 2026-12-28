// What GitHub shows of a pull request: its checks, and what people and bots said about it. Read by
// the watch of an Engineering run (engineer-deliver/scripts/watch.ts) and by /elf-pr and /elf-pr-watch
// (skills/_shared/pr-state.ts).
import { gh } from './pull-requests.ts';

export type Check = { __typename?: string; name?: string; workflowName?: string; context?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string; startedAt?: string };
export type Note = { id: string; author: string; human: boolean; at: number; body: string; url: string; commit?: string; /** Of a review: APPROVED, CHANGES_REQUESTED, COMMENTED. */ state?: string; /** Of a review: how many threads it began. */ inline?: number };
export type Thread = { id: string; path: string; line: number | null; comments: Note[] };
/** `threads` are the open ones, `notes` the reviews and the comments outside threads, `below` the open pull request this one stands on. */
export type Said = { threads: Thread[]; notes: Note[]; requested: string[]; below: number | null };
export type Bot = { login: string; command: string };

/** The bots of the setting `review_bots`: `<login>: <command>`, one in a line. */
export const botsOf = (setting: string): Bot[] =>
  setting.split('\n').map(line => /^\s*(\S+?):\s+(.+?)\s*$/.exec(line)).filter(m => m !== null).map(m => ({ login: m[1] ?? '', command: m[2] ?? '' }));
/** A login the way every part of GitHub's API can be compared: an app is `x`, `x[bot]` or `app/x`. */
export const plain = (login: string) => login.toLowerCase().replace(/\[bot\]$/, '').replace(/^app\//, '');

const runOf = (check: Check) => Number(/\/actions\/runs\/(\d+)/.exec(check.detailsUrl ?? '')?.[1] ?? 0);
/** Without what a later run of the same workflow cancelled: a job of a matrix cancelled before it began has a name no later run repeats, and would stay red for ever. */
function withoutReplaced(rollup: Check[]): Check[] {
  const newest = new Map<string, number>();
  for (const check of rollup) if (check.workflowName) newest.set(check.workflowName, Math.max(runOf(check), newest.get(check.workflowName) ?? 0));
  return rollup.filter(check => check.conclusion !== 'CANCELLED' || runOf(check) >= (newest.get(check.workflowName ?? '') ?? 0));
}

/** The latest run of each check, and whether it is over and red. */
export function checksOf(rollup: Check[]): { name: string; over: boolean; red: boolean; url: string }[] {
  const latest = new Map<string, Check>();
  for (const check of withoutReplaced(rollup)) {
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
  reviews(last: 50) { nodes { id state author { login __typename } createdAt body url commit { oid } comments { totalCount } } }
  comments(last: 50) { nodes { id author { login __typename } createdAt body url } }
  reviewRequests(last: 50) { nodes { requestedReviewer { ... on Bot { login } ... on User { login } } } }
  baseRef { associatedPullRequests(states: OPEN, first: 1) { nodes { number } } } } } }`;
type Raw = { id: string; author: { login: string; __typename: string } | null; createdAt: string; body: string; url: string; commit?: { oid: string } | null; state?: string; comments?: { totalCount: number } };
const note = (raw: Raw): Note => ({ id: raw.id, author: raw.author?.login ?? 'ghost', human: raw.author?.__typename === 'User', at: Date.parse(raw.createdAt), body: raw.body, url: raw.url, commit: raw.commit?.oid, state: raw.state, inline: raw.comments?.totalCount });

/** What was said about the pull request at this address, or null when GitHub does not answer. */
export function said(url: string): Said | null {
  const [, owner, repo, number] = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url) ?? [];
  const asked = gh('api', 'graphql', '-f', `query=${QUERY}`, '-F', `owner=${owner}`, '-F', `repo=${repo}`, '-F', `number=${number}`);
  if (!asked.ok) return null;
  const found = JSON.parse(asked.out).data.repository.pullRequest as {
    reviewThreads: { nodes: { id: string; isResolved: boolean; path: string; line: number | null; comments: { nodes: Raw[] } }[] };
    reviews: { nodes: Raw[] }; comments: { nodes: Raw[] }; reviewRequests: { nodes: { requestedReviewer: { login?: string } | null }[] };
    baseRef?: { associatedPullRequests: { nodes: { number: number }[] } } | null;
  };
  return {
    threads: found.reviewThreads.nodes.filter(t => !t.isResolved).map(t => ({ id: t.id, path: t.path, line: t.line, comments: t.comments.nodes.map(note) })),
    notes: [...found.reviews.nodes, ...found.comments.nodes].map(note),
    requested: found.reviewRequests.nodes.map(n => n.requestedReviewer?.login ?? '').filter(Boolean),
    below: found.baseRef?.associatedPullRequests.nodes[0]?.number ?? null,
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

/** The reviews and comments outside threads that wait for an answer: a person's or a review bot's, not `seen` yet, that ask for something. */
export const openNotes = (notes: Note[], seen: Set<string>, me: string, bots: Bot[]) =>
  notes.filter(n => n.body.trim() && !seen.has(n.id) && n.author !== me && (n.human || bots.some(b => plain(b.login) === plain(n.author))) && !asksNothing(n));

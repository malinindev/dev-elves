// What GitHub shows of a pull request: its checks, and what people and bots said about it. Read by
// the watch of an Engineering run (engineer-deliver/scripts/watch.ts) and by /elf-pr and /elf-pr-watch
// (skills/_shared/pr-state.ts).
import { gh } from './pull-requests.ts';

export type Check = { __typename?: string; name?: string; workflowName?: string; context?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string; startedAt?: string };
export type Note = { id: string; author: string; human: boolean; at: number; body: string; url: string; commit?: string; /** Of a review: APPROVED, CHANGES_REQUESTED, COMMENTED. */ state?: string; /** Of a review: how many threads it began. */ inline?: number; /** When it was last edited. */ edited?: string };
export type Thread = { id: string; path: string; line: number | null; comments: Note[] };
/** `threads` are the open ones, `resolved` the others, `notes` the reviews and the comments outside threads, `below` the open pull request this one stands on. */
export type Said = { threads: Thread[]; resolved: Thread[]; notes: Note[]; requested: string[]; below: number | null };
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

const AUTHOR = 'author { login __typename }';
/** Each read page by page: every answer in a thread is a review of its own, so there are many. */
const PARTS = {
  reviewThreads: `isResolved id path line comments(last: 100) { nodes { id ${AUTHOR} createdAt lastEditedAt body url commit { oid } } }`,
  reviews: `id state ${AUTHOR} createdAt lastEditedAt body url commit { oid } comments { totalCount }`,
  comments: `id ${AUTHOR} createdAt lastEditedAt body url`,
};
const REST = 'reviewRequests(last: 50) { nodes { requestedReviewer { ... on Bot { login } ... on User { login } } } } baseRefName baseRef { associatedPullRequests(states: OPEN, first: 1) { nodes { number } } }';
const queryOf = (part: keyof typeof PARTS) => `query($owner: String!, $repo: String!, $number: Int!, $endCursor: String) { repository(owner: $owner, name: $repo) { defaultBranchRef { name } pullRequest(number: $number) { ${part === 'comments' ? REST : ''}
  ${part}(first: 100, after: $endCursor) { nodes { ${PARTS[part]} } pageInfo { hasNextPage endCursor } } } } }`;
type Raw = { id: string; author: { login: string; __typename: string } | null; createdAt: string; lastEditedAt?: string | null; body: string; url: string; commit?: { oid: string } | null; state?: string; comments?: { totalCount: number } };
type RawThread = { id: string; isResolved: boolean; path: string; line: number | null; comments: { nodes: Raw[] } };
type Page = { data: { repository: { defaultBranchRef?: { name: string } | null; pullRequest: {
  reviewThreads?: { nodes: RawThread[] }; reviews?: { nodes: Raw[] }; comments?: { nodes: Raw[] }; reviewRequests?: { nodes: { requestedReviewer: { login?: string } | null }[] };
  baseRefName?: string; baseRef?: { associatedPullRequests: { nodes: { number: number }[] } } | null;
} } } };
const note = (raw: Raw): Note => ({ id: raw.id, author: raw.author?.login ?? 'ghost', human: raw.author?.__typename === 'User', at: Date.parse(raw.createdAt), body: raw.body, url: raw.url, commit: raw.commit?.oid, state: raw.state, inline: raw.comments?.totalCount, edited: raw.lastEditedAt ?? undefined });

/** A branch that outlives its pull requests: an open one from it, such as a release, makes no stack. */
const LONG_LIVED = /^(?:main|master|trunk|dev|develop|development|next|stag(?:e|ing)|prod|production|release(?:[/-].*)?)$/;

/** What was said about the pull request at this address, or why GitHub does not tell. */
export function said(url: string): Said | string {
  const [, owner, repo, number] = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url) ?? [];
  const pages: Record<string, Page[]> = {};
  for (const part of ['reviewThreads', 'reviews', 'comments'] as const) {
    const asked = gh('api', 'graphql', '--paginate', '--slurp', '-f', `query=${queryOf(part)}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${number}`);
    if (!asked.ok) return asked.error || 'GitHub did not give the comments of the pull request.';
    pages[part] = JSON.parse(asked.out) as Page[];
  }
  const found = (part: string) => (pages[part] ?? []).map(page => page.data.repository.pullRequest);
  const first = pages.comments?.[0]?.data.repository;
  const base = first?.pullRequest.baseRefName ?? '';
  const threads = (isResolved: boolean) =>
    found('reviewThreads').flatMap(pr => pr.reviewThreads?.nodes ?? []).filter(t => t.isResolved === isResolved).map(t => ({ id: t.id, path: t.path, line: t.line, comments: t.comments.nodes.map(note) }));
  return {
    threads: threads(false),
    resolved: threads(true),
    notes: [...found('reviews').flatMap(pr => pr.reviews?.nodes ?? []), ...found('comments').flatMap(pr => pr.comments?.nodes ?? [])].map(note),
    requested: (first?.pullRequest.reviewRequests?.nodes ?? []).map(n => n.requestedReviewer?.login ?? '').filter(Boolean),
    below: base === first?.defaultBranchRef?.name || LONG_LIVED.test(base) ? null : (first?.pullRequest.baseRef?.associatedPullRequests.nodes[0]?.number ?? null),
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
const bare = (n: Note) => n.body.trim().replace(BOT_MARK, '');
const asksNothing = (n: Note) => !n.human && NOTHING_TO_ANSWER.some(text => text.test(bare(n)));

const SUMMARY = [/^### 💡 Codex Review\s+Here are some automated review suggestions/, /^Cursor Bugbot has reviewed your changes/];
/** Whether this is a known bot's covering note over the threads it began, which say it all. */
export const sumsUpThreads = (n: Note) => !n.human && Boolean(n.inline) && SUMMARY.some(text => text.test(bare(n)));

/** The reviews and comments outside threads that wait for an answer: a person's or a review bot's, not `seen` yet, that ask for something. */
export const openNotes = (notes: Note[], seen: Set<string>, me: string, bots: Bot[]) =>
  notes.filter(n => n.body.trim() && !seen.has(n.id) && n.author !== me && (n.human || bots.some(b => plain(b.login) === plain(n.author))) && !asksNothing(n));

#!/usr/bin/env bun
// Answers a comment of a pull request, and only with a short answer to the point:
//
//   bun reply.ts <thread id> '<answer>'            answer in the thread and resolve it
//   bun reply.ts <thread id> '<answer>' --open     answer and leave it open: a person has to decide
//   bun reply.ts <thread id>                       resolve it without a word
//   bun reply.ts <pull request link> '<answer>'    answer a comment that is in no thread
//
// An answer that breaks a rule is not sent; what is wrong with it is printed instead. The rules are
// in comments.md, beside this file. A thread id as pr-state.ts prints it, `<thread>@<its last comment>`,
// says what was read: when there is more in the thread by now, nothing is sent and that is printed.
import { spawnSync } from 'node:child_process';
import { keyOf, LINK, settle } from './settled.ts';

export const MAX_LENGTH = 120;

type Rule = [RegExp, string];
/** Checked in the whole answer. */
const ANYWHERE: Rule[] = [
  [/\n/, 'more than one line'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i, 'a commit hash: say what changed'],
  [/https?:\/\/|(?:^|\s)#\d+\b/, 'a link or a number of a pull request'],
];
/** Checked outside backticks alone: code has its own punctuation. */
const IN_PROSE: Rule[] = [
  [/[—–]/, 'a long dash: use a comma'],
  [/:\s/, 'a colon: say it as one phrase'],
  [/;|[.!?]\s+\S/, 'more than one sentence'],
  [/^\s*>/, 'a quote of the comment'],
  [/\b(?:thanks|thank you|good catch|nice catch|great (?:point|catch)|good point|you(?:'|’)?re right|you are right|sorry|apologi[sz]e)\b|\p{Extended_Pictographic}/iu, 'politeness: give the answer alone'],
];

/** What is wrong with an answer. */
export function problemsOf(answer: string): string[] {
  const text = answer.trim();
  if (!text) return ['empty'];
  const broken = (rules: Rule[], where: string) => rules.filter(([rule]) => rule.test(where)).map(([, why]) => why);
  return [...(text.length > MAX_LENGTH ? [`${text.length} characters, the limit is ${MAX_LENGTH}`] : []), ...broken(ANYWHERE, text), ...broken(IN_PROSE, text.replace(/`[^`\n]+`/g, 'code'))];
}

const ANSWER = 'answer: addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } }';
const mark = (open: boolean) => `marked: ${open ? 'unresolveReviewThread' : 'resolveReviewThread'}(input: { threadId: $id }) { thread { pullRequest { url } comments(last: 1) { nodes { id edited: lastEditedAt } } } }`;
type Comment = { id: string; edited: string | null; body: string; author: { login: string } | null };
type Marked = { data: { marked: { thread: { pullRequest: { url: string }; comments: { nodes: Comment[] } } } } };

const run = (call: string[]) => {
  const done = spawnSync('gh', call, { encoding: 'utf8', timeout: 60_000 });
  return { ok: done.status === 0, out: done.stdout ?? '', error: (done.stderr || done.error?.message || done.stdout || '').trim() };
};

/** What stands in the thread after the comment that was read last, or why that cannot be told. */
function unread(thread: string, seen: string): Comment[] | string {
  const asked = run(['api', 'graphql', '-f', 'query=query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread { comments(last: 20) { nodes { id edited: lastEditedAt body author { login } } } } } }', '-f', `id=${thread}`]);
  if (!asked.ok) return asked.error;
  const comments = (JSON.parse(asked.out) as { data: { node: { comments: { nodes: Comment[] } } } }).data.node.comments.nodes;
  return comments.slice(comments.findIndex(comment => keyOf(comment) === seen) + 1);
}

/** The one call of gh that does it. */
function callFor(where: string, body: string | undefined, open: boolean): string[] {
  if (body === undefined) return ['api', 'graphql', '-f', `query=mutation($id: ID!) { ${mark(false)} }`, '-f', `id=${where}`];
  if (LINK.test(where)) return ['pr', 'comment', where, '--body', body];
  return ['api', 'graphql', '-f', `query=mutation($id: ID!, $body: String!) { ${ANSWER} ${mark(open)} }`, '-f', `id=${where}`, '-f', `body=${body}`];
}

function refuse(why: string, code = 1): number {
  console.error(why);
  return code;
}

function main(args: string[]): number {
  const open = args.includes('--open');
  const [place, answer, ...more] = args.filter(arg => arg !== '--open');
  const [, where, seen] = /^(PRRT_[^@]+)@(.+)$/.exec(place ?? '') ?? [, place];
  if (!where || more.length || answer?.startsWith('--') || (answer === undefined && (open || LINK.test(where)))) {
    return refuse("usage: reply.ts <thread id> ['<answer>' [--open]] | reply.ts <pull request link> '<answer>'", 2);
  }
  const problems = answer === undefined ? [] : problemsOf(answer);
  if (problems.length) return refuse(`Not sent, write it shorter: ${problems.join('; ')}.`);
  // A full stop at the end of one phrase is nothing to refuse it for.
  const body = answer?.trim().replace(/\.$/, '');

  const late = seen ? unread(where, seen) : [];
  if (typeof late === 'string') return refuse(`Not sent, GitHub does not show the thread: ${late}`);
  const last = late.at(-1);
  if (last) {
    const written = late.map(comment => `${comment.author?.login ?? 'ghost'}: ${comment.body}`).join('\n\n');
    return refuse(`Not sent, there is more in the thread than you read. Judge it again, then answer it as ${where}@${keyOf(last)}:\n\n${written}`);
  }
  // Sent once: after a lost connection the answer may be there already.
  const sent = run(callFor(where, body, open));
  if (!sent.ok) return refuse(`GitHub did not confirm it, look at the thread before you send it again: ${sent.error}`);
  if (!LINK.test(where)) {
    // Up to here the thread is dealt with. GitHub keeps it resolved when somebody writes in it again, so
    // this is how a later look tells that they did.
    const { thread } = (JSON.parse(sent.out) as Marked).data.marked;
    settle(thread.pullRequest.url, thread.comments.nodes.flatMap(comment => [comment.id, keyOf(comment)]));
  }
  console.log([body === undefined ? 'Resolved' : `Sent: ${body}`, body !== undefined && !LINK.test(where) ? (open ? 'left open' : 'resolved') : ''].filter(Boolean).join(', '));
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

#!/usr/bin/env bun
// Answers a comment of a pull request, and only with a short answer to the point:
//
//   bun reply.ts <thread id> '<answer>'            answer in the thread and resolve it
//   bun reply.ts <thread id> '<answer>' --open     answer and leave it open: a person has to decide
//   bun reply.ts <thread id>                       resolve it without a word
//   bun reply.ts <pull request link> '<answer>'    answer a comment that is in no thread
//
// An answer that breaks a rule is not sent; what is wrong with it is printed instead. The rules are
// in comments.md, beside this file.
import { spawnSync } from 'node:child_process';
import { LINK, settle } from './settled.ts';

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
const mark = (open: boolean) => `marked: ${open ? 'unresolveReviewThread' : 'resolveReviewThread'}(input: { threadId: $id }) { thread { pullRequest { url } comments(last: 1) { nodes { id } } } }`;
type Marked = { data: { marked: { thread: { pullRequest: { url: string }; comments: { nodes: { id: string }[] } } } } };

/** The one call of gh that does it. */
function callFor(where: string, body: string | undefined, open: boolean): string[] {
  if (body === undefined) return ['api', 'graphql', '-f', `query=mutation($id: ID!) { ${mark(false)} }`, '-f', `id=${where}`];
  if (LINK.test(where)) return ['pr', 'comment', where, '--body', body];
  return ['api', 'graphql', '-f', `query=mutation($id: ID!, $body: String!) { ${ANSWER} ${mark(open)} }`, '-f', `id=${where}`, '-f', `body=${body}`];
}

function main(args: string[]): number {
  const open = args.includes('--open');
  const [where, answer, ...more] = args.filter(arg => arg !== '--open');
  if (!where || more.length || answer?.startsWith('--') || (answer === undefined && (open || LINK.test(where)))) {
    console.error("usage: reply.ts <thread id> ['<answer>' [--open]] | reply.ts <pull request link> '<answer>'");
    return 2;
  }
  const problems = answer === undefined ? [] : problemsOf(answer);
  if (problems.length) {
    console.error(`Not sent, write it shorter: ${problems.join('; ')}.`);
    return 1;
  }
  // A full stop at the end of one phrase is nothing to refuse it for.
  const body = answer?.trim().replace(/\.$/, '');
  // Sent once: after a lost connection the answer may be there already.
  const sent = spawnSync('gh', callFor(where, body, open), { encoding: 'utf8', timeout: 60_000 });
  if (sent.status !== 0) {
    console.error(`GitHub did not confirm it, look at the thread before you send it again: ${(sent.stderr || sent.error?.message || sent.stdout || '').trim()}`);
    return 1;
  }
  if (!LINK.test(where)) {
    // Up to here the thread is dealt with. GitHub keeps it resolved when somebody writes in it again, so
    // this is how a later look tells that they did.
    const { thread } = (JSON.parse(sent.stdout) as Marked).data.marked;
    settle(thread.pullRequest.url, thread.comments.nodes.map(comment => comment.id));
  }
  console.log([body === undefined ? 'Resolved' : `Sent: ${body}`, body !== undefined && !LINK.test(where) ? (open ? 'left open' : 'resolved') : ''].filter(Boolean).join(', '));
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

#!/usr/bin/env bun
// Answers a comment of a pull request, and only with a short answer to the point:
//
//   bun reply.ts <thread id> '<answer>'            answer in the thread and resolve it
//   bun reply.ts <thread id> '<answer>' --open     answer and leave it open: a person has to decide
//   bun reply.ts <pull request link> '<answer>'    answer a comment that is in no thread
//
// An answer that breaks a rule is not sent; what is wrong with it is printed instead. The rules are
// in comments.md, beside this file.
import { spawnSync } from 'node:child_process';

export const MAX_LENGTH = 120;

const RULES: [RegExp, string][] = [
  [/\n/, 'more than one line'],
  [/[—–]/, 'a long dash: use a comma'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i, 'a commit hash: say what changed'],
  [/https?:\/\/|(?:^|\s)#\d+\b/, 'a link or a number of a pull request'],
  [/:\s/, 'a colon: say it as one phrase'],
  [/;|[.!?]\s+\S/, 'more than one sentence'],
  [/^\s*>/, 'a quote of the comment'],
  [/\b(?:thanks|thank you|good catch|nice catch|great (?:point|catch)|good point|you(?:'|’)?re right|you are right|sorry|apologi[sz]e)\b|\p{Extended_Pictographic}/iu, 'politeness: give the answer alone'],
];

/** What is wrong with an answer; code in backticks is not read as prose. */
export function problemsOf(answer: string): string[] {
  const text = answer.trim();
  if (!text) return ['empty'];
  const prose = text.replace(/`[^`\n]+`/g, 'code');
  return [...(text.length > MAX_LENGTH ? [`${text.length} characters, the limit is ${MAX_LENGTH}`] : []), ...RULES.filter(([rule]) => rule.test(prose)).map(([, why]) => why)];
}

const RESOLVE = 'resolved: resolveReviewThread(input: { threadId: $id }) { thread { isResolved } }';
const answerIn = (open: boolean) => `mutation($id: ID!, $body: String!) { answer: addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { url } } ${open ? '' : RESOLVE} }`;

function main(args: string[]): number {
  const [where, answer, ...flags] = args;
  if (!where || answer === undefined || flags.some(flag => flag !== '--open')) {
    console.error("usage: reply.ts <thread id | pull request link> '<answer>' [--open]");
    return 2;
  }
  const problems = problemsOf(answer);
  if (problems.length) {
    console.error(`Not sent, write it shorter: ${problems.join('; ')}.`);
    return 1;
  }
  // A full stop at the end of one phrase is nothing to refuse it for.
  const body = answer.trim().replace(/\.$/, '');
  const call = /^https?:/.test(where) ? ['pr', 'comment', where, '--body', body] : ['api', 'graphql', '-f', `query=${answerIn(flags.includes('--open'))}`, '-f', `id=${where}`, '-f', `body=${body}`];
  // Sent once: after a lost connection the answer may be there already.
  const sent = spawnSync('gh', call, { encoding: 'utf8', timeout: 60_000 });
  if (sent.status !== 0) {
    console.error(`GitHub did not confirm it, look at the thread before you send it again: ${(sent.stderr || sent.error?.message || sent.stdout || '').trim()}`);
    return 1;
  }
  console.log(`Sent${call[0] === 'api' && !flags.length ? ', resolved' : ''}: ${body}`);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

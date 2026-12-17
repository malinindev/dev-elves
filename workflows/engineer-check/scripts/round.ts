// Decides what the validation-and-delivery loop does next. The count and the published pull
// requests carry over from the previous round's own output, not from a file an agent can edit.
// done: validated, delivered, nothing moved since; fix / revalidate: another round;
// blocked: a person must act, or the rounds ran out. rounds.jsonl is a log for people only.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Verdict = { decision: string; findings: string; summary: string };
type Fixed = { status: string; blocker: string } | null;
type Shipped = { status: string; pr_urls: string[]; moved: boolean; note: string } | null;
type Previous = { round: number; pr_urls: string[] } | null;

const parse = <T>(text: string): T => (text && text !== 'null' ? JSON.parse(text) : null) as T;
const verdict = parse<Verdict>(input('verdict'));
const fixed = parse<Fixed>(input('fixed'));
const shipped = parse<Shipped>(input('shipped'));
const previous = parse<Previous>(input('previous'));
const round = (previous?.round ?? 0) + 1;
const prUrls = shipped?.pr_urls.length ? shipped.pr_urls : (previous?.pr_urls ?? []);
const limit = Number(input('check_rounds')) || 3;

let next = verdict.decision;
let reason = verdict.summary;
if (fixed?.status === 'blocked') {
  [next, reason] = ['blocked', `The fix could not go on: ${fixed.blocker}`];
} else if (verdict.decision === 'accept') {
  if (!shipped || shipped.status === 'failed') [next, reason] = ['blocked', `Delivery failed. ${shipped?.note ?? ''}`.trim()];
  else if (shipped.status === 'needs-human') [next, reason] = ['blocked', `The pull requests need a person: ${shipped.note}`];
  else if (shipped.moved) [next, reason] = ['revalidate', `The code changed after validation; validating again. ${shipped.note}`.trim()];
  else [next, reason] = ['done', [verdict.summary, shipped.note].filter(Boolean).join('\n')];
}
if ((next === 'fix' || next === 'revalidate') && round >= limit) {
  [next, reason] = ['blocked', `Validation did not converge in ${limit} rounds. Last: ${reason}`];
}

const log = join(process.env.ARTIFACTS_DIR ?? '', 'check');
mkdirSync(log, { recursive: true });
appendFileSync(join(log, 'rounds.jsonl'), `${JSON.stringify({ round, next, reason, findings: verdict.findings, pr_urls: prUrls })}\n`);
emit({ next, reason, findings: verdict.findings, round, pr_urls: prUrls });

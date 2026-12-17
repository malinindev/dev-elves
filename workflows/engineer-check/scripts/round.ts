// Decides what the validation-and-delivery loop does next, and keeps the round log.
// done: validated, delivered and nothing moved since; fix / revalidate: another round;
// blocked: a person must act, or the rounds ran out.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Verdict = { decision: string; findings: string; summary: string };
type Shipped = { status: string; pr_urls: string[]; moved: boolean; note: string } | null;

const log = join(process.env.ARTIFACTS_DIR ?? '', 'check', 'rounds.jsonl');
const round = (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0) + 1;
const verdict = JSON.parse(input('verdict')) as Verdict;
const shipText = input('shipped');
const shipped = (shipText && shipText !== 'null' ? JSON.parse(shipText) : null) as Shipped;
const limit = Number(input('check_rounds')) || 3;

let next = verdict.decision;
let reason = verdict.summary;
if (verdict.decision === 'accept') {
  if (!shipped || shipped.status === 'failed') [next, reason] = ['blocked', `Delivery failed. ${shipped?.note ?? ''}`];
  else if (shipped.status === 'needs-human') [next, reason] = ['blocked', `Pull requests need a person: ${shipped.note}`];
  else if (shipped.moved) [next, reason] = ['revalidate', 'The code changed after validation (CI fixes, review fixes or learnings); validating again.'];
  else next = 'done';
}
if ((next === 'fix' || next === 'revalidate') && round >= limit) {
  reason = `Validation did not converge in ${limit} rounds. Last: ${reason}`;
  next = 'blocked';
}

appendFileSync(log, `${JSON.stringify({ round, next, reason, findings: verdict.findings, pr_urls: shipped?.pr_urls ?? [] })}\n`);
emit({ next, reason, findings: verdict.findings, round, pr_urls: shipped?.pr_urls ?? [] });

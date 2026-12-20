// After each attempt of the fixer at what validation found: its moves are kept for placing, what it
// left uncommitted goes, and the recorded tests of the scenarios that failed are replayed without a
// model. The loop ends when they all pass after a complete fix, when the fixer finds a finding no
// change can settle (`blocked`, agreed with Codex), or after MAX_ATTEMPTS attempts; what stays
// failing becomes an open remark once the loop is over.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { addMoves, discardTo, head, type Move, read, write } from '../../.shared/build-state.ts';
import { FAILING_FILE, type Recorded, replay } from '../../.shared/qa-replay.ts';
import { QA_DIR } from '../../.shared/qa-app.ts';

const MAX_ATTEMPTS = 5;
type Fixed = { status: 'complete' | 'blocked' | 'failed'; summary: string; unfixed: string[]; moves: Move[] } | null;

const text = input('fixed');
const fixed: Fixed = text && text !== 'null' ? JSON.parse(text) : null;
const counter = join(process.env.ARTIFACTS_DIR ?? '', 'check', 'fix-attempts');
const attempt = (existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0) + 1;
writeFileSync(counter, String(attempt));
// The last attempt's answer, which the step after the loop reads.
writeFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'check', 'fix-last.json'), JSON.stringify(fixed));

const state = read();
addMoves(state, fixed?.moves ?? []);
write(state);
// Commits stay (each passed the commit checks); what an attempt left uncommitted does not.
discardTo(head());

const failing = existsSync(FAILING_FILE()) ? (JSON.parse(readFileSync(FAILING_FILE(), 'utf8')) as Recorded[]) : [];
const { replayed, error } = await replay(failing);
const still = error ? failing : replayed.filter(r => !r.passed);
writeFileSync(FAILING_FILE(), JSON.stringify(still, null, 2));
const lines = error ? [error] : replayed.map(r => `- ${r.id} (${r.device}), \`${r.test}\`: ${r.passed ? 'passes' : `fails: ${r.error}`}`);
writeFileSync(join(QA_DIR(), 'replay.md'), `# Replay after fix attempt ${attempt}\n\n${lines.join('\n') || 'No recorded test to replay.'}\n`);

const done = fixed?.status === 'blocked' || (fixed?.status === 'complete' && still.length === 0) || attempt >= MAX_ATTEMPTS;
emit({ done, failing: still.length, attempt });

// What the pack does around a code or plan review. The author asks revmux itself for "fix until
// clean" and runs every round (its skill holds the rules); the pack prepares what revmux reads and,
// when the review is over, reads the last round's own files. Rounds lie in
// `$ARTIFACTS_DIR/revmux/tasks/<task>/<round>/`, a folder each: `findings.json` once it is over.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type ReviewEnd, unanswered } from './flow.ts';

type Finding = { id: string; file?: string; line?: number; severity: string; title: string; body?: string; fix?: string; verdict?: string };
type Round = { name: string; report: Report | null };
type Report = { sources?: { expected?: number; reported?: number; degraded?: string[] }; findings?: Finding[]; open_questions?: unknown[] };

const root = (artifacts: string) => join(artifacts, 'revmux');
/** The archive of the rounds, and the review rules: the roots of every revmux call of a run. */
export const tasksDir = (artifacts = process.env.ARTIFACTS_DIR ?? '') => join(root(artifacts), 'tasks');
export const configDir = (artifacts = process.env.ARTIFACTS_DIR ?? '') => join(root(artifacts), 'config');
/** The archive's name of the review of a pull request, by its place in the stack. */
export const reviewTask = (at: number) => `pr-${at + 1}`;
export const PLAN_TASK = 'plan';

/**
 * Lays out the review rules: the project's `.revmux/` as of the commit the run started on, so a
 * change cannot rewrite the rules it is reviewed by, with the pack's own profiles on top.
 */
export function prepareReviewRules(base: string, artifacts = process.env.ARTIFACTS_DIR ?? '', cwd = process.cwd()) {
  const dir = configDir(artifacts);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  mkdirSync(tasksDir(artifacts), { recursive: true });
  const listed = spawnSync('git', ['ls-tree', '-d', base, '.revmux'], { cwd, encoding: 'utf8' });
  // Only a listing that ran says whether the project has rules; a failed one must not mean "none".
  if (listed.error || listed.status !== 0) throw new Error(`git ls-tree ${base} failed: ${listed.error?.message ?? listed.stderr.trim()}`);
  if (listed.stdout.trim()) {
    const archive = execFileSync('git', ['archive', '--format=tar', base, '.revmux'], { cwd, maxBuffer: 64 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', dir, '--strip-components=1'], { input: archive });
  }
  cpSync(join(import.meta.dir, 'revmux'), dir, { recursive: true });
  // Archon keeps the pack read-only, and so would be the copy: a step done again, or the run after this one, replaces it.
  execFileSync('chmod', ['-R', 'u+w', dir]);
}

/** The rounds of a review in the order they began. */
function rounds(task: string, artifacts: string): Round[] {
  const dir = join(tasksDir(artifacts), task);
  if (!existsSync(dir)) return [];
  const began = (round: string) => { const input = join(round, 'input'); return statSync(existsSync(input) ? input : round).mtimeMs; };
  const all = readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(dir, e.name));
  return all.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }) || began(a) - began(b)).map(round => ({ name: basename(round), report: reportOf(round) }));
}

function reportOf(round: string): Report | null {
  const file = join(round, 'findings.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Report;
  } catch {
    // Cut off while it was written: no verdict, like a round that never ended.
    return null;
  }
}

/** Why a round is no verdict, or '' when every reviewer reported. */
function incomplete(report: Report | null): string {
  if (!report) return 'the round ended without a report';
  const { expected = -1, reported = 0, degraded = [] } = report.sources ?? {};
  const why = [
    ...(reported !== expected ? [`${reported} of ${expected < 0 ? '?' : expected} reviewers reported`] : []),
    ...(degraded.length ? [`degraded: ${degraded.join(', ')}`] : []),
  ];
  return why.join('; ');
}

const gates = (f: Finding) => f.severity === 'critical' || f.severity === 'major';
/** A document the reviewers got is named by its own name, not by where their copy lay. */
const place = (f: Finding) => (f.file ? ` (${f.file.replace(/^.*\/input\/context\//, '')}${f.line ? `:${f.line}` : ''})` : '');
/** An open question is a decision for a person, not a defect: it never gates. */
function questions(report: Report | null): Finding[] {
  return (report?.open_questions ?? []).map((q, index): Finding => {
    const fields = typeof q === 'object' && q !== null ? (q as Record<string, unknown>) : {};
    const title = typeof q === 'string' ? q : String(fields.title ?? fields.question ?? fields.body ?? JSON.stringify(q));
    return { id: typeof fields.id === 'string' ? fields.id : `q${index + 1}`, severity: 'question', title, file: typeof fields.file === 'string' ? fields.file : undefined, line: typeof fields.line === 'number' ? fields.line : undefined };
  });
}

/** Where the last complete round is among these, or -1. */
const lastComplete = (all: Round[]) => all.findLastIndex(({ report }) => !incomplete(report));
/**
 * What a review leaves: the findings of its last complete round, and of the rounds that failed after
 * it, for a reviewer that did report may have found what no other round did. Each `<round>/<ID>`.
 */
const found = (all: Round[]): Finding[] => findingsOf(all.slice(Math.max(0, lastComplete(all))));
const findingsOf = (some: Round[]): Finding[] =>
  some.flatMap(({ name, report }) => [...(report?.findings ?? []), ...questions(report)].map(f => ({ ...f, id: `${name}/${f.id}` })));
/** revmux could not verify it, as it does the others. */
const unverified = (f: Finding) => (f.verdict === 'unverified' ? ' (nobody verified it)' : '');

/** How the review of this name ended; `whole`: with the findings of every round, for one whose fixes are gone. */
export function reviewEnd(task: string, whole = false, artifacts = process.env.ARTIFACTS_DIR ?? ''): ReviewEnd {
  const all = rounds(task, artifacts);
  const failures = all.length - 1 - lastComplete(all);
  return {
    rounds: all.length,
    problem: !all.length ? 'no round of it was run' : failures ? incomplete(all.at(-1)?.report ?? null) : '',
    failures,
    findings: (whole ? findingsOf(all) : found(all)).map(f => ({ id: f.id, gating: gates(f), line: `[${f.severity}] ${f.title}${place(f)}${unverified(f)}` })),
  };
}

/** What the plan's last review found and nobody answered in the plan, for the author of the code. */
export const OPEN_FINDINGS = (artifacts = process.env.ARTIFACTS_DIR ?? '') => join(artifacts, 'plan', 'open-findings.md');

/** Hands the author of the code the serious findings the plan's review leaves but those `fixed`, whole. */
export function handOverFindings(fixed: string[], artifacts = process.env.ARTIFACTS_DIR ?? '') {
  const open = unanswered(found(rounds(PLAN_TASK, artifacts)), fixed).filter(gates);
  if (!open.length) return;
  mkdirSync(join(artifacts, 'plan'), { recursive: true });
  writeFileSync(OPEN_FINDINGS(artifacts), open.map(f => `### ${f.severity.toUpperCase()} ${f.id}: ${f.title}${unverified(f)}\n\n- Where: ${place(f).slice(2, -1) || 'general'}\n\n${f.body ?? ''}\n\nFix: ${f.fix ?? 'n/a'}\n`).join('\n'));
}

// Time, tokens and cost of every step of this run, from Archon's run log: one row per step (a step
// that ran in a loop sums its runs, failed ones too), written to timing.md, added to the report and
// posted on the bottom pull request when the run has them. Loop groups are left out: their steps
// are counted. Tokens are what the agents' providers report: input (cache reads included) and
// output. A step whose provider reports no cost or tokens (Codex) shows that, never a guess. A second
// table has the review rounds, from revmux's own files: Archon sees none of what they use, and
// those of the pull requests run in the background, in no step at all. A run that goes on from
// earlier ones names what each of those took. The steps after this one (the result and the
// completion hook) take seconds and are not in it.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { emit, runId } from 'archon:script';
import { EARLIER_RUNS } from '../earlier-run.ts';

type Spend = { source: string; value?: number; reason?: string };
type Tokens = { source: string; value?: { input?: number; output?: number; cacheRead?: number } };
type Entry = {
  type?: string;
  ts?: string;
  duration_ms?: number | null;
  execution?: { path?: string; node?: { kind?: string }; attempt?: { startedAt?: string }; spend?: { costUsd?: Spend; tokens?: Tokens } };
};
type Row = { step: string; runs: number; failed: number; ms: number; cost: number; priced: boolean; unpriced: boolean; tokens: number; cached: number };

const artifacts = process.env.ARTIFACTS_DIR ?? '';
// A run's artifacts are `<workspace>/artifacts/runs/<run>`; its log is `<workspace>/logs/<run>.jsonl`.
const logOf = (run: string) => join(dirname(dirname(dirname(artifacts))), 'logs', `${run}.jsonl`);

export function timingRows(text: string): Row[] {
  const rows = new Map<string, Row>();
  for (const line of text.split('\n')) {
    if (!line.includes('"node_complete"') && !line.includes('"node_error"')) continue;
    let entry: Entry;
    try {
      entry = JSON.parse(line) as Entry;
    } catch {
      // A line cut short by a crash costs its step's row, not the table.
      continue;
    }
    const execution = entry.execution;
    if ((entry.type !== 'node_complete' && entry.type !== 'node_error') || !execution?.path || execution.node?.kind === 'loop_group') continue;
    const row = rows.get(execution.path) ?? { step: execution.path, runs: 0, failed: 0, ms: 0, cost: 0, priced: false, unpriced: false, tokens: 0, cached: 0 };
    row.runs += 1;
    // A failed step's event has no duration: it is the time from its attempt's start.
    const started = Date.parse(execution.attempt?.startedAt ?? '');
    const ended = Date.parse(entry.ts ?? '');
    row.ms += entry.duration_ms ?? (Number.isFinite(started) && Number.isFinite(ended) ? Math.max(ended - started, 0) : 0);
    if (entry.type === 'node_error') row.failed += 1;
    const cost = execution.spend?.costUsd;
    if (cost?.source === 'provider' && typeof cost.value === 'number') {
      row.cost += cost.value;
      row.priced = true;
    } else if (cost?.reason !== 'not_applicable') {
      row.unpriced = true;
    }
    const tokens = execution.spend?.tokens;
    if (tokens?.source === 'provider' && tokens.value) {
      row.tokens += (tokens.value.input ?? 0) + (tokens.value.output ?? 0);
      row.cached += tokens.value.cacheRead ?? 0;
    }
    rows.set(execution.path, row);
  }
  return [...rows.values()];
}

const minutes = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);
const price = (row: Pick<Row, 'cost' | 'priced' | 'unpriced'>) =>
  row.unpriced ? (row.priced ? `$${row.cost.toFixed(2)} + not reported` : 'not reported') : row.priced ? `$${row.cost.toFixed(2)}` : '—';

/** Tokens in millions or thousands, with the cache reads among them. */
const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const tokens = (row: Pick<Row, 'tokens' | 'cached'>) => (row.tokens ? `${count(row.tokens)}${row.cached ? ` (${count(row.cached)} cached)` : ''}` : '—');

const sum = (rows: Row[]) =>
  rows.reduce(
    (all, r) => ({ ms: all.ms + r.ms, cost: all.cost + r.cost, priced: all.priced || r.priced, unpriced: all.unpriced || r.unpriced, tokens: all.tokens + r.tokens, cached: all.cached + r.cached }),
    { ms: 0, cost: 0, priced: false, unpriced: false, tokens: 0, cached: 0 },
  );

/** The run's total in one line, for its summary. */
export const timingTotal = (rows: Row[]) => `${minutes(sum(rows).ms)} over ${rows.reduce((n, r) => n + r.runs, 0)} steps, ${tokens(sum(rows))} tokens, ${price(sum(rows))}`;

export function timingTable(rows: Row[]): string {
  const total = sum(rows);
  const lines = rows.map(r => `| ${r.step} | ${r.runs}${r.failed ? ` (${r.failed} failed)` : ''} | ${minutes(r.ms)} | ${tokens(r)} | ${price(r)} |`);
  return [
    '## Time, tokens and cost by step',
    '',
    '| Step | Runs | Time | Tokens | Cost |',
    '| --- | --- | --- | --- | --- |',
    ...lines,
    `| **Total** | ${rows.reduce((n, r) => n + r.runs, 0)} | ${minutes(total.ms)} | ${tokens(total)} | ${price(total)} |`,
    '',
    'Steps run one after another, except where a stage runs checks side by side. "not reported" and "—": Codex reports no cost or tokens to Archon.',
    '',
  ].join('\n');
}

/** What the runs this one goes on from took, a line each; '' when it began by itself. */
export function earlierTotals(runs: { id: string; log: string }[]): string {
  const lines = runs.map(({ id, log }) => `- ${id}: ${log ? timingTotal(timingRows(log)) : "Archon's log of it is gone"}`);
  return lines.length ? ['### Before this run', '', 'It goes on from the work of these runs, which the table above leaves out:', '', ...lines, ''].join('\n') : '';
}

/** The rounds of each revmux loop, a retried one counted twice, with their time and tokens; no table without any. */
export function reviewsTable(tasks: string): string {
  const folders = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort() : []);
  const lines = folders(tasks).flatMap(task => {
    const rounds = folders(join(tasks, task)).map(round => join(tasks, task, round, 'manifest.json')).filter(existsSync).flatMap(file => {
      try {
        return [JSON.parse(readFileSync(file, 'utf8')) as { duration_ms?: number; tokens?: number }];
      } catch {
        // A round that was cut off counts for nothing here; its loop says what became of it.
        return [];
      }
    });
    const total = (of: 'duration_ms' | 'tokens') => rounds.reduce((n, r) => n + (r[of] ?? 0), 0);
    return rounds.length ? [`| ${task} | ${rounds.length} | ${minutes(total('duration_ms'))} | ${count(total('tokens'))} |`] : [];
  });
  if (!lines.length) return '';
  return ['### Review rounds (revmux)', '', '| Review | Rounds | Time | Tokens |', '| --- | --- | --- | --- |', ...lines, '', 'Not in the total above: revmux reports tokens without a cost. The reviews of the pull requests ran in the background, beside the steps.', ''].join('\n');
}

if (import.meta.main) {
  const log = logOf(runId());
  const rows = existsSync(log) ? timingRows(readFileSync(log, 'utf8')) : null;
  const from = join(artifacts, EARLIER_RUNS);
  const earlier = existsSync(from) ? (JSON.parse(readFileSync(from, 'utf8')) as string[]) : [];
  const before = earlierTotals(earlier.map(id => ({ id, log: existsSync(logOf(id)) ? readFileSync(logOf(id), 'utf8') : '' })));
  const table = [rows ? timingTable(rows) : `## Time, tokens and cost by step\n\nArchon's run log was not found at ${log}.\n`, before, reviewsTable(join(artifacts, 'revmux', 'tasks'))].filter(Boolean).join('\n');
  writeFileSync(join(artifacts, 'timing.md'), table);
  if (existsSync(join(artifacts, 'report.md'))) appendFileSync(join(artifacts, 'report.md'), `\n${table}`);
  const prs = join(artifacts, 'ship', 'prs.json');
  const bottom = existsSync(prs) ? (JSON.parse(readFileSync(prs, 'utf8')) as { url: string }[])[0]?.url : undefined;
  // One retry, then a note: the table stays in timing.md and the report either way.
  const post = () => spawnSync('gh', ['pr', 'comment', bottom ?? '', '--body-file', join(artifacts, 'timing.md')], { encoding: 'utf8' });
  let posted = bottom ? post() : null;
  if (posted && posted.status !== 0) posted = post();
  if (posted && posted.status !== 0) console.error(`The time table could not be posted on ${bottom}: ${posted.stderr.trim()}`);
  emit({ total: rows ? timingTotal(rows) : '', file: join(artifacts, 'timing.md') });
}

// Runs one project hook. A hook never fails the workflow: every problem becomes a warning.
// The hook runs from a snapshot of its directory at the commit the run started on, never from
// the run's checkout, which agents edit (the reason GitHub runs pull_request_target from the
// base branch). The commit comes from the start node's output, which no agent can rewrite.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { emit, input, item, runId } from 'archon:script';
import { lastOutput } from '../outcomes.ts';

const TIMEOUT_MS = 120_000;
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const script = normalize(input('script').trim());
const event = input('event');

function warn(message: string) {
  console.error(`engineering-workflows: hook ${event}: ${message}`);
  appendFileSync(join(artifacts, 'hooks.log'), `${new Date().toISOString()} ${event} WARNING ${message}\n`);
}

function readJson(text: string, fallback: unknown) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

/** The run's item, or null: the item is context for the event, not a reason to skip it. */
function readItem() {
  try {
    return item();
  } catch {
    warn('could not read the run\'s item; the event has no item');
    return null;
  }
}

/**
 * The commit to take the hook from. Without one, the run never started (its preflight refused
 * it), so no agent has committed: a new run's checkout is still on its start commit. A continued
 * run's checkout holds the earlier run's commits, so it has none to trust.
 */
function trustedCommit(): string {
  if (input('base')) return input('base');
  if (process.env.ADOPTED_RUN_DIR) return '';
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

const base = input('script').trim() ? trustedCommit() : '';
if (!input('script').trim()) {
  emit({ status: 'skipped' });
} else if (!base) {
  warn('the run did not start, and its checkout holds an earlier run\'s commits, so no commit the hook can be trusted from');
  emit({ status: 'skipped' });
} else if (script.startsWith('..') || script.startsWith('/')) {
  warn(`the hook path must be inside the project: ${input('script')}`);
  emit({ status: 'failed' });
} else {
  const snapshot = mkdtempSync(join(tmpdir(), 'ew-hook-'));
  try {
    const folder = dirname(script);
    const archive = execFileSync('git', ['archive', '--format=tar', base, folder === '.' ? script : folder]);
    execFileSync('tar', ['-x', '-C', snapshot], { input: archive });
    const file = join(snapshot, script);
    if (!existsSync(file)) throw new Error(`${script} is not in the commit the run started on`);
    chmodSync(file, 0o755);

    // The node whose output carries the run's outcome, read from the engine's listing so a
    // failed result node still produces an event.
    const result = input('result_node') ? lastOutput(input('result_node'), true) : null;
    const read = readItem();
    const payload = {
      schema_version: 1,
      event,
      workflow: read?.runs.find(r => r.id === runId())?.pack?.workflow ?? null,
      outcome: typeof result?.outcome === 'string' ? result.outcome : event === 'on_workflow_completed' ? 'failed' : null,
      item: read?.item.key ?? null,
      run_id: runId(),
      artifacts_dir: artifacts,
      files: readJson(input('files'), {}),
      pr_urls: Array.isArray(result?.pr_urls) ? result.pr_urls : [],
      summary: typeof result?.summary === 'string' ? result.summary : null,
      sent_at: new Date().toISOString(),
    };
    const eventFile = join(snapshot, 'event.json');
    writeFileSync(eventFile, JSON.stringify(payload, null, 2));

    // From the snapshot's root, so a path from the project root (`.archon/hooks/lib.sh`) reaches
    // the trusted copy; a hook finds its own folder as `$(dirname "$0")`.
    const run = spawnSync(file, [], {
      cwd: snapshot,
      env: { ...process.env, EW_EVENT_FILE: eventFile, EW_CHECKOUT: process.cwd() },
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
    });
    appendFileSync(join(artifacts, 'hooks.log'), `${new Date().toISOString()} ${event} exit=${run.status}\n`);
    if (run.error) warn(`did not run: ${run.error.message}`);
    else if (run.status !== 0) warn(`exited ${run.status}: ${(run.stderr ?? '').slice(-500)}`);
    emit({ status: run.status === 0 && !run.error ? 'ok' : 'failed' });
  } catch (error) {
    warn(error instanceof Error ? error.message : String(error));
    emit({ status: 'failed' });
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

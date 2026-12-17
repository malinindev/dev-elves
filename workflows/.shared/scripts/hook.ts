// Runs one project hook. A hook never fails the workflow: every problem becomes a warning.
// The script is read from the commit the run started on, not from the run's checkout, which
// agents edit (the same reason GitHub runs pull_request_target from the base branch).
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emit, input, item, runId } from 'archon:script';

const TIMEOUT_MS = 120_000;
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const script = input('script').trim();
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

if (!script) {
  emit({ status: 'skipped' });
} else {
  const dir = mkdtempSync(join(tmpdir(), 'ew-hook-'));
  try {
    const base = readFileSync(join(artifacts, 'base-commit'), 'utf8').trim();
    const body = execFileSync('git', ['show', `${base}:${script}`]);
    const file = join(dir, 'hook');
    writeFileSync(file, body);
    chmodSync(file, 0o755);

    // The item is context for the event, not a reason to skip the hook.
    let read: ReturnType<typeof item> = null;
    try {
      read = item();
    } catch {
      warn('could not read the run\'s item; the event has no item');
    }
    const run = read?.runs.find(r => r.id === runId());
    const payload = {
      schema_version: 1,
      event,
      workflow: run?.pack?.workflow ?? null,
      outcome: input('outcome') || null,
      item: read?.item.key ?? null,
      run_id: runId(),
      artifacts_dir: artifacts,
      files: readJson(input('files'), {}),
      pr_urls: readJson(input('pr_urls'), []),
      summary: input('summary') || null,
      sent_at: new Date().toISOString(),
    };
    const eventFile = join(dir, 'event.json');
    writeFileSync(eventFile, JSON.stringify(payload, null, 2));

    const result = spawnSync(file, [], {
      env: { ...process.env, EW_EVENT_FILE: eventFile },
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
    });
    appendFileSync(join(artifacts, 'hooks.log'), `${new Date().toISOString()} ${event} exit=${result.status}\n`);
    if (result.error) warn(`did not run: ${result.error.message}`);
    else if (result.status !== 0) warn(`exited ${result.status}: ${(result.stderr ?? '').slice(-500)}`);
    emit({ status: result.status === 0 && !result.error ? 'ok' : 'failed' });
  } catch (error) {
    warn(error instanceof Error ? error.message : String(error));
    emit({ status: 'failed' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

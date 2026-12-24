// Starts QA's apps while the last pull request is still reviewed, so blind QA does not wait for them:
// a development server takes over what the review still changes, and apps that serve a build or data
// of a seed are started again when it did (runningApps). A process of its own, for the step that
// begins it ends at once. Nothing depends on it: when it fails, or starts too few apps, QA starts
// them itself (engineer-qa/start).
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { aheadStart, configuredApps, noteAhead, runningApps, RUNTIME_DIR, runProcess, type Settings, startApps, type Started } from './qa-app.ts';

const LIMIT_MS = 25 * 60_000;

export function startAhead(settings: Settings) {
  const apps = configuredApps(settings);
  if (typeof apps === 'string' || !apps.length || aheadStart().running) return;
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  const log = openSync(join(RUNTIME_DIR(), 'ahead.log'), 'a');
  const child = spawn(process.execPath, ['--no-env-file', '--config=/dev/null', import.meta.path], {
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, EW_RUN_PID: String(runProcess()), EW_QA_AHEAD: JSON.stringify(settings) },
  });
  closeSync(log);
  child.unref();
  if (child.pid) noteAhead(child.pid);
}

/** The apps for a round of QA: those started ahead, waited for when they are not up yet, or a start of its own. */
export async function readyApps(settings: Settings, deadline: number): Promise<Started> {
  while (aheadStart().running && Date.now() < deadline) await Bun.sleep(1000);
  const running = await runningApps(settings);
  return running.length ? { apps: running } : startApps(settings, deadline);
}

if (import.meta.main) {
  const started = await startApps(JSON.parse(process.env.EW_QA_AHEAD ?? '') as Settings, Date.now() + LIMIT_MS);
  console.log(new Date().toISOString(), 'problem' in started ? `${started.problem}: ${started.error}` : `started: ${started.apps.map(app => `${app.name} at ${app.url}`).join(', ')}`);
  process.exit(0);
}

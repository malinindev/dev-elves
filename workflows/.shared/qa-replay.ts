// Replays the tests the blind QA tester recorded, without a model: the apps start again on the
// code checked out now (with the seed), the tests run with Playwright's runner, and the apps stop.
// Used after each fix of what validation found, for the scenarios that failed, and once at the end
// for all of them, with video of the scenarios that prove an acceptance criterion.
import { input } from 'archon:script';
import { QA_DIR, runTests, startApps, stopApp, type TestResult } from './qa-app.ts';

export type Recorded = { id: string; device: string; status: string; observed: string; test: string };
export type Replayed = Recorded & { passed: boolean; error: string; video: string; screenshot: string };

/** The tests the tester recorded, one per scenario and project (`qa/results.json`). */
export const RESULTS_FILE = () => `${QA_DIR()}/results.json`;
/** The recorded tests that still fail, which the next fix works from. */
export const FAILING_FILE = () => `${QA_DIR()}/failing.json`;

/**
 * Runs the tests of `recorded`, those of `withVideo` (scenario IDs) with video on. Returns each
 * one's result, or why none ran: the apps did not start, or the runner reported nothing.
 */
export async function replay(recorded: Recorded[], withVideo: Set<string> = new Set()): Promise<{ replayed: Replayed[]; error: string }> {
  const runnable = recorded.filter(r => r.test);
  if (!runnable.length) return { replayed: [], error: '' };
  const started = await startApps(
    { apps: input('qa_apps'), command: input('qa_start_command'), ready_path: input('qa_ready_path'), seed: input('qa_seed_command'), base: input('base') },
    Date.now() + 25 * 60_000,
  );
  if ('problem' in started) return { replayed: [], error: `The apps did not start for the replay (${started.problem}): ${started.error}` };
  try {
    const runs = [
      runTests(runnable.filter(r => withVideo.has(r.id)).map(r => r.test), true, 'results-video'),
      runTests(runnable.filter(r => !withVideo.has(r.id)).map(r => r.test), false, 'results'),
    ];
    const error = runs.map(r => r.error).filter(Boolean).join('\n');
    const results: TestResult[] = runs.flatMap(r => r.results);
    const replayed = runnable.map(r => {
      const found = results.find(t => t.file === r.test && t.project === r.device);
      return found
        ? { ...r, passed: found.status === 'passed', error: found.error, video: found.video, screenshot: found.screenshot }
        : { ...r, passed: false, error: error || 'The runner did not run this test.', video: '', screenshot: '' };
    });
    return { replayed, error };
  } finally {
    stopApp();
  }
}

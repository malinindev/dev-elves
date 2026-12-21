// Replays the tests the blind QA tester recorded, without a model: the apps start again on the
// code checked out now (with the seed), the tests run with Playwright's runner, and the apps stop.
// Used after each fix of what validation found, for the scenarios that failed, and once at the end
// for all of them, with video of the scenarios that prove an acceptance criterion.
import { QA_DIR, runTests, type Settings, signIn, startApps, stopApp, type TestResult } from './qa-app.ts';

/** A recorded test; `lane` is the lane whose accounts it was recorded with (1 when not said). */
export type Recorded = { id: string; device: string; status: string; observed: string; test: string; lane?: number };
export type Replayed = Recorded & { passed: boolean; error: string; video: string; screenshot: string };

/** The tests the tester recorded, one per scenario and project (`qa/results.json`). */
export const RESULTS_FILE = () => `${QA_DIR()}/results.json`;
/** The recorded tests that still fail, which the next fix works from. */
export const FAILING_FILE = () => `${QA_DIR()}/failing.json`;
/** The recorded tests that failed when validation found them, which each fix attempt replays. */
export const REPAIR_FILE = () => `${QA_DIR()}/repair.json`;

/**
 * Runs the tests of `recorded`, those of `withVideo` (scenario IDs) with video on, with the apps
 * the settings start and a fresh sign-in. Returns each one's result, or why none ran: the apps
 * did not start, the sign-in failed, or the runner reported nothing.
 */
export async function replay(settings: Settings, recorded: Recorded[], withVideo: Set<string> = new Set()): Promise<{ replayed: Replayed[]; error: string }> {
  const runnable = recorded.filter(r => r.test);
  if (!runnable.length) return { replayed: [], error: '' };
  const started = await startApps(settings, Date.now() + 25 * 60_000);
  if ('problem' in started) return { replayed: [], error: `The apps did not start for the replay (${started.problem}): ${started.error}` };
  try {
    const { error: signInError, lanes } = signIn(settings.login, settings.users);
    if (signInError) return { replayed: [], error: signInError };
    // Each test with the accounts of the lane it was recorded in: what it did is in their data. The
    // lanes run side by side, as their testers did; a lane's video and plain runs one after another.
    const runs = (
      await Promise.all(
        lanes.map(async (sessions, index) => {
          const lane = index + 1;
          const own = runnable.filter(r => (r.lane ?? 1) === lane || (lane === 1 && (r.lane ?? 1) > lanes.length));
          const filmed = await runTests(own.filter(r => withVideo.has(r.id)).map(r => r.test), true, `results-video-lane-${lane}`, settings.login, sessions);
          const plain = await runTests(own.filter(r => !withVideo.has(r.id)).map(r => r.test), false, `results-lane-${lane}`, settings.login, sessions);
          return [filmed, plain];
        }),
      )
    ).flat();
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

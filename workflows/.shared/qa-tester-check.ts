// Walks the QA tester's whole path once, without a model, through the browser the tester gets
// (qa-browser.ts): the apps start and the users sign in, each user's
// page opens, a file goes in through a file chooser and by a drop, and a short video is recorded and
// cut. A break anywhere on that path would leave every scenario of a run unchecked, so
// /elf-setup-repo walks it once per machine.
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { awaitApps, qaUsers, type Settings, startApps, stopApp } from './qa-app.ts';
import { type Browser, DEVICES, openBrowser, signInProblem, testerBrowser } from './qa-browser.ts';
import { resetQaFiles, stageFixtures } from './qa-env.ts';
import { finishVideos, rawVideo, videoOf } from './qa-video.ts';

/** The scenario the check stands for. */
const CHECK = { id: 'CHECK', device: 'desktop', lane: 1 };
/** A page that takes a file by its chooser and by a drop, and says the name of each. */
const PAGE = `<!doctype html><title>Check</title><input type="file" aria-label="Choose"><div id="zone" style="height:200px;border:1px solid">Drop here</div><p id="said"></p><script>
const say = (how, files) => { document.querySelector('#said').textContent += how + ' ' + files[0].name + '. '; };
document.querySelector('input').onchange = event => say('Chosen', event.target.files);
const zone = document.querySelector('#zone');
zone.ondragover = event => event.preventDefault();
zone.ondrop = event => { event.preventDefault(); say('Dropped', event.dataTransfer.files); };
</script>`;

/**
 * Why the tester could not do its work with these settings, or ''. `fixture` is a file of
 * qa_fixtures, when the project has one; `dir` an empty folder of the check's own.
 */
export async function testerPathProblem(settings: Settings, fixture: string | undefined, dir: string): Promise<string> {
  const users = qaUsers(settings.users);
  if (typeof users === 'string') return users;
  const browsers: Browser[] = [];
  const page = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(PAGE, { headers: { 'content-type': 'text/html' } }) });
  try {
    // Staged before the seed and the apps run, as QA does: they could change the fixture.
    rmSync(dir, { recursive: true, force: true });
    const files = resetQaFiles(dir);
    const file = (fixture && stageFixtures([fixture], files)[0]) || join(files, 'upload-check.txt');
    if (!fixture) writeFileSync(file, 'upload check\n');
    const started = (await startApps(settings)) ?? (await awaitApps(Date.now() + 15 * 60_000));
    if ('problem' in started) return `The apps did not start for the check (${started.problem}): ${started.error.slice(-1500)}`;
    // Every lane's accounts sign in; the path is walked in the first lane, as the others are the same.
    const url = started.apps[0]?.url ?? '';
    const error = await signInProblem(settings, url, dir);
    if (error) return error;
    const open = async (user: string, second: boolean) => {
      const browser = await openBrowser(testerBrowser(settings, url, { ...CHECK, second, user, minutes: 15 }, name => process.env[name] ?? '', dir));
      browsers.push(browser);
      for (const app of started.apps) await browser.tool('browser_navigate', { url: app.url });
      return browser;
    };
    const [first = '', other] = users[0] ?? [];
    if (other) await open(other, true);
    const { tool } = await open(first, false);
    await tool('browser_navigate', { url: page.url.href });
    const raw = rawVideo(CHECK, CHECK.lane, dir);
    mkdirSync(dirname(raw), { recursive: true });
    await tool('browser_start_video', { filename: raw, size: DEVICES[CHECK.device]?.video, cursor: true });
    await tool('browser_click', { element: 'Choose', target: 'input' });
    await tool('browser_file_upload', { paths: [file] });
    await tool('browser_drop', { element: 'Drop here', target: '#zone', paths: [file] });
    for (const how of ['Chosen', 'Dropped']) await tool('browser_wait_for', { text: `${how} ${basename(file)}` });
    await tool('browser_stop_video');
    await finishVideos([CHECK], dir);
    return statSync(videoOf(CHECK, dir), { throwIfNoEntry: false })?.size ? '' : 'The browser recorded no video.';
  } catch (error) {
    return `The tester's path broke at ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    for (const browser of browsers) browser.close();
    await page.stop(true);
    stopApp();
  }
}

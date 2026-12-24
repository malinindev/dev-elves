// Walks the QA tester's whole path once, without a model, through the browser the tester gets
// (Playwright's MCP server behind qa-tool-guard): the apps start and the users sign in, each user's
// page opens, a file goes in through a file chooser and by a drop, and a short video is recorded and
// cut. A break anywhere on that path would leave every scenario of a run unchecked, so
// /setup-repo walks it once per machine.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { laneDir, qaUsers, type Settings, signIn, startApps, stopApp, testerServer } from './qa-app.ts';
import { resetQaFiles, stageFixtures } from './qa-env.ts';
import { finishVideos, videoOf } from './qa-video.ts';

const CALL_MS = 120_000;
/** The scenario the check stands for: a main one, so its browser may record. */
const CHECK = { id: 'CHECK', device: 'desktop', main: true, lane: 1 };
/** A page that takes a file by its chooser and by a drop, and says the name of each. */
const PAGE = `<!doctype html><title>Check</title><input type="file" aria-label="Choose"><div id="zone" style="height:200px;border:1px solid">Drop here</div><p id="said"></p><script>
const say = (how, files) => { document.querySelector('#said').textContent += how + ' ' + files[0].name + '. '; };
document.querySelector('input').onchange = event => say('Chosen', event.target.files);
const zone = document.querySelector('#zone');
zone.ondragover = event => event.preventDefault();
zone.ondrop = event => { event.preventDefault(); say('Dropped', event.dataTransfer.files); };
</script>`;

type Reply = { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };

/** An MCP client of the tester's browser, as Claude Code is. */
function client(server: ChildProcess) {
  const waiting = new Map<number, (reply: Reply) => void>();
  let buffer = '';
  let id = 0;
  const send = (message: object) => server.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  server.stdout?.setEncoding('utf8');
  server.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      let message: { id?: number } & Reply;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id !== undefined) waiting.get(message.id)?.(message);
    }
  });
  const stopped = new Promise<Reply>(resolve => {
    server.on('exit', code => resolve({ error: { message: `the tool exited (${code})` } }));
    server.on('error', error => resolve({ error: { message: `the tool did not start: ${error.message}` } }));
  });
  const request = (method: string, params: object) => {
    id += 1;
    const own = id;
    const reply = new Promise<Reply>(resolve => waiting.set(own, resolve));
    const late = new Promise<Reply>(resolve => setTimeout(() => resolve({ error: { message: `no answer in ${CALL_MS / 1000} s` } }), CALL_MS).unref());
    send({ id: own, method, params });
    return Promise.race([reply, stopped, late]);
  };
  /** The tool's text, or an error that names the step and what it answered. */
  const tool = async (step: string, name: string, args: object): Promise<string> => {
    const reply = await request('tools/call', { name, arguments: args });
    const text = (reply.result?.content ?? []).map(part => part.text ?? '').join('\n');
    if (reply.error || reply.result?.isError) throw new Error(`${step} (${name}): ${(reply.error?.message ?? text).trim().slice(0, 800)}`);
    return text;
  };
  const open = async () => {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'engineering-workflows', version: '1' } });
    send({ method: 'notifications/initialized' });
  };
  return { open, tool };
}

/**
 * Why the tester could not do its work with these settings, or ''. `fixture` is a file of
 * qa_fixtures, when the project has one; `dir` an empty folder of the check's own.
 */
export async function testerPathProblem(settings: Settings, fixture: string | undefined, dir: string, guard: string): Promise<string> {
  const users = qaUsers(settings.users);
  if (typeof users === 'string') return users;
  const servers: ChildProcess[] = [];
  const page = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(PAGE, { headers: { 'content-type': 'text/html' } }) });
  try {
    // Staged before the seed and the apps run, as QA does: they could change the fixture.
    rmSync(dir, { recursive: true, force: true });
    const files = resetQaFiles(dir);
    const file = (fixture && stageFixtures([fixture], files)[0]) || join(files, 'upload-check.txt');
    if (!fixture) writeFileSync(file, 'upload check\n');
    const started = await startApps(settings, Date.now() + 15 * 60_000);
    if ('problem' in started) return `The apps did not start for the check (${started.problem}): ${started.error.slice(-1500)}`;
    // Every lane's accounts sign in; the path is walked in the first lane, as the others are the same.
    const { error, lanes: [sessions] } = signIn(settings.login, settings.users, started.apps[0]?.url ?? '');
    if (error) return error;
    const lane = laneDir(CHECK.lane, dir);
    mkdirSync(lane, { recursive: true });
    writeFileSync(join(lane, 'current.json'), JSON.stringify({ checks: [CHECK] }));
    const open = async (session: string, other: boolean) => {
      const { command, args } = testerServer(guard, CHECK.lane, CHECK.device, session, settings.login, other, dir);
      const server = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] });
      servers.push(server);
      const browser = client(server);
      await browser.open();
      for (const app of started.apps) await browser.tool(`opening ${app.name}${other ? ' as the second user' : ''}`, 'browser_navigate', { url: `${app.url}${app.ready ?? '/'}` });
      return browser;
    };
    if (sessions?.second) await open(sessions.second, true);
    const { tool } = await open(sessions?.auth ?? '', false);
    await tool('opening a page with a file chooser', 'browser_navigate', { url: page.url.href });
    await tool('starting a video', 'browser_start_video', { filename: `${CHECK.id}.webm` });
    await tool('a click', 'browser_click', { element: 'Choose', target: 'input' });
    await tool('adding a file', 'browser_file_upload', { paths: [file] });
    await tool('dropping a file', 'browser_drop', { element: 'Drop here', target: '#zone', paths: [file] });
    for (const how of ['Chosen', 'Dropped']) await tool(`seeing the file ${how.toLowerCase()}`, 'browser_wait_for', { text: `${how} ${basename(file)}` });
    await tool('ending the video', 'browser_stop_video', {});
    await finishVideos([CHECK], dir);
    const video = videoOf(CHECK, dir);
    return existsSync(video) && statSync(video).size > 0 ? '' : 'The browser recorded no video.';
  } catch (error) {
    return `The tester's path broke at ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    for (const server of servers) server.kill('SIGKILL');
    await page.stop(true);
    stopApp();
  }
}

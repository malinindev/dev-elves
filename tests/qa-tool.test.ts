// The tester's browser as a lane gets it: Playwright's own MCP server, Chromium, process-compose and
// ffmpeg. CI installs them (toolchain/setup.sh qa-tools); a machine without them leaves these tests out.
import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { laneDir, type Settings } from '../workflows/.shared/qa-app.ts';
import { openBrowser, type Server, signInProblem, testerBrowser, type Tester } from '../workflows/.shared/qa-browser.ts';
import { finishVideos, rawVideo, videoOf } from '../workflows/.shared/qa-video.ts';
import { testerPathProblem } from '../workflows/.shared/qa-tester-check.ts';
import { PACK, scratch } from './helpers.ts';

const lacks = ['playwright-mcp', 'process-compose', 'ffmpeg'].filter(tool => !Bun.which(tool));
if (process.env.CI && lacks.length) throw new Error(`CI must have the testers' tools, and lacks ${lacks.join(', ')}`);

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0)) await each();
});

/** A run's folder as the working directory, with its artifacts. */
function inRun(): { dir: string; qa: string } {
  const dir = scratch();
  const [here, artifacts] = [process.cwd(), process.env.ARTIFACTS_DIR];
  process.chdir(dir);
  process.env.ARTIFACTS_DIR = join(dir, 'artifacts');
  undo.push(() => {
    process.chdir(here);
    process.env.ARTIFACTS_DIR = artifacts;
  });
  const qa = join(dir, 'artifacts', 'qa');
  mkdirSync(laneDir(1, qa), { recursive: true });
  return { dir, qa };
}

/**
 * An app that signs in by a link good for one use, as an e-mail brings it: `/mail` gives the link to
 * whoever knows the password. `/data` answers a request for data.
 */
function serve(html = '') {
  const links = new Map<string, string>();
  const signIns: string[] = [];
  const app = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === '/data') return new Response('data');
      if (pathname === '/mail') {
        if (searchParams.get('password') !== 'hush-hush') return new Response('no', { status: 403 });
        const key = crypto.randomUUID();
        links.set(key, searchParams.get('user') ?? '');
        return new Response(`/sign-in?key=${key}`);
      }
      if (pathname === '/sign-in') {
        const user = links.get(searchParams.get('key') ?? '') ?? 'guest';
        links.delete(searchParams.get('key') ?? '');
        signIns.push(user);
        return new Response('', { status: 302, headers: { location: '/', 'set-cookie': `user=${user}; Path=/` } });
      }
      const user = /user=([^;]*)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? 'guest';
      return new Response(`<title>App</title><h1>Signed in as ${user}</h1>${html}`, { headers: { 'content-type': 'text/html' } });
    },
  });
  undo.push(() => app.stop(true));
  return { url: app.url.origin, signIns };
}
const LOGIN = `const mail = await fetch(\`\${new URL(process.env.QA_URL as string).origin}/mail?user=\${process.env.EW_QA_USER}&password=\${process.env.QA_PASSWORD}\`);
await page.goto(await mail.text());
await expect(page.getByRole('heading')).toHaveText('Signed in as ' + process.env.EW_QA_USER);`;
const settingsOf = (login: string, users = ''): Settings => ({ apps: '', command: '', ready_path: '/', seed: '', base: 'HEAD', login, users });

/** Opens a tester's browser at `url`; `change` alters how its server is started. */
async function browser(url: string, qa: string, { login = '', change = (server: Server) => server, ...tester }: Partial<Tester> & { login?: string; change?: (server: Server) => Server } = {}) {
  const server = testerBrowser(settingsOf(login), url, { lane: 1, device: 'desktop', minutes: 5, ...tester }, name => process.env[name] ?? '', qa);
  const opened = await openBrowser(change(server));
  undo.push(opened.close);
  return opened.tool;
}
/** The pack's own tools, as a lane's tester has them. */
async function qaTools(qa: string) {
  const opened = await openBrowser({ command: process.execPath, args: [join(PACK, '.shared', 'qa-tools.ts'), qa, laneDir(1, qa)] });
  undo.push(opened.close);
  return opened.tool;
}
const secrets = (url: string, password = 'hush-hush') => {
  Object.assign(process.env, { QA_URL: url, QA_PASSWORD: password });
  undo.push(() => { delete process.env.QA_URL; delete process.env.QA_PASSWORD; });
};

describe.skipIf(lacks.length > 0)("the tester's browser", () => {
  test('is signed in before the tester sees it, in every tab, and again after it hung and was closed', async () => {
    const { qa } = inRun();
    const { url, signIns } = serve('<button onclick="for(;;);">Hang</button><a href="/" target="_blank">New tab</a>');
    secrets(url);
    const idle = (server: Server) => ({ ...server, args: server.args.map((arg, at) => (server.args[at - 1] === '--idle-timeout' ? '6000' : arg)) });
    const tool = await browser(url, qa, { login: LOGIN, user: 'ann', change: idle });
    await tool('browser_navigate', { url });
    expect(await tool('browser_snapshot')).toContain('Signed in as ann');
    // The sign-in was in a window of its own: neither its tab nor its requests are there.
    expect(await tool('browser_tabs', { action: 'list' })).not.toContain('sign-in');
    expect(await tool('browser_network_requests', { static: true })).not.toMatch(/mail|sign-in|hush/);
    await tool('browser_click', { element: 'New tab', target: 'a' });
    await tool('browser_tabs', { action: 'select', index: 1 });
    expect(await tool('browser_snapshot')).toContain('Signed in as ann');
    expect(signIns).toEqual(['ann']);
    // A click that never ends, and nothing on the page answers after it.
    await tool('browser_click', { element: 'Hang', target: 'button' }).catch(String);
    // The calls made while the browser is being closed fail; then one starts it again.
    const again = () => tool('browser_navigate', { url }).then(() => true, () => false);
    for (let tries = 0; tries < 10 && !(await again()); tries += 1) await Bun.sleep(500);
    expect(await tool('browser_snapshot')).toContain('Signed in as ann');
    expect(signIns).toEqual(['ann', 'ann']);
  }, 90_000);

  test('a session kept in IndexedDB, as Firebase keeps it, reaches the tester too', async () => {
    const { qa } = inRun();
    const { url } = serve(`<p id="who">nobody</p><script>
      const opened = indexedDB.open('auth', 1);
      opened.onupgradeneeded = () => opened.result.createObjectStore('users', { keyPath: 'key' });
      const users = mode => opened.result.transaction('users', mode).objectStore('users');
      const show = () => { const got = users('readonly').get('me'); got.onsuccess = () => { if (got.result) who.textContent = 'IndexedDB has ' + got.result.name; }; };
      opened.onsuccess = show;
      const signIn = name => { users('readwrite').put({ key: 'me', name }).onsuccess = show; };
    </script><button onclick="signIn('ann')">Sign in</button>`);
    const login = "await page.goto('/');\nawait page.getByRole('button', { name: 'Sign in' }).click();\nawait expect(page.getByText('IndexedDB has ann')).toBeVisible();";
    const tool = await browser(url, qa, { login });
    await tool('browser_navigate', { url });
    await tool('browser_wait_for', { text: 'IndexedDB has ann', time: 5 });
  }, 60_000);

  test('an account that cannot sign in is told, without the secrets, and the tester learns no more than that', async () => {
    const { qa } = inRun();
    const { url } = serve();
    secrets(url, 'wrong-word');
    const failing = `${LOGIN.replace('await page.goto(await mail.text());', "throw new Error('refused ' + process.env.QA_PASSWORD);")}`;
    const problem = await signInProblem(settingsOf(failing, 'ann, bob'), url, qa);
    expect(problem).toStartWith('qa_login_test did not sign in the first user of line 1 of qa_users, tried twice. Its log ends with:\nann: Error: refused [secret]');
    expect(problem).not.toContain('wrong-word');
    const tool = await browser(url, qa, { login: failing, user: 'ann' });
    const told = await tool('browser_navigate', { url }).catch(String);
    expect(told).toContain('The test account could not sign in.');
    expect(told).not.toMatch(/refused|wrong-word/);
    // Every account is tried.
    secrets(url);
    expect(await signInProblem(settingsOf(LOGIN, 'ann, bob\ncat, dan'), url, qa)).toBe('');
  }, 90_000);

  test('opens files of QA alone, and ends with its session', async () => {
    const { dir, qa } = inRun();
    const { url } = serve('<input type="file">');
    writeFileSync(join(dir, 'code.ts'), 'code');
    const tool = await browser(url, qa);
    await tool('browser_navigate', { url });
    expect(await tool('browser_navigate', { url: `file://${dir}/code.ts` }).catch(String)).toMatch(/file:/);
    await tool('browser_click', { element: 'Choose', target: 'input' });
    expect(await tool('browser_file_upload', { paths: [join(dir, 'code.ts')] }).catch(String)).toContain('outside allowed roots');
    const short = await browser(url, qa, { minutes: 0.1 });
    await short('browser_navigate', { url });
    await Bun.sleep(7000);
    expect(await short('browser_navigate', { url }).catch(String)).toContain('exited');
    expect(await browser(url, qa, { minutes: 0 }).then(late => late('browser_navigate', { url })).catch(String)).toContain('exited');
  }, 60_000);

  test('the slow network slows data alone, until it is turned off', async () => {
    const { qa } = inRun();
    const { url } = serve('<script>const load = async () => { const from = Date.now(); await fetch("/data"); document.title = Date.now() - from > 1500 ? "slow" : "fast"; }</script><button onclick="load()">Load</button>');
    const [tool, own] = [await browser(url, qa), await qaTools(qa)];
    await tool('browser_navigate', { url });
    for (const [on, title] of [[true, 'slow'], [false, 'fast']] as const) {
      await own('slow_network', { on });
      await tool('browser_click', { element: 'Load', target: 'button' });
      await tool('browser_wait_for', { time: 3 });
      expect(await tool('browser_snapshot')).toContain(`Page Title: ${title}`);
    }
  }, 60_000);

  test('what a downloaded file holds is told, and the app can open it again', async () => {
    const { qa } = inRun();
    const { url } = serve(`<a id="csv" download="bill.csv" href="data:text/csv,Name%2CTotal%0ADinner%2C10">CSV</a><a id="pdf" download="bill.pdf" href="data:application/pdf;base64,${Buffer.from('%PDF-1.7\n\xff\0', 'latin1').toString('base64')}">PDF</a><input id="open" type="file" onchange="document.title=this.files[0].name">`);
    const [tool, own] = [await browser(url, qa), await qaTools(qa)];
    await tool('browser_navigate', { url });
    // A slow download is told with the next answer.
    const saved = async (target: string) => /Downloaded file .* to "(.+)"/.exec(`${await tool('browser_click', { element: 'Download', target })}\n${await tool('browser_wait_for', { time: 1 })}`)?.[1] ?? '';
    expect(await own('read_download', { path: await saved('#csv') })).toBe('20 bytes:\nName,Total\nDinner,10');
    const pdf = await saved('#pdf');
    expect(await own('read_download', { path: pdf })).toBe('11 bytes, not text; it begins with "%PDF-1.7".');
    await tool('browser_click', { element: 'Open', target: '#open' });
    await tool('browser_file_upload', { paths: [join(qa, pdf)] });
    expect(await tool('browser_snapshot')).toContain('Page Title: bill.pdf');
  }, 60_000);

  test('a video loses its pauses, and what a click brought right after the click is seen for over a second', async () => {
    const { qa } = inRun();
    const scenario = { id: 'AE1', device: 'desktop', lane: 1 };
    const raw = rawVideo(scenario, 1, qa);
    mkdirSync(dirname(raw), { recursive: true });
    // Nothing for 3 s, the click, its result 0.6 s later, then nothing for 4.4 s.
    const page = "color=white:s=320x180:r=25:d=8,drawbox=20:20:60:40:gray:fill:enable='gte(t,3)',drawbox=120:80:90:60:black:fill:enable='gte(t,3.6)'";
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', page, '-c:v', 'libvpx-vp9', '-deadline', 'realtime', raw]);
    await finishVideos([scenario], qa);
    const seconds = Number(/Duration: 00:00:([\d.]+)/.exec(spawnSync('ffmpeg', ['-i', videoOf(scenario, qa)], { encoding: 'utf8' }).stderr)?.[1]);
    // 1.2 s of the start, 0.6 s of the click, and at least 1.2 s of the result.
    expect(seconds).toBeGreaterThan(3);
    expect(seconds).toBeLessThan(5);
  }, 30_000);

  /** An app that signs in by a link, `/sign-in?user=<name>`, and shows who is signed in. */
  const app = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: r => { const u = new URL(r.url); if (u.pathname === "/sign-in") return new Response("", { status: 302, headers: { location: "/", "set-cookie": "user=" + u.searchParams.get("user") + "; Path=/" } }); const user = (r.headers.get("cookie") ?? "").match(/user=([^;]*)/)?.[1] ?? "guest"; return new Response("<h1>Signed in as " + user + "</h1>", { headers: { "content-type": "text/html" } }); } })'`;
  test('its whole path is walked: two users sign in, a file goes in both ways, and a video is recorded and cut', async () => {
    const { dir, qa } = inRun();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    writeFileSync(join(dir, 'bill.csv'), 'item,amount\n');
    const login = "await page.goto('/sign-in?user=' + (process.env.EW_QA_USER || 'qa'));\nawait expect(page.getByRole('heading')).not.toHaveText('Signed in as guest');";
    const settings = { ...settingsOf(login, 'ann, bob'), command: app };
    expect(await testerPathProblem(settings, join(dir, 'bill.csv'), join(qa, 'check'))).toBe('');
  }, 180_000);
});

describe('the pack\'s own tools of a tester', () => {
  test('a picture of the original is shown, and nothing outside its folder', async () => {
    const { qa } = inRun();
    const own = await qaTools(qa);
    mkdirSync(join(qa, 'originals'));
    writeFileSync(join(qa, 'originals', 'menu.png'), 'png');
    await own('view_original', { name: 'menu.png' });
    expect(await own('view_original', { name: '../secret.png' }).catch(String)).toContain('is not the name of a picture');
    expect(await own('read_download', { path: '../../code.ts' }).catch(String)).toContain('is not a file the browser downloaded');
  });
});

// The pack's own tools for a QA tester, a small MCP server: `bun qa-tools.ts <QA's folder> <lane's folder>`.
// Playwright's server has none for these: a slow network, the pictures of the original, and what a
// downloaded file holds.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';

/** While this file of a lane is there, the user's browser delays the app's data (qa-browser.ts watches it). */
export const slowFile = (lane: string, second: boolean) => join(lane, second ? 'slow-second' : 'slow');
/** How long each request for data waits on the slow network. */
export const SLOW_DATA_MS = 2000;
/** How often a browser looks for the file. */
export const SLOW_POLL_MS = 200;
/** How much of a downloaded text file a tester is shown. */
const SHOWN_CHARS = 4000;

const TOOLS = [
  {
    name: 'slow_network',
    description: `Slows the app's requests for data (fetch, XHR) by ${SLOW_DATA_MS / 1000} s each, in every tab of the user, until it is turned off. The page and its scripts load at full speed.`,
    inputSchema: {
      type: 'object',
      properties: { on: { type: 'boolean', description: 'true to slow it, false to go back to full speed' }, second_user: { type: 'boolean', description: 'true for the browser of the second user' } },
      required: ['on'],
    },
  },
  {
    name: 'view_original',
    description: 'Shows a picture of the original a scenario tells you to compare the window with.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The file name the scenario gives' } }, required: ['name'] },
  },
  {
    name: 'read_download',
    description: 'Shows what a file the app downloaded holds: its text, or its size and first bytes.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'The path the browser gave for the download' } }, required: ['path'] },
  },
];

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
function picture(name: string, folder: string) {
  const mimeType = TYPES[name.split('.').at(-1)?.toLowerCase() ?? ''];
  if (!mimeType || name !== basename(name)) throw new Error(`"${name}" is not the name of a picture`);
  return { type: 'image', data: readFileSync(join(folder, name)).toString('base64'), mimeType };
}

function held(path: string, root: string): string {
  const file = resolve(root, path);
  if (relative(root, file).startsWith('..')) throw new Error(`${path} is not a file the browser downloaded`);
  const bytes = readFileSync(file);
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes('\0')) return `${bytes.length} bytes${text.length > SHOWN_CHARS ? `; the first ${SHOWN_CHARS} characters` : ''}:\n${text.slice(0, SHOWN_CHARS)}`;
  } catch {
    // Not text: said below.
  }
  return `${bytes.length} bytes, not text; it begins with ${JSON.stringify(bytes.subarray(0, 8).toString('latin1'))}.`;
}

async function call(name: string, args: Record<string, unknown>, root: string, lane: string) {
  if (name === 'view_original') return picture(String(args.name), join(root, 'originals'));
  if (name === 'read_download') return { type: 'text', text: held(String(args.path), root) };
  if (name !== 'slow_network') throw new Error(`there is no tool ${name}`);
  const file = slowFile(lane, args.second_user === true);
  if (args.on === true) writeFileSync(file, '');
  else rmSync(file, { force: true });
  // The browser has seen it by then.
  await Bun.sleep(SLOW_POLL_MS * 3);
  return { type: 'text', text: args.on === true ? 'The network is slow now.' : 'The network is at full speed.' };
}

if (import.meta.main) {
  const [root = '', lane = ''] = process.argv.slice(2);
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const answer = (body: object) => console.log(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
    if (method === 'initialize') answer({ result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'qa-tools', version: '1' } } });
    else if (method === 'tools/list') answer({ result: { tools: TOOLS } });
    else if (method === 'tools/call') {
      const content = await call(params.name, params.arguments ?? {}, root, lane).then(part => ({ content: [part] }), error => ({ content: [{ type: 'text', text: `Error: ${error.message}` }], isError: true }));
      answer({ result: content });
    } else answer(method === 'ping' ? { result: {} } : { error: { code: -32601, message: `no method ${method}` } });
  }
}

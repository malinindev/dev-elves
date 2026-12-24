// What qa-tool-guard changes about the tester's browser tools: those a tester does not get, the two
// of the pack's own, what a call must not carry, and what a downloaded file holds.
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/** How much of a downloaded text file a tester is shown. */
const SHOWN_CHARS = 4000;
/** The longest bare pause a tester gets, in seconds; a wait for text ends when the text shows. */
export const MAX_PAUSE_S = 5;
/** What fakes the state of the app or reads its code, and Playwright's other ways to record. */
const DENIED = new Set([
  'browser_run_code_unsafe', 'browser_evaluate', 'browser_annotate', 'browser_highlight', 'browser_hide_highlight', 'browser_resume',
  'browser_start_recording', 'browser_stop_recording', 'browser_start_tracing', 'browser_stop_tracing',
  'browser_video_chapter', 'browser_video_show_actions', 'browser_video_hide_actions',
]);
const RECORDS = new Set(['browser_start_video', 'browser_stop_video']);
/** Whether the tester gets this tool; `video`: its browser may record. */
export const isGiven = (tool: string, video: boolean) => !DENIED.has(tool) && (video || !RECORDS.has(tool));

/** Whether a call does something a video shows; the others only look at the page. */
export const isSeen = (tool: string) => !/^browser_(?:stop_video|snapshot|take_screenshot|find|console_messages|network_requests?)$/.test(tool);

/** How long each request for data waits on the slow network. */
const SLOW_DATA_MS = 2000;
export const SLOW_NETWORK = 'browser_slow_network';
export const VIEW_ORIGINAL = 'view_original';
/** The pack's own tools, as the tester's client lists them. */
export const OWN_TOOLS = [
  {
    name: SLOW_NETWORK,
    description: `Slows the app's requests for data (fetch, XHR) by ${SLOW_DATA_MS / 1000} s each, in every tab, until it is turned off. The page and its scripts load at full speed.`,
    inputSchema: { type: 'object', properties: { on: { type: 'boolean', description: 'true to slow it, false to go back to full speed' } }, required: ['on'] },
  },
  {
    name: VIEW_ORIGINAL,
    description: 'Shows a picture of the original a scenario tells you to compare the window with.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The file name the scenario gives' } }, required: ['name'] },
  },
];

/** The Playwright code behind browser_slow_network. */
export const slowNetworkCode = (on: boolean) =>
  `async (page) => { const context = page.context(); await context.unrouteAll({ behavior: 'ignoreErrors' }); ${on
    ? `await context.route('**/*', async route => { if (['fetch', 'xhr'].includes(route.request().resourceType())) await new Promise(resolve => setTimeout(resolve, ${SLOW_DATA_MS})); await route.fallback(); }); return 'The network is slow now.';`
    : "return 'The network is at full speed.';"} }`;

/** What is wrong with a call of the tester's, or ''. */
export function refusal(tool: string, args: Record<string, unknown>): string {
  if (tool === 'browser_drop' && args.data) return 'only files you were given may be dropped: pass their `paths`, never `data`';
  if (tool === 'browser_navigate' && !/^(?:https?:|about:blank$)/i.test(String(args.url ?? ''))) return 'only an http address can be opened';
  return '';
}

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
/** The picture of this name in `folder`, as an answer's content; throws on a name that is none. */
export function picture(name: string, folder: string): { type: 'image'; data: string; mimeType: string } {
  const mimeType = TYPES[name.split('.').at(-1)?.toLowerCase() ?? ''];
  if (!mimeType || /[/\\\0]/.test(name)) throw new Error(`"${name}" is not the name of a picture`);
  return { type: 'image', data: readFileSync(resolve(folder, name)).toString('base64'), mimeType };
}

/** What the files an answer says were downloaded hold: the tester has no other way to look into them. */
export function downloads(answer: string, root: string): string {
  return [...answer.matchAll(/^- Downloaded file .* to "(.+)"$/gm)]
    .map(([, path = '']) => {
      // Only a file the browser saved in QA's folder.
      if (relative(root, resolve(root, path)).startsWith('..')) return '';
      try {
        return `The downloaded file ${resolve(root, path)} ${held(readFileSync(resolve(root, path)))}`;
      } catch (error) {
        return `The downloaded file ${path} could not be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    })
    .filter(Boolean)
    .join('\n\n');
}
function held(bytes: Buffer): string {
  const size = `has ${bytes.length} bytes`;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes('\0')) return `${size}${text.length > SHOWN_CHARS ? `; its first ${SHOWN_CHARS} characters` : ''}:\n${text.slice(0, SHOWN_CHARS)}`;
  } catch {
    // Not text: said below.
  }
  return `${size}, is not text and begins with ${JSON.stringify(bytes.subarray(0, 8).toString('latin1'))}.`;
}

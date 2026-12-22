// What the QA guard adds to Playwright's test MCP server: the browser tools that server lists but
// does not run, which the guard runs as fixed Playwright code or hides, what a downloaded file
// holds, and the longest bare pause.
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/** How much of a downloaded text file a tester is shown. */
const SHOWN_CHARS = 4000;
/** The longest bare pause a tester gets, in seconds; a wait for text ends when the text shows. */
export const MAX_PAUSE_S = 5;
/**
 * Browser tools the test server lists but does not run (Playwright's skill-only ones and those of
 * capabilities it leaves off), which the guard does not run either: hidden from the tester.
 */
export const UNRUN = new Set([
  'browser_check', 'browser_uncheck', 'browser_press_sequentially', 'browser_console_clear', 'browser_network_clear',
  'browser_webmcp_call', 'browser_webmcp_list', 'browser_get_config', 'browser_annotate', 'browser_highlight',
  'browser_hide_highlight', 'browser_resume', 'browser_start_tracing', 'browser_stop_tracing', 'browser_video_chapter',
  'browser_video_hide_actions', 'browser_video_show_actions', 'browser_pdf_save', 'browser_route_list', 'browser_cookie_get',
  'browser_cookie_list', 'browser_localstorage_get', 'browser_localstorage_list', 'browser_sessionstorage_get',
  'browser_sessionstorage_list', 'browser_storage_state',
]);

const number = (value: unknown, fallback?: number): number => {
  const n = value === undefined ? fallback : Number(value);
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('a coordinate or count is not a number');
  return n;
};
const button = (value: unknown) => {
  const name = value ?? 'left';
  if (name !== 'left' && name !== 'right' && name !== 'middle') throw new Error('button is left, right or middle');
  return `{ button: '${name}' }`;
};

/**
 * The Playwright code the guard runs for a listed tool the test server does not run: built from
 * the tool's own arguments, numbers and names only, never code of the tester's.
 */
export function ownCode(name: string, args: Record<string, unknown> = {}): string | undefined {
  const body = (() => {
    switch (name) {
      case 'browser_reload':
        return 'await page.reload();';
      case 'browser_navigate_forward':
        return 'await page.goForward();';
      case 'browser_mouse_move_xy':
        return `await page.mouse.move(${number(args.x)}, ${number(args.y)});`;
      case 'browser_mouse_down':
        return `await page.mouse.down(${button(args.button)});`;
      case 'browser_mouse_up':
        return `await page.mouse.up(${button(args.button)});`;
      case 'browser_mouse_click_xy':
        return `await page.mouse.click(${number(args.x)}, ${number(args.y)}, { ...${button(args.button)}, clickCount: ${number(args.clickCount, 1)}, delay: ${number(args.delay, 0)} });`;
      case 'browser_mouse_drag_xy':
        return `await page.mouse.move(${number(args.startX)}, ${number(args.startY)}); await page.mouse.down(); await page.mouse.move(${number(args.endX)}, ${number(args.endY)}, { steps: 10 }); await page.mouse.up();`;
      case 'browser_mouse_wheel':
        return `await page.mouse.wheel(${number(args.deltaX, 0)}, ${number(args.deltaY, 0)});`;
      case 'browser_keydown':
      case 'browser_keyup':
        if (typeof args.key !== 'string' || !args.key) throw new Error('key is the name of a key');
        return `await page.keyboard.${name === 'browser_keydown' ? 'down' : 'up'}(${JSON.stringify(args.key)});`;
      default:
        return undefined;
    }
  })();
  return body && `async (page) => { ${body} }`;
}

/** What the files an answer says were downloaded hold: the tester has no other way to look into them. */
export function downloads(answer: string, root: string): string {
  return [...answer.matchAll(/^- Downloaded file .* to "(.+)"$/gm)]
    .map(([, path = '']) => {
      // Only a file the browser saved in the QA project.
      if (relative(root, resolve(root, path)).startsWith('..')) return '';
      try {
        return `The downloaded file ${path} ${held(readFileSync(resolve(root, path)))}`;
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

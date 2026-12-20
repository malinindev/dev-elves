// What the QA guard adds to Playwright's test MCP server: the browser tools that server lists but
// does not run, which the guard runs as fixed Playwright code or hides, and the longest bare pause.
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

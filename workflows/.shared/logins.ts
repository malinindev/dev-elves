// Whether a login the run cannot do without has expired, asked when a step failed and before one
// that is Codex's own, whose failure would end the run: the run then stops at that step and says where
// to sign in, instead of going on without it.
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const LOGINS = [
  { name: 'GitHub', check: ['gh', 'auth', 'status', '--active'], signIn: 'gh auth login' },
  // `codex login status` reads only what is stored: a session the server ended still looks signed in.
  { name: 'Codex', check: ['codex', 'exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', 'Reply with OK.'], signIn: 'codex login' },
];
/** The words of a login that is gone. A network that fails says something else, and another try may help. */
const GONE = /not logged in|no longer valid|token (?:in \S+ )?is invalid|token could not be refreshed|(?:sign|log) ?in again|expired|unauthori[sz]ed|\b401\b/i;

/** What to sign in to on this machine, or ''. */
export function expiredLogin(): string {
  const gone = LOGINS.filter(({ check: [command = '', ...args] }) => {
    // Out of the checkout, whose instructions the call would read; with an open input Codex waits for it.
    const asked = spawnSync(command, args, { cwd: tmpdir(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
    return !asked.error && asked.status !== 0 && GONE.test(`${asked.stdout}${asked.stderr}`);
  });
  return gone.map(({ name, signIn }) => `The ${name} login has expired: run \`${signIn}\` on the machine of this run.`).join(' ');
}

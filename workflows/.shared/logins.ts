// Whether a login the run cannot do without has expired, asked when a step failed: the run then
// stops at that step and says where to sign in, instead of going on without it.
import { spawnSync } from 'node:child_process';

const LOGINS = [
  { name: 'GitHub', check: ['gh', 'auth', 'status', '--active'], signIn: 'gh auth login' },
  { name: 'Codex', check: ['codex', 'login', 'status'], signIn: 'codex login' },
];
/** The words of a login that is gone. A network that fails says something else, and another try may help. */
const GONE = /not logged in|no longer valid|token (?:in \S+ )?is invalid|expired|unauthori[sz]ed|\b401\b/i;

/** What to sign in to on this machine, or ''. */
export function expiredLogin(): string {
  const gone = LOGINS.filter(({ check: [command = '', ...args] }) => {
    const asked = spawnSync(command, args, { encoding: 'utf8', timeout: 60_000 });
    return !asked.error && asked.status !== 0 && GONE.test(`${asked.stdout}${asked.stderr}`);
  });
  return gone.map(({ name, signIn }) => `The ${name} login has expired: run \`${signIn}\` on the machine of this run.`).join(' ');
}

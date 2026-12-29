// The checkout a run works in when Archon did not make it for that run: the chat's own git worktree, or
// the one the stage before left. Archon prepares only a checkout it creates, so this does here what it
// does there. All of it is about the current directory, the top of that checkout.
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { commitOf, git, within } from './git-stack.ts';

const CONFIG = join('.archon', 'config.yaml');
const SETTINGS = join('.archon', 'packs', 'malinindev.dev-elves.yaml');
/** Archon's own limit for a command of `postCreate`. */
const COMMAND_MS = 300_000;

type Worktree = { baseBranch?: string; path?: string; copyFiles?: string[]; postCreate?: string[]; postCreateTimeout?: number };

const gitDir = () => git('rev-parse', '--absolute-git-dir');
const commonDir = () => git('rev-parse', '--path-format=absolute', '--git-common-dir');
/** The repository's main checkout, where a person's settings and local files are. */
export const mainCheckout = () => dirname(commonDir());
export const isMain = () => gitDir() === commonDir();
const isTracked = (file: string) => git('ls-files', file) !== '';

/** `worktree:` of the project's `.archon/config.yaml`: this checkout's when git tracks it, else the one kept in the main checkout only. */
export function worktreeSettings(main: string): Worktree {
  const file = isTracked(CONFIG) ? CONFIG : join(main, CONFIG);
  const config = existsSync(file) ? (Bun.YAML.parse(readFileSync(file, 'utf8')) as { worktree?: Worktree } | null) : null;
  return config?.worktree ?? {};
}

const isSame = (one: string, other: string) => existsSync(one) && statSync(one).isFile() && statSync(other).isFile() && readFileSync(one).equals(readFileSync(other));
/** The files whose changes are nowhere but here. A new file the main checkout has just the same is a copy of it. */
export function uncommitted(main: string): string[] {
  const files = (...args: string[]) => git(...args).split('\0').filter(Boolean);
  // The index apart: a staged change whose file was put back since is in nothing else.
  const changed = new Set([...files('diff', '-z', '--name-only', 'HEAD'), ...files('diff', '-z', '--name-only', '--cached')]);
  return [...changed, ...files('ls-files', '-z', '--others', '--exclude-standard').filter(file => !isSame(join(main, file), file))];
}

/**
 * Moves the branch to the newest commit of the base branch, unless it has commits of its own; says whether it moved.
 * Throws when that would write over a local file git ignores here and the base branch now has.
 */
export function catchUp(base: string): boolean {
  try {
    git('fetch', '--quiet', 'origin', base);
  } catch (error) {
    console.error(`Warning, not an error: the work starts on the commit that is here. ${error}`);
    return false;
  }
  const newest = commitOf('FETCH_HEAD');
  if (commitOf('HEAD') === newest || !within('HEAD', newest)) return false;
  git('merge', '--quiet', '--ff-only', '--no-overwrite-ignore', newest);
  return true;
}

/** Archon reads the pack's settings from the run's checkout. A copy there is as old as the run that needed it; a file git tracks is a part of the branch. */
export function renewSettings(main: string) {
  if (!existsSync(join(main, SETTINGS)) || isTracked(SETTINGS)) return;
  mkdirSync(dirname(SETTINGS), { recursive: true });
  copyFileSync(join(main, SETTINGS), SETTINGS);
}

/** Gives the checkout the project's local files and dependencies, `copyFiles` and `postCreate`. A file that is there already stays as it is. */
export function setUp(main: string) {
  const { copyFiles = [], postCreate = [], postCreateTimeout = COMMAND_MS } = worktreeSettings(main);
  for (const file of copyFiles) {
    const from = join(main, file);
    const inside = relative(main, from);
    if (!inside || inside.startsWith('..') || !existsSync(from)) continue;
    mkdirSync(dirname(inside), { recursive: true });
    if (statSync(from).isDirectory()) cpSync(from, inside, { recursive: true, force: false });
    else if (!existsSync(inside)) copyFileSync(from, inside);
  }
  renewSettings(main);
  for (const command of postCreate) {
    const done = spawnSync('bash', ['-c', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: postCreateTimeout, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 });
    if (done.status !== 0) throw new Error(`\`${command}\` of worktree.postCreate failed in ${process.cwd()}: ${done.error?.message ?? ''}\n${`${done.stdout}${done.stderr}`.trim().split('\n').slice(-15).join('\n')}`);
  }
}

/** The checkout's own branch, and those its runs made: from one of these the next start goes back, however the run ended. */
type Branches = { own: string; made: string[] };
const branchesFile = () => join(gitDir(), 'dev-elves.json');
export const readBranches = (): Branches => (existsSync(branchesFile()) ? (JSON.parse(readFileSync(branchesFile(), 'utf8')) as Branches) : { own: '', made: [] });
export const noteBranches = (own: string, made: string[]) => writeFileSync(branchesFile(), JSON.stringify({ own, made: [...new Set([...readBranches().made, ...made])] } satisfies Branches));

/** Whether Archon made this checkout, by its own mark in it: it deletes no other. */
export const isArchons = () => existsSync(join(gitDir(), 'archon-creation-id'));
const LOCK = 'dev-elves: its work is not over';
const lockFile = () => join(gitDir(), 'locked');
/** Keeps git, and so Archon, from deleting the checkout. */
export function lock() {
  if (!existsSync(lockFile())) git('worktree', 'lock', '--reason', LOCK, '.');
}
/** Takes that lock off; one somebody else put there stays. */
export function unlock() {
  if (existsSync(lockFile()) && readFileSync(lockFile(), 'utf8').trim() === LOCK) git('worktree', 'unlock', '.');
}

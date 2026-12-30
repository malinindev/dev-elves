// What the scripts that start runs ask Archon, from the product repository's main checkout.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

export type Project = { id: string; key: string; path: string; baseBranch: string | null };

/** The JSON a command of Archon prints; throws when it fails. */
export function archonJson<T>(main: string, ...args: string[]): T {
  const done = spawnSync('archon', [...args, '--json'], { cwd: main, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  if (done.status !== 0) throw new Error(`\`archon ${args.slice(0, 2).join(' ')}\` failed: ${(done.stderr || done.stdout || done.error?.message || '').trim().slice(-2000)}`);
  return JSON.parse(done.stdout) as T;
}

/** The project of this main checkout; throws when nobody has set it up. */
export function projectOf(main: string): Project {
  const project = archonJson<{ projects: Project[] }>(main, 'project', 'list').projects.find(each => each.path === realpathSync(main));
  if (!project) throw new Error(`${main} is not set up for dev-elves: run /elf-setup-repo first.`);
  return project;
}

/** The arguments that start a workflow of the pack; from a checkout of the pack (`--source`) its workflows have no publisher in their names. */
export const startOf = (workflow: string, flags: string[]) => (flags.includes('--source') ? ['workflow', 'try', '--workflow', workflow] : ['workflow', 'run', '--workflow', `malinindev/dev-elves:${workflow}`]);

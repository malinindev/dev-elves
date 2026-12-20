// Every push a gate of the repository refused, kept so code a gate refused is never pushed again:
// a gate may let a second push of the same commits through.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** `state`: the pushed history (pushedState); `tree` alone in a refusal a pack before 0.12.1 recorded. */
type Refusal = { tree: string; state?: string; refusal: string };
/** The commit the final checks accepted, which delivery compares the published code with. */
export const VALIDATED_FILE = () => join(process.env.ARTIFACTS_DIR ?? '', 'check', 'validated');
const refusalsFile = () => join(process.env.ARTIFACTS_DIR ?? '', 'ship', 'refused.json');

/**
 * What a push carries, as far as a gate can tell: the tree and message of each commit the run
 * added after `base`, its start commit (first parents), leaving out commits that change no file.
 * A fix of a commit message or a move of a fix into a lower pull request of the stack changes
 * commits, so it is a new state though the top tree stays; an empty commit on top of refused code
 * is not, and neither is a move of only the boundaries between pull requests.
 */
export function pushedState(base: string): string {
  const log = execFileSync('git', ['log', '--no-show-signature', '--first-parent', '--reverse', '--format=%T%x1f%B%x1e', `${base}..HEAD`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const commits = log.split('\x1e').map(c => c.trim()).filter(Boolean).map(c => c.split('\x1f'));
  const baseTree = execFileSync('git', ['rev-parse', `${base}^{tree}`], { encoding: 'utf8' }).trim();
  const changing = commits.filter(([tree], i) => tree !== (i === 0 ? baseTree : commits[i - 1][0]));
  return createHash('sha256').update(JSON.stringify(changing)).digest('hex');
}
const headTree = () => execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();

/**
 * Every push a gate of the repository refused, oldest first: the state it refused and the
 * gate's output. Delivery writes it when the gate refuses, before anything else can stop the run,
 * and code a gate refused is never pushed again: a gate may let a second push of the same commits
 * through.
 */
export const refusals = (): Refusal[] => (existsSync(refusalsFile()) ? (JSON.parse(readFileSync(refusalsFile(), 'utf8')) as Refusal[]) : []);
export function addRefusal(refusal: Refusal) {
  mkdirSync(dirname(refusalsFile()), { recursive: true });
  writeFileSync(`${refusalsFile()}.tmp`, JSON.stringify([...refusals(), refusal], null, 2));
  renameSync(`${refusalsFile()}.tmp`, refusalsFile());
}
/**
 * Records the refusal a delivery step saved in `ship/refusal.md` against the code checked out now
 * (the commits after `base`, the run's start commit),
 * keeping the gate's output under a name of its own; without that file, the note stands for it.
 * The file goes only once the refusal is on record, so a run stopped in between records it again.
 */
export function recordRefusal(note: string, base: string): string {
  const ship = join(process.env.ARTIFACTS_DIR ?? '', 'ship');
  const saved = join(ship, 'refusal.md');
  const kept = join(ship, `refusal-${Date.now()}.md`);
  if (existsSync(saved)) copyFileSync(saved, kept);
  const output = existsSync(kept) ? kept : note;
  addRefusal({ tree: headTree(), state: pushedState(base), refusal: output });
  rmSync(saved, { force: true });
  return output;
}
/** The gate's output for the state checked out now, when a gate refused it, else an empty string. */
export function refusalOfHead(base: string): string {
  const state = pushedState(base);
  const tree = headTree();
  return refusals().filter(r => (r.state ? r.state === state : r.tree === tree)).at(-1)?.refusal ?? '';
}

/** The findings a fix gets for a push a gate of the repository refused: the gate's output. */
export function gateFindings(refusal: string): string {
  const dir = join(process.env.ARTIFACTS_DIR ?? '', 'check');
  const file = join(dir, `findings-${Date.now()}.md`);
  mkdirSync(dir, { recursive: true });
  const output = existsSync(refusal) ? `It is in ${refusal}: read all of it.` : `It said:\n\n${refusal}`;
  writeFileSync(file, `A gate of the repository (a git hook, or a hook of Claude Code or Codex on the push) refused the push of the pull requests, so the change is not published as it is. Fix every finding it names, in the commits that wrote those lines, as the rules of this step say: each fix moves to the pull request of the commit it fixes. Fix each class of finding across the whole change, not only the lines named. A finding you judge wrong is kept only as the rules of this step say for a dispute. Never turn the gate off or get around it. ${output}\n`);
  return file;
}

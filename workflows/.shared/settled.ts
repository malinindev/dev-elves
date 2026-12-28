// What /elf-pr is done with in a pull request and GitHub has no mark for: a comment outside threads, the
// last word of a thread, a red check, a conflict. Kept by id in a file on this machine.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** A link to a pull request, whatever page of it: the owner, the repository and the number. */
export const LINK = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]\S*)?$/;

/** What a comment is settled by: once it is edited it is another one. */
export const keyOf = (comment: { id: string; edited?: string | null }) => (comment.edited ? `${comment.id}@${comment.edited}` : comment.id);

const file = (link: string) => join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'dev-elves', `${(LINK.exec(link) ?? []).slice(1, 4).join('-').toLowerCase()}.json`);
export const settledOf = (link: string) => new Set(existsSync(file(link)) ? (JSON.parse(readFileSync(file(link), 'utf8')) as string[]) : []);
export function settle(link: string, ids: string[]) {
  mkdirSync(dirname(file(link)), { recursive: true });
  writeFileSync(file(link), JSON.stringify([...new Set([...settledOf(link), ...ids])]));
}

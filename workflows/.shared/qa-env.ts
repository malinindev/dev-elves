// What blind QA needs besides the app: a way to sign in (qa_login) and files to add (qa_fixtures).
// Shared by the QA start step and the preflight, which checks the same before a run starts.
import { lstatSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const SECRET = /\$([A-Z_][A-Z0-9_]*)/g;
const MAX_FIXTURES = 200;

/** The sign-in text the tester reads: each `$NAME` becomes `NAME`, the name it types for that value. */
export const loginText = (text: string) => text.replace(SECRET, '$1');

/** The values of the variables the sign-in text names, and the names the environment does not set. */
export function loginSecrets(text: string, env: NodeJS.ProcessEnv = process.env): { secrets: Record<string, string>; missing: string[] } {
  const names = [...new Set([...text.matchAll(SECRET)].map(match => match[1]))];
  return {
    secrets: Object.fromEntries(names.filter(name => env[name]).map(name => [name, env[name] ?? ''])),
    missing: names.filter(name => !env[name]),
  };
}

/**
 * The files of the fixture folders (comma- or line-separated, inside `root`), at most 200, with
 * what is wrong with the list: a folder outside the repository, one it does not have, one with no
 * files. Hidden files and symbolic links are left out, so a link cannot hand the browser a file
 * from elsewhere.
 */
export function fixtureFiles(folders: string, root = process.cwd()): { files: string[]; problems: string[]; truncated: boolean } {
  const listed = folders.split(/[,\n]/).map(folder => folder.trim()).filter(Boolean);
  const files: string[] = [];
  const problems: string[] = [];
  let truncated = false;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue;
      const path = join(dir, name);
      const entry = lstatSync(path);
      if (entry.isDirectory()) walk(path);
      else if (!entry.isFile()) continue;
      else if (files.length >= MAX_FIXTURES) truncated = true;
      else files.push(path);
    }
  };
  for (const folder of listed) {
    const path = resolve(root, folder);
    const inside = relative(root, path);
    const kind = (() => { try { return lstatSync(path); } catch { return undefined; } })();
    if (isAbsolute(folder) || inside.startsWith('..') || isAbsolute(inside)) problems.push(`${folder} is outside the repository.`);
    else if (!kind?.isDirectory()) problems.push(`${folder} is not a folder of the checkout.`);
    else {
      const before = files.length;
      walk(path);
      if (files.length === before && !truncated) problems.push(`${folder} has no files.`);
    }
  }
  return { files, problems, truncated };
}

// What blind QA needs besides the app: a way to sign in (qa_login) and files to add (qa_fixtures).
// Shared by the QA start step and the preflight, which checks the same before a run starts.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

/** The files of the fixture folders (comma- or line-separated, relative to `root`), and the folders that do not exist. */
export function fixtureFiles(folders: string, root = process.cwd()): { files: string[]; missing: string[] } {
  const listed = folders.split(/[,\n]/).map(folder => folder.trim()).filter(Boolean);
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.') || files.length >= MAX_FIXTURES) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  const missing = listed.filter(folder => !existsSync(resolve(root, folder)) || !statSync(resolve(root, folder)).isDirectory());
  for (const folder of listed.filter(f => !missing.includes(f))) walk(resolve(root, folder));
  return { files, missing };
}

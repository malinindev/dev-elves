// The files blind QA may add (qa_fixtures). Shared by the QA start step and the preflight, which
// checks the same before a run starts.
import { copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

/**
 * Where the tester's files are: inside the run's checkout, the only place the tester's browser
 * tool (Playwright's test MCP server) reads files from, and hidden from git by a `.gitignore` of
 * its own, as Playwright hides its output folder.
 */
export const QA_FILES_DIR = () => join(process.cwd(), '.ew-qa-files');

/** Empties the folder of the tester's files, keeping it out of git. */
export function resetQaFiles(): string {
  const files = QA_FILES_DIR();
  rmSync(files, { recursive: true, force: true });
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, '.gitignore'), '*\n');
  return files;
}

/** Copies the fixture files into `<files>/repo/`, under their paths in the repository; returns the copies. */
export function stageFixtures(fixtures: string[], files: string): string[] {
  return fixtures.map(file => {
    if (!lstatSync(file).isFile()) throw new Error(`${file} is no longer a plain file`);
    const copy = join(files, 'repo', relative(process.cwd(), file));
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(file, copy);
    return copy;
  });
}

const MAX_FIXTURES = 200;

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
  /** Counts the files under `dir`, keeping the first MAX_FIXTURES of all folders. */
  const walk = (dir: string): number => {
    let found = 0;
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue;
      const path = join(dir, name);
      const entry = lstatSync(path);
      if (entry.isDirectory()) found += walk(path);
      else if (!entry.isFile()) continue;
      else {
        found += 1;
        if (files.length < MAX_FIXTURES) files.push(path);
        else truncated = true;
      }
    }
    return found;
  };
  const real = (path: string) => { try { return realpathSync(path); } catch { return undefined; } };
  const top = real(root) ?? root;
  for (const folder of listed) {
    // By the real path: a link anywhere on the way could lead out of the repository.
    const path = real(resolve(root, folder));
    const inside = path === undefined ? relative(root, resolve(root, folder)) : relative(top, path);
    if (isAbsolute(folder) || inside.startsWith('..') || isAbsolute(inside)) problems.push(`${folder} is outside the repository.`);
    else if (!path || !lstatSync(path).isDirectory()) problems.push(`${folder} is not a folder of the checkout.`);
    else if (walk(path) === 0) problems.push(`${folder} has no files.`);
  }
  return { files, problems, truncated };
}

// The files blind QA may add: those of qa_fixtures, the scenarios' own and those in `qa/made`. Shared
// by the QA start step, the plan's start and result, and the check of the machine (check-machine).
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { MADE_DIR } from './qa-app.ts';

/**
 * Empties the folder of the tester's files, `files/` of QA's folder `project`, and returns it. The
 * tester's browser runs in QA's folder and reads files only inside it.
 */
export function resetQaFiles(project: string): string {
  const files = join(project, 'files');
  rmSync(files, { recursive: true, force: true });
  mkdirSync(files, { recursive: true });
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

/** The folder of the text files a scenario adds, inside the one of the tester's files. */
export const ownFolder = (scenario: string) => join('scenarios', scenario.replace(/[^\w.-]/g, '_'));

/** The names of the files in `qa/made`, which every start of QA copies for the testers. */
export const madeFiles = (): string[] =>
  existsSync(MADE_DIR()) ? readdirSync(MADE_DIR(), { withFileTypes: true }).filter(entry => entry.isFile() && !entry.name.startsWith('.')).map(entry => entry.name) : [];

/**
 * The files a scenario needs and its tester does not get. `given`: what the testers get, as paths
 * inside the folder of their files, whether they are there already or will be.
 */
export const missingFiles = (scenario: string, needs: string[], given: string[]): string[] =>
  needs.filter(name => ![join('repo', normalize(name)), join(ownFolder(scenario), name), join('made', basename(name))].some(path => given.includes(path)));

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

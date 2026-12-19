// Moves each fix this run made for an earlier commit (a move: the build's pending ones and this
// round's fix's) to the end of the stack's pull request that holds that commit, so every pull
// request passes its checks alone. History is rewritten with git plumbing (merge-tree,
// commit-tree): the top's code stays byte for byte the same, and each pull request whose code
// changed runs the project's checks with its commit checked out. All or nothing: a conflict, a
// different top, an emptied pull request or a failing check changes no branch, and the moves stay
// pending. Also records each pull request's last commit, where delivery cuts the stack.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { addMoves, type Move, read, type Slice, slices, type State, write } from '../../.shared/build-state.ts';
import type { FixedMoves } from '../../.shared/check-state.ts';
import { placingFile, restoreBranch } from '../../.shared/placing.ts';
import { checkCommands, runChecks } from '../../.shared/run-checks.ts';

type Status = 'nothing' | 'placed' | 'failed' | 'blocked';
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const layersFile = join(artifacts, 'build', 'layers.json');
// The record before the last placement, for a placement stopped before its branches moved.
const previousFile = join(artifacts, 'build', 'layers.previous.json');
// The last ref transaction: the value it set for each ref and the moves it placed. A placement
// stopped after the transaction, before it cleared those moves, would replay commits no longer on
// the branch; one whose transaction failed has no record.
const transactionFile = join(artifacts, 'build', 'placed.json');
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const tryGit = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8' });
const resolve = (ref: string) => {
  const answer = tryGit('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  return answer.status === 0 ? answer.stdout.trim() : '';
};
const tree = (commit: string) => git('rev-parse', `${commit}^{tree}`);
const short = (commit: string) => commit.slice(0, 10);

/**
 * The last commit of each pull request but the top one, bottom first, or null when they cannot be
 * told. After the first delivery: the published branches. Else the last placement's record, or the
 * one before it when that placement stopped before the branches moved. Else
 * from the build: a pull request ends where the next one's first unit started, which holds only
 * when the units were built pull request by pull request.
 */
function layerTips(all: Slice[], state: State, position: Map<string, number>, published: { head: string }[] | null): string[] | null {
  const ordered = (tips: string[]) => {
    const at = tips.map(t => position.get(t) ?? -1);
    return at.every((p, i) => p >= 0 && (i === 0 || p > at[i - 1])) && at.at(-1)! < position.size - 1 ? tips : null;
  };
  if (published) return published.length === all.length ? ordered(published.slice(0, -1).map(pr => resolve(`refs/heads/${pr.head}`))) : null;
  for (const file of [layersFile, previousFile].filter(f => existsSync(f))) {
    const saved = ordered((JSON.parse(readFileSync(file, 'utf8')) as { tip: string }[]).map(l => l.tip));
    if (saved && saved.length === all.length - 1) return saved;
  }
  const started = all.flatMap((slice, k) =>
    slice.units.map(id => {
      const sha = state.units.find(u => u.id === id)?.start_sha ?? '';
      return { k, at: sha === input('base') ? -1 : (position.get(sha) ?? Number.NaN) };
    }),
  );
  if (started.some(s => Number.isNaN(s.at))) return null;
  started.sort((a, b) => a.at - b.at || a.k - b.k);
  if (started.some((s, i) => i > 0 && s.k < started[i - 1].k)) return null;
  const list = [...position.keys()];
  const firsts = all.slice(1).map((_, k) => Math.min(...started.filter(s => s.k === k + 1).map(s => s.at)));
  return firsts.some(at => at < 0) ? null : ordered(firsts.map(at => list[at]));
}

/** A copy of `commit` with another tree and parent: its author, date and message. */
function recommit(commit: string, newTree: string, parent: string): string {
  const [name, email, date] = git('show', '-s', '--format=%an%x00%ae%x00%ad', '--date=raw', commit).split('\0');
  const raw = git('cat-file', 'commit', commit);
  const message = raw.slice(raw.indexOf('\n\n') + 2);
  const made = spawnSync('git', ['commit-tree', newTree, '-p', parent], {
    input: `${message}\n`,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date },
  });
  if (made.status !== 0) throw new Error(`git commit-tree failed: ${made.stderr.trim()}`);
  return made.stdout.trim();
}

function place(): { status: Status; findings: string } {
  restoreBranch(placingFile(artifacts));
  const state = read();
  const fixed = JSON.parse(input('fixed') || 'null') as FixedMoves;
  const all = slices();
  const base = input('base');
  const list = git('rev-list', '--reverse', '--first-parent', `${base}..HEAD`).split('\n').filter(Boolean);
  const position = new Map(list.map((sha, i) => [sha, i]));
  // A move names a commit of this run and an earlier one it fixes.
  const placeable = (m: Move) => {
    const at = position.get(resolve(m.commit));
    const intoAt = position.get(resolve(m.into));
    return at !== undefined && intoAt !== undefined && intoAt < at;
  };
  if (fixed) {
    // The fixer of this round was told why earlier moves could not be placed: those it did not
    // list again are dropped. Until a fixer has seen them, they stay, across a continued run too.
    state.moves = (state.moves ?? []).filter(placeable);
    addMoves(state, fixed.moves);
    // Kept before anything else: a placement that fails leaves them pending for the next round.
    write(state);
  }
  if (existsSync(transactionFile)) {
    const done = JSON.parse(readFileSync(transactionFile, 'utf8')) as { refs: Record<string, string>; moves: Move[] };
    // Every ref where the transaction put it: a boundary-only move leaves HEAD where it was.
    if (Object.entries(done.refs ?? {}).every(([ref, value]) => resolve(ref) === value)) {
      const placed = new Set(done.moves.map(m => m.commit));
      state.moves = (state.moves ?? []).filter(m => !placed.has(resolve(m.commit) || m.commit));
      write(state);
    }
  }
  const pending = state.moves ?? [];
  const finish = (status: Status, findings: string, clear: boolean) => {
    if (clear && pending.length) write({ ...read(), moves: [] });
    return { status, findings };
  };
  const prsFile = join(artifacts, 'ship', 'prs.json');
  const published = existsSync(prsFile) ? (JSON.parse(readFileSync(prsFile, 'utf8')) as { head: string }[]) : null;
  if (all.length < 2 || published?.length === 1) return finish('nothing', pending.length ? 'One pull request: nothing to move.' : '', true);
  if (git('rev-list', '--merges', `${base}..HEAD`)) {
    return pending.length ? finish('blocked', 'The branch has merge commits, so the fixes cannot move to their pull requests.', false) : finish('nothing', '', false);
  }
  const tips = layerTips(all, state, position, published);
  if (!tips) {
    return pending.length
      ? finish('blocked', `The pull requests of the stack cannot be told from the build, so these fixes cannot move to theirs: ${pending.map(m => `${short(m.commit)} (fixes ${short(m.into)})`).join(', ')}.`, false)
      : finish('nothing', '', false);
  }
  const layerOf = (at: number) => {
    const k = tips.findIndex(tip => at <= position.get(tip)!);
    return k < 0 ? tips.length : k;
  };
  const record = (layerTipsNow: string[], file = layersFile) => {
    mkdirSync(join(artifacts, 'build'), { recursive: true });
    writeFileSync(file, JSON.stringify(layerTipsNow.map((tip, k) => ({ name: all[k].name, tip })), null, 2));
  };

  const wrong = pending.filter(m => !placeable(m)).map(m => `${m.commit} (fixes ${m.into})`);
  if (wrong.length) {
    return finish('failed', `These moves name no commit of this branch, or no earlier commit than the fix: ${wrong.join(', ')}. List each fix again with the earlier commit of this run it fixes, by its current hash; a move you do not list again is dropped.`, false);
  }

  // Each move, oldest fix first: its commit goes to the end of the pull request where the commit it
  // fixes ends up, so a fix of a fix follows it.
  const target = new Map<string, number>();
  const at = (ref: string) => position.get(resolve(ref))!;
  for (const move of [...pending].sort((a, b) => at(a.commit) - at(b.commit))) {
    const into = target.get(resolve(move.into)) ?? layerOf(at(move.into));
    if (into < layerOf(at(move.commit))) target.set(resolve(move.commit), into);
  }
  const layers = tips.map((_, k) => k).concat(tips.length);
  const order = layers.flatMap(k => list.filter(sha => (target.get(sha) ?? layerOf(position.get(sha)!)) === k));
  const emptied = layers.filter(k => !order.some(sha => (target.get(sha) ?? layerOf(position.get(sha)!)) === k));
  if (emptied.length) return finish('failed', `Moving the fixes would leave pull request ${all[emptied[0]].name} with no commits.`, false);

  // The new history from the first commit that moves, each commit applied as git cherry-pick would.
  // A fix that already follows the commits of its pull request moves only the boundary.
  const head = list.at(-1)!;
  const first = order.findIndex((sha, i) => sha !== list[i]);
  const fresh = new Map<string, string>();
  let parent = head;
  if (first >= 0) {
    parent = first === 0 ? base : order[first - 1];
    for (const sha of order.slice(first)) {
      const merged = tryGit('merge-tree', '--write-tree', `--merge-base=${sha}^`, parent, sha);
      // Exit 1 is a conflict; anything else is git failing (`--merge-base` needs git 2.40).
      if (merged.status !== 0 && merged.status !== 1) return finish('failed', `git merge-tree failed (git 2.40 or later is needed): ${merged.stderr.trim()}`, false);
      if (merged.status === 1) {
        const moved = [...target.keys()].map(short).join(', ');
        return finish('failed', `Moving ${moved} to the pull requests of the commits they fix conflicts at ${short(sha)} (${git('show', '-s', '--format=%s', sha)}):\n${merged.stdout.trim()}\nMake each fix apply at the end of its pull request, or fix it there another way.`, false);
      }
      parent = recommit(sha, merged.stdout.split('\n')[0].trim(), parent);
      fresh.set(sha, parent);
    }
    if (tree(parent) !== tree(head)) return finish('failed', 'Moving the fixes would change the code at the top of the stack, so nothing moved.', false);
  }
  const newTips = tips.map((_, k) => {
    const last = order.filter(sha => (target.get(sha) ?? layerOf(position.get(sha)!)) === k).at(-1)!;
    return fresh.get(last) ?? last;
  });
  if (newTips.every((tip, k) => tip === tips[k])) {
    record(tips);
    return finish('nothing', '', true);
  }
  const changed = tips.map((_, k) => k).filter(k => tree(newTips[k]) !== tree(tips[k]));

  // Each pull request whose code changed passes the project's checks before anything moves.
  if (changed.length) {
    const branch = tryGit('symbolic-ref', '--quiet', '--short', 'HEAD').stdout.trim();
    if (!branch) return finish('failed', 'The checkout is not on a branch, so the moved fixes cannot be checked.', false);
    if (git('status', '--porcelain', '--untracked-files=no')) return finish('failed', 'The checkout has uncommitted changes, so the moved fixes cannot be checked. Commit them where they belong.', false);
    mkdirSync(join(artifacts, 'check'), { recursive: true });
    writeFileSync(placingFile(artifacts), JSON.stringify({ branch }));
    let failure = '';
    try {
      for (const k of changed) {
        // Not forced: an untracked or ignored file in the way stops it rather than being overwritten.
        const out = tryGit('checkout', '--quiet', '--no-overwrite-ignore', '--detach', newTips[k]);
        if (out.status !== 0) {
          failure = `Cannot check out pull request ${all[k].name} with the moved fixes: ${out.stderr.trim()}`;
          break;
        }
        const checked = runChecks(checkCommands(input('verify_command'), input('integration_command') || input('verify_command')), `layer-${k + 1}`);
        // What the checks rewrote in tracked files does not reach the next pull request's checks.
        tryGit('reset', '--quiet', '--hard');
        if (!checked.passed) {
          failure = `Pull request ${all[k].name} fails the project's checks once the fixes for it move in (${checked.log}). Make the fixes work there.`;
          break;
        }
      }
    } finally {
      restoreBranch(placingFile(artifacts));
    }
    if (failure) return finish('failed', failure, false);
  }

  // The new layer record first: it counts only once the branches below point into the new history.
  // Until then the boundaries before it, kept aside, still do.
  record(tips, previousFile);
  record(newTips);
  const refs: Record<string, string> = { HEAD: parent };
  (published ?? []).slice(0, -1).forEach((pr, k) => {
    refs[`refs/heads/${pr.head}`] = newTips[k];
  });
  const updates = [
    `update HEAD ${parent} ${head}`,
    ...(published ?? []).slice(0, -1).map((pr, k) => `update refs/heads/${pr.head} ${newTips[k]} ${tips[k]}`),
  ];
  // `top_before`: the top's commit GitHub shows until the next push, which a continued run checks
  // before it takes the rewritten history over. Local commits not pushed yet, such as fixes of what
  // a gate refused, are not on GitHub, so it is the remote branch's commit when there is one.
  const topBranch = published?.at(-1)?.head;
  const remoteTop = topBranch ? spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${topBranch}`], { encoding: 'utf8' }).stdout.trim() : '';
  writeFileSync(transactionFile, JSON.stringify({ refs, top_before: remoteTop || head, moves: pending }, null, 2));
  const applied = spawnSync('git', ['update-ref', '-m', 'engineering-workflows: move fixes to their pull requests', '--stdin'], { input: `${updates.join('\n')}\n`, encoding: 'utf8' });
  if (applied.status !== 0) {
    // `update-ref --stdin` is all or nothing: no ref moved, so nothing was placed.
    rmSync(transactionFile, { force: true });
    record(tips);
    return finish('failed', `The branches could not move to the new history: ${applied.stderr.trim()}`, false);
  }
  const lines = [...target.entries()].map(([sha, k]) => `${short(sha)} (${git('show', '-s', '--format=%s', sha)}) to ${all[k].name}`);
  return finish('placed', [`Moved ${lines.join('; ')}.`, changed.length ? `Checked: ${changed.map(k => all[k].name).join(', ')}.` : ''].filter(Boolean).join(' '), true);
}

// Never throws: a failed step would end the whole validation loop.
let result: { status: Status; findings: string };
try {
  result = place();
} catch (error) {
  result = { status: 'failed', findings: `Moving the fixes to their pull requests failed: ${error instanceof Error ? error.message : String(error)}` };
}
emit({ moved: result.status === 'placed', status: result.status, findings: result.findings });

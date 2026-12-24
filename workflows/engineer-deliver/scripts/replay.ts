// Replays QA's recordings on the finished code, without a model: those asked for, and beside
// them the tests of scenarios known to fail, only to film what the reviewer will see. Videos of
// the scenarios that prove an acceptance criterion and screenshots of failures stay in qa/ for the
// pull request.
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { keyOf, read } from '../../.shared/journal.ts';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { type Recorded, replay, RESULTS_FILE } from '../../.shared/qa-replay.ts';

const dir = QA_DIR();
const journal = read();
const asked = new Set(input('scenarios').split(',').filter(Boolean));
const failing = new Set(journal.scenarios.filter(s => ['fail', 'unproven'].includes(s.status)).map(keyOf));
const recorded = existsSync(RESULTS_FILE()) ? (JSON.parse(readFileSync(RESULTS_FILE(), 'utf8')) as Recorded[]) : [];
const scenarios = existsSync(join(dir, 'scenarios.json')) ? (JSON.parse(readFileSync(join(dir, 'scenarios.json'), 'utf8')) as { id: string; main: boolean }[]) : [];
const main = new Set(scenarios.filter(s => s.main).map(s => s.id));

const settings = { apps: input('qa_apps'), command: input('qa_start_command'), ready_path: input('qa_ready_path'), seed: input('qa_seed_command'), base: journal.base, login: input('qa_login_test'), users: input('qa_users') };
const run = recorded.filter(r => r.test && (asked.has(keyOf(r)) || failing.has(keyOf(r))));
const { replayed, error } = await replay(settings, run, new Set([...main, ...run.filter(r => failing.has(keyOf(r))).map(r => r.id)]));
const name = (r: Recorded, ext: string) => join(dir, `${r.id}${r.device === 'desktop' ? '' : `-${r.device}`}.${ext}`);
for (const r of replayed) {
  for (const ext of ['webm', 'png']) rmSync(name(r, ext), { force: true });
  if (r.video && existsSync(r.video)) copyFileSync(r.video, name(r, 'webm'));
  if (!r.passed && r.screenshot && existsSync(r.screenshot)) copyFileSync(r.screenshot, name(r, 'png'));
}
const lines = replayed.map(r => `- ${r.id} (${r.device}): ${r.passed ? `passes${r.first_error ? `, on its second run; the first: ${r.first_error.split('\n')[0]}` : ''}` : `FAILS: ${r.error.split('\n')[0]}`}`);
writeFileSync(join(dir, 'replay.md'), `# Last replay of QA's recordings\n\n${error ? `${error}\n\n` : ''}${lines.join('\n') || 'No recording ran.'}\n`);
// When nothing ran (the apps did not start), that is no verdict on any recording.
const failed = replayed.filter(r => asked.has(keyOf(r)) && !r.passed && r.error !== error).map(r => ({ key: keyOf(r), error: r.error.split('\n')[0] ?? '' }));
const passed = replayed.filter(r => asked.has(keyOf(r)) && r.passed).map(keyOf);
emit({ error: error.slice(0, 1000), passed, failed });

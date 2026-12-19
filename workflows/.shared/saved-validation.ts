// The last validation that judged the code, which a later round, or a run continued with
// `--adopt`, takes instead of repeating it when nothing it judged has changed: the code (its tree,
// so moved commits do not matter), the documents the checks read, and the blind QA settings.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const QA_SETTINGS = ['qa_start_command', 'qa_apps', 'qa_devices', 'qa_ready_path', 'qa_login', 'qa_fixtures', 'qa_seed_command'] as const;
// Settings added in 0.11.0 count only when set, so a validation saved before them still matches.
const LATER = new Set<string>(['qa_login', 'qa_fixtures', 'qa_seed_command']);
export const savedFile = (artifacts: string) => join(artifacts, 'check', 'saved.json');
/** The text files the scenarios add, `[{ scenario, name, content }]`, as the plan gives them. */
export const SCENARIO_FILES = 'qa/scenario-files.json';

/** What a validation depends on, as one digest. */
export function fingerprint(artifacts: string, tree: string, settings: Record<string, string>): string {
  // build/carried.md: packs before 0.10.0 wrote it; it stays in the digest so their validations
  // still match in a continued run. This pack writes none, which reads as empty.
  const read = (file: string) => (existsSync(join(artifacts, file)) ? readFileSync(join(artifacts, file), 'utf8') : '');
  const documents = ['plan/approved-doc.md', 'plan/scenario-ids.json', 'doc.md', 'qa/scenarios.md', 'build/carried.md'].map(read);
  // The files the scenarios add (0.11.0) count only when there are any, as the later settings do.
  if (read(SCENARIO_FILES)) documents.push(read(SCENARIO_FILES));
  const qa = QA_SETTINGS.filter(name => !LATER.has(name) || settings[name]).map(name => (LATER.has(name) ? `${name}=${settings[name]}` : settings[name] ?? ''));
  return createHash('sha256').update(JSON.stringify({ tree, documents, qa })).digest('hex');
}

/** The outputs of the checks, as the verdict reads them; null for a check that did not run. */
export type SavedOutputs = {
  requirements: unknown;
  qa: { ran?: boolean; problem?: string; report?: string } | null;
};
export type Saved = { fingerprint: string; run: string; round: number; outputs: SavedOutputs };

// Whether this validation takes the last one instead of repeating it: when the code, the documents
// and the blind QA settings are the ones it judged. A round after a fix that changed nothing, a
// delivery that moved only commits, and a run continued with `--adopt` after it stopped in its
// final checks all take it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { emit, input } from 'archon:script';
import { fingerprint, QA_SETTINGS, type Saved, savedFile } from '../../.shared/saved-validation.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const file = savedFile(artifacts);
const saved = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Saved) : null;
const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
const settings = Object.fromEntries(QA_SETTINGS.map(name => [name, input(name)]));
// What this validation judges, kept with its outcome so a later one can tell whether it still holds.
const judged = fingerprint(artifacts, tree, settings);
const hit = saved !== null && saved.fingerprint === judged;
emit({ hit, saved: hit ? JSON.stringify(saved.outputs) : '', note: hit ? `The validation of run ${saved.run} judged this code; it is not repeated.` : '', fingerprint: judged });

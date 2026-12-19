// Whether this round takes the validation an earlier run finished (`--adopt` after a run stopped in
// its final checks) instead of repeating it: only in the first round, and only when the code, the
// documents and the blind QA settings are the ones it judged.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { emit, input } from 'archon:script';
import { fingerprint, QA_SETTINGS, type Saved, savedFile } from '../../.shared/saved-validation.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const previous = input('previous');
const file = savedFile(artifacts);
const saved = (!previous || previous === 'null') && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Saved) : null;
const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
const settings = Object.fromEntries(QA_SETTINGS.map(name => [name, input(name)]));
// What this round judges, kept with its outcome so a later run can tell whether it still holds.
const judged = fingerprint(artifacts, tree, settings);
const hit = saved !== null && saved.fingerprint === judged;
emit({ hit, saved: hit ? JSON.stringify(saved.outputs) : '', note: hit ? `The validation of run ${saved.run}, round ${saved.round}, judged this code; it is not repeated.` : '', fingerprint: judged });

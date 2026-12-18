// Before a revision a person asked for, keeps the version they saw beside the document
// (`<name>.prev.md`), so the change can be checked and shown on its own. Any other round clears
// an earlier copy and its diff.
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const document = join(process.env.ARTIFACTS_DIR ?? '', input('document'));
const previous = document.replace(/\.md$/, '.prev.md');
const revision = input('feedback').trim() !== '' && existsSync(document);

if (revision) {
  copyFileSync(document, previous);
} else {
  rmSync(previous, { force: true });
  rmSync(document.replace(/\.md$/, '.diff'), { force: true });
}
emit({ revision });

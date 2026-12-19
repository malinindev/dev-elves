// One folder for every scratch checkout of a test run, removed when the run ends: the tests make
// thousands, and /tmp is often a tmpfs with a limit on files.
import { afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.EW_TEST_ROOT = mkdtempSync(join(tmpdir(), 'ew-test-'));
afterAll(() => rmSync(process.env.EW_TEST_ROOT ?? '', { recursive: true, force: true }));

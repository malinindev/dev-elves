// Stops the app and turns the QA agent's answer into the report a person and the judge read.
// The QA agent has no file tools, so its findings arrive as structured output.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { stopApp } from '../../.shared/qa-app.ts';

type Result = { id: string; status: 'pass' | 'fail' | 'blocked'; observed: string };
type Answer = { results: Result[]; summary: string } | null;

stopApp();
const dir = join(process.env.ARTIFACTS_DIR ?? '', 'qa');
const text = input('answer');
const answer: Answer = text && text !== 'null' ? (JSON.parse(text) as Answer) : null;
const configured = input('configured') === 'true';

if (!configured) {
  emit({ ran: false, configured: false, passed: false, report: '' });
} else if (!answer) {
  emit({ ran: false, configured: true, passed: false, report: '' });
} else {
  const evidence = existsSync(dir) ? readdirSync(dir).filter(f => /\.(webm|mp4|png)$/.test(f)) : [];
  const lines = answer.results.map(r => `- **${r.id}: ${r.status.toUpperCase()}**. ${r.observed}`);
  const report = join(dir, 'report.md');
  writeFileSync(report, `# Blind QA\n\n${answer.summary}\n\n${lines.join('\n')}\n\nEvidence: ${evidence.join(', ') || 'none'}\n`);
  emit({ ran: true, configured: true, passed: answer.results.length > 0 && answer.results.every(r => r.status === 'pass'), report });
}

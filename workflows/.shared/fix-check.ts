// The verdict on a check of a fix, computed here rather than taken from the checker: the fix is
// clean only when the check settled every serious finding it was given and found nothing serious
// of its own. Its findings get IDs, so the next check can settle them in turn.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// `file`: where the finding is, relative to the repository; empty when it spans several files.
export type Serious = { id: string; title: string; file?: string };
type Disposition = { id: string; status: 'fixed' | 'justified' | 'open'; evidence: string };
type Finding = { severity: 'critical' | 'major' | 'minor'; issue: string; fix: string; file?: string };

/** A finding about documentation text only: Markdown, reStructuredText or AsciiDoc. */
export const aboutDocumentation = (finding: Serious) => /\.(md|mdx|rst|adoc)$/i.test(finding.file ?? '');
export type FixCheck = { resolved: Disposition[]; findings: Finding[] };

/** Judges one check and writes its report, the findings the next fix works from, to `reportPath`. */
export function judgeFix(given: Serious[], check: FixCheck, round: number, reportPath: string) {
  // Settled only when the check settled it with evidence and never also called it open.
  const settled = (id: string) => {
    const said = check.resolved.filter(d => d.id === id);
    return said.length > 0 && said.every(d => d.status !== 'open' && d.evidence.trim() !== '');
  };
  const open = given.filter(f => !settled(f.id));
  const found = check.findings.map((f, i) => ({ ...f, id: `C${round}-${i + 1}` }));
  const serious = [...open, ...found.filter(f => f.severity !== 'minor').map(f => ({ id: f.id, title: f.issue, ...(f.file ? { file: f.file } : {}) }))];
  const why = (id: string) => {
    const said = check.resolved.filter(d => d.id === id);
    return (said.find(d => d.status === 'open') ?? said[0])?.evidence || 'The check gave no disposition.';
  };
  const report = [
    ...open.map(f => `### OPEN ${f.id}: ${f.title}\n\nStill open after the fix. ${why(f.id)}\n`),
    ...found.map(f => `### ${f.severity.toUpperCase()} ${f.id}: ${f.issue}\n\nFix: ${f.fix}\n`),
  ].join('\n');
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, report || 'No findings.\n');
  return { clean: serious.length === 0, serious, minor: found.length - (serious.length - open.length) };
}

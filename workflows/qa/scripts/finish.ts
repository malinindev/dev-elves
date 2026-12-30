// The report of the browser check, which the agent in the chat passes on: the commit it is about, what
// does not work, what could not be checked and why, what works, and the videos. What kept QA from its work,
// such as an app that does not start, is never a scenario that does not work.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { readResults } from '../../.shared/qa-lanes.ts';
import { finishVideos, videoOf } from '../../.shared/qa-video.ts';
import { readScenarios } from '../../.shared/scenarios.ts';

/** What the block engineer-qa says of its round; null when it had nothing to check. */
const qa = latestOutput('check.qa__finish') as { ran: boolean; report: string; reason: string } | null;
/** Why the accounts were not free; '' when they were. */
const taken = String(latestOutput('check.turn')?.reason ?? '');

const results = readResults(join(QA_DIR(), 'results.json'));
// The block makes the videos for a pull request, of what works; here people want to see what does not.
await finishVideos(results.filter(r => r.status === 'fail'));
const titles = new Map(readScenarios().map(s => [s.id, s.title]));
const checks = input('checks').split(',').filter(Boolean).map(key => {
  const [id = '', device = ''] = [key.slice(0, key.lastIndexOf('@')), key.slice(key.lastIndexOf('@') + 1)];
  const { status, observed, looks } = results.find(r => r.id === id && r.device === device) ?? { status: 'blocked', observed: '', looks: [] };
  return { name: `**${titles.get(id) ?? id}**${device === 'desktop' ? '' : ` (${device})`}`, status, observed, looks, video: videoOf({ id, device }) };
});
const of = (status: string) => checks.filter(check => check.status === status);
const [failed, passed, blocked] = [of('fail'), of('pass'), of('blocked')];
const outcome = failed.length ? 'failed' : passed.length && !blocked.length ? 'passed' : 'incomplete';

const reason = input('reason') || taken || qa?.reason || (qa && !qa.ran ? 'The testers returned no result.' : '');
const counted = [
  `${passed.length} of ${checks.length} ${checks.length === 1 ? 'scenario works' : 'scenarios work'}`,
  ...(failed.length ? [`${failed.length} ${failed.length === 1 ? 'does' : 'do'} not`] : []),
  ...(blocked.length ? [`${blocked.length} could not be checked`] : []),
].join(', ');
const verdict = checks.length ? `${counted}.` : 'Nothing was checked.';
const commit = `Checked commit: \`${input('commit').slice(0, 10)}\`${input('pushed') === 'true' ? '' : ', which is not pushed yet'}.`;

const section = (heading: string, lines: string[]) => (lines.length ? [`## ${heading}\n\n${lines.join('\n')}`] : []);
const seen = ({ name, observed }: { name: string; observed: string }) => `- ${name}${observed ? `: ${observed.replace(/\s+/g, ' ').trim()}` : ''}`;
const report = join(process.env.ARTIFACTS_DIR ?? '', 'report.md');
writeFileSync(report, `${[
  `# Browser check of ${input('pr')}`,
  `${commit} ${verdict}`,
  ...(reason ? [`Why not everything was checked: ${reason}${qa && !qa.ran ? ` More: ${qa.report}` : ''}`] : []),
  ...section('Does not work', failed.map(seen)),
  ...section('Could not be checked', blocked.map(seen)),
  ...section('Works', passed.map(seen)),
  ...section('Looked wrong on the way', checks.flatMap(({ name, looks }) => looks.map(look => `- ${look} (in ${name})`))),
  ...section('Videos', checks.filter(({ video }) => existsSync(video)).map(({ name, video }) => `- ${name}: ${video}`)),
  ...(input('took') ? [`Time, tokens and cost: ${input('took')}.`] : []),
].join('\n\n')}\n`);
emit({ outcome, report, summary: `${commit} ${verdict}${reason ? ` ${reason}` : ''}` });

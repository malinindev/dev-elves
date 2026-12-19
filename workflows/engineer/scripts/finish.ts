// Engineering's result. Sends the item back to Specification when the input was not enough, at
// most max_returns times per item. Past the research, nothing waits for a person: the run ends
// with its pull requests published (ready, or with open remarks), not published when a gate of the
// repository kept refusing the push, or failed when it could not plan or publish the change.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, item, runId } from 'archon:script';

type Research = { enough: boolean; missing: string; summary: string } | null;
type Plan = { status: string; reason: string } | null;
type Check = { status: string; pr_urls: string[]; remarks: number; reason: string; summary: string } | null;
type Timing = { total: string } | null;
const parse = <T>(name: string): T => {
  const text = input(name);
  return (text && text !== 'null' ? JSON.parse(text) : null) as T;
};

const research = parse<Research>('research');
const plan = parse<Plan>('plan');
const check = parse<Check>('check');
const timing = parse<Timing>('timing');
const docPath = join(process.env.ARTIFACTS_DIR ?? '', 'doc.md');
const document = existsSync(docPath) ? readFileSync(docPath, 'utf8') : '';

function returns() {
  const runs = item()?.runs ?? [];
  const own = runs.find(r => r.id === runId())?.pack?.key;
  return runs.filter(r => r.pack?.key === own && r.pack?.workflow === 'engineer' && r.outcome === 'needs-spec').length;
}
function sendBack(why: string) {
  const parsed = Number.parseInt(input('max_returns'), 10);
  const limit = Number.isNaN(parsed) ? 2 : parsed;
  if (returns() >= limit) return { outcome: 'failed', summary: `Would go back to Specification a ${limit + 1}th time: ${why}` };
  return { outcome: 'needs-spec', summary: why };
}

let result: { outcome: string; summary: string };
if (research && !research.enough) result = sendBack(research.missing);
else if (plan && plan.status !== 'approved') result = { outcome: 'failed', summary: `Planning failed: ${plan.reason}` };
else if (check?.status === 'pr-ready') result = { outcome: 'pr-ready', summary: check.summary };
else if (check?.status === 'pr-with-remarks') result = { outcome: 'pr-with-remarks', summary: `${check.summary}\n${check.remarks} open remarks, in remarks.md and in the pull requests' descriptions unless noted above.` };
else if (check?.status === 'not-published') result = { outcome: 'not-published', summary: `${check.reason}\n${check.summary}`.trim() };
else result = { outcome: 'failed', summary: check?.reason || 'The run ended without publishing its pull requests.' };
if (timing?.total) result.summary = `${result.summary}\nTime and cost: ${timing.total}; by step in timing.md.`;

emit({ ...result, pr_urls: check?.pr_urls ?? [], document });

// Engineering's result. Sends the item back to Specification when the planner found the input not
// enough, at most max_returns times per item. Otherwise the run ends with its pull requests
// published (ready, or with open remarks), not published when the push did not go through, stopped
// when a person said so at the pause before anything was ready, or failed.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, item, runId } from 'archon:script';

type Plan = { status: string; reason: string } | null;
type Delivered = { status: string; pr_urls: string[]; remarks: number; reason: string; summary: string } | null;
type Timing = { total: string } | null;
const parse = <T>(name: string): T => {
  const text = input(name);
  return (text && text !== 'null' ? JSON.parse(text) : null) as T;
};

const plan = parse<Plan>('plan');
const delivered = parse<Delivered>('deliver');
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
if (plan?.status === 'needs-spec') result = sendBack(plan.reason);
else if (plan && plan.status !== 'approved') result = { outcome: 'failed', summary: `Planning failed: ${plan.reason}` };
else if (delivered?.status === 'pr-ready') result = { outcome: 'pr-ready', summary: delivered.summary };
else if (delivered?.status === 'pr-with-remarks') result = { outcome: 'pr-with-remarks', summary: `${delivered.summary}\n${delivered.remarks} open remarks, in remarks.md and in the pull requests' descriptions unless noted above.` };
else result = { outcome: delivered?.status ?? 'failed', summary: [delivered?.reason ?? 'The run ended without publishing its pull requests.', delivered?.summary].filter(Boolean).join('\n') };
if (timing?.total) result.summary = `${result.summary}\nTime, tokens and cost: ${timing.total}; by step in timing.md.`;

emit({ ...result, pr_urls: delivered?.pr_urls ?? [], document });

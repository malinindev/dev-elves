// Engineering's result. Sends the item back to Specification when the input was not enough or the
// specification cannot be built as written, at most max_returns times per item.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, item, runId } from 'archon:script';

type Research = { enough: boolean; missing: string; summary: string } | null;
type Plan = { status: string; reason: string } | null;
type Build = { status: string; reason: string } | null;
type Check = { status: string; pr_urls: string[]; reason: string; summary: string } | null;
const parse = <T>(name: string): T => {
  const text = input(name);
  return (text && text !== 'null' ? JSON.parse(text) : null) as T;
};

const research = parse<Research>('research');
const plan = parse<Plan>('plan');
const build = parse<Build>('build');
const check = parse<Check>('check');
const docPath = join(process.env.ARTIFACTS_DIR ?? '', 'doc.md');
const document = existsSync(docPath) ? readFileSync(docPath, 'utf8') : '';

function returns() {
  const runs = item()?.runs ?? [];
  const own = runs.find(r => r.id === runId())?.pack?.key;
  return runs.filter(r => r.pack?.key === own && r.pack?.workflow === 'engineer' && ['needs-spec', 'spec-change'].includes(r.outcome ?? '')).length;
}
function sendBack(outcome: 'needs-spec' | 'spec-change', why: string) {
  const parsed = Number.parseInt(input('max_returns'), 10);
  const limit = Number.isNaN(parsed) ? 2 : parsed;
  if (returns() >= limit) return { outcome: 'blocked', summary: `Would go back to Specification a ${limit + 1}th time: ${why}` };
  return { outcome, summary: why };
}

let result: { outcome: string; summary: string };
if (research && !research.enough) result = sendBack('needs-spec', research.missing);
else if (plan?.status === 'spec-change') result = sendBack('spec-change', plan.reason);
else if (plan?.status === 'stopped') result = { outcome: 'stopped', summary: plan.reason };
else if (plan && plan.status !== 'approved') result = { outcome: 'blocked', summary: `Planning blocked: ${plan.reason}` };
else if (build?.status === 'blocked') result = { outcome: 'blocked', summary: `Implementation blocked: ${build.reason}` };
else if (check?.status === 'pr-ready') result = { outcome: 'pr-ready', summary: check.summary };
else result = { outcome: 'blocked', summary: check?.reason || 'The run ended without a validated pull request.' };

emit({ ...result, pr_urls: check?.pr_urls ?? [], document });

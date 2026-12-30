// The scenarios of blind QA as they lie in its folder: `scenarios.json` says what each one is,
// `scenarios.md` has its steps under a heading of its own, and `scenario-files.json` the text files it
// adds. Engineering's plan writes them, and /elf-qa its own, often from those of such a plan.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { QA_DIR, SCENARIO_FILES } from './qa-app.ts';

type Listed = {
  id: string;
  /** The requirement or acceptance example it proves. */
  criterion: string;
  /** Its video is for people to watch; `place`: which of those videos it is, from 1, else 0. */
  main: boolean;
  place: number;
  title: string;
  devices: string[];
  /** The units of the plan it exercises. */
  units: string[];
  /** The files it adds. */
  needs: string[];
};
export type Scenario = Listed & { steps: string; files: { name: string; content: string }[] };
type ScenarioFile = { scenario: string; name: string; content: string };
const FILES = basename(SCENARIO_FILES);

/** Where /elf-qa lays out the scenarios of a plan its own are made from. */
export const EARLIER_SCENARIOS = () => join(process.env.ARTIFACTS_DIR ?? '', 'earlier');
/** The checks a run of /elf-qa was for, `<scenario ID>@<device>`, in QA's folder. */
export const CHECKS = 'checks.json';
/** Scenarios recorded for people, at most. */
export const VIDEOS = 3;

export function writeScenarios(scenarios: Scenario[], dir = QA_DIR()) {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
  write('scenarios.md', scenarios.map(s => `## ${s.id}: ${s.title}\n\n${s.steps}\n`).join('\n'));
  write('scenarios.json', JSON.stringify(scenarios.map(({ steps: _, files: __, ...listed }) => listed), null, 2));
  const files = scenarios.flatMap(s => s.files.map((f): ScenarioFile => ({ scenario: s.id, ...f })));
  if (files.length) write(FILES, JSON.stringify(files, null, 2));
}

const escape = (id: string) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Each scenario's part of `scenarios.md`, its heading included; `ids`: of every scenario in it, so that no other `## ` line splits one. */
export function sections(text: string, ids: string[]): (id: string) => string | undefined {
  const parts = text.split(ids.length ? new RegExp(`^(?=## (?:${ids.map(escape).join('|')}): )`, 'm') : /^(?=## )/m);
  return id => parts.find(part => part.startsWith(`## ${id}: `))?.trim();
}

/** The scenarios in QA's folder `dir`; none when it has none. A field an older version of the pack did not write gets its empty value. */
export function readScenarios(dir = QA_DIR()): Scenario[] {
  const load = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
  const listed = JSON.parse(load('scenarios.json') || '[]') as (Partial<Listed> & { id: string })[];
  const files = JSON.parse(load(FILES) || '[]') as ScenarioFile[];
  const section = sections(load('scenarios.md'), listed.map(s => s.id));
  return listed.map(s => ({
    criterion: '', main: false, place: 0, title: s.id, devices: ['desktop'], units: [], needs: [], ...s,
    steps: (section(s.id) ?? '').split('\n').slice(1).join('\n').trim(),
    files: files.filter(f => f.scenario === s.id).map(({ name, content }) => ({ name, content })),
  }));
}

/** The devices of a scenario that the project allows (qa_devices), each once; the desktop when it allows none of them. */
export function allowedDevices(devices: string[], setting: string): string[] {
  const allowed = setting.split(',').map(d => d.trim()).filter(Boolean);
  const own = [...new Set(devices)].filter(d => allowed.includes(d));
  return own.length ? own : ['desktop'];
}

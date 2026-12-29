export type Kind = 'mention' | 'comment' | 'status';
export type Way = 'at once' | 'summary' | 'never';
/** Times are minutes from midnight. */
export type Quiet = { from: number; to: number };
export type Settings = { ways: Record<Kind, Way>; quiet: Quiet | null; muted: string[] };

export const DAY = 24 * 60;
export const DEFAULTS: Settings = { ways: { mention: 'at once', comment: 'at once', status: 'summary' }, quiet: null, muted: [] };

export function parseTime(text: string): number {
  const [, hours, minutes] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text) ?? [];
  if (!hours || !minutes) throw new RangeError(`"${text}" is not a time.`);
  return Number(hours) * 60 + Number(minutes);
}

export function quietHours(from: string, to: string): Quiet {
  const quiet = { from: parseTime(from), to: parseTime(to) };
  if (quiet.from === quiet.to) throw new RangeError('Quiet hours have to begin and end at different times.');
  return quiet;
}

/** The minute the quiet hours that `minute` is in end; `minute` itself outside of them. Minutes count on over the days. */
export function endOfQuiet(minute: number, quiet: Quiet | null): number {
  if (!quiet) return minute;
  // Counted from the begin of the quiet hours, those over midnight are like any other.
  const since = (((minute - quiet.from) % DAY) + DAY) % DAY;
  const length = (quiet.to - quiet.from + DAY) % DAY;
  return since < length ? minute + length - since : minute;
}

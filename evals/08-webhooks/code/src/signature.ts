import { createHmac } from 'node:crypto';

export type Secrets = { current: string; previous?: { value: string; until: number } };

const DAY_MS = 24 * 60 * 60 * 1000;

export function replaceSecret(secrets: Secrets, value: string, now: number): Secrets {
  return { current: value, previous: { value: secrets.current, until: now + DAY_MS } };
}

/** The header for a body that is sent now. */
export function sign(body: string, { current, previous }: Secrets, now: number): string {
  const seconds = Math.floor(now / 1000);
  const valid = previous && now < previous.until ? [current, previous.value] : [current];
  return [`t=${seconds}`, ...valid.map(secret => `v1=${createHmac('sha256', secret).update(`${seconds}.${body}`).digest('hex')}`)].join(',');
}

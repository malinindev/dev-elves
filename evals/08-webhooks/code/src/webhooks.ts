import { replaceSecret, type Secrets, sign } from './signature.ts';

export type Event = { id: string; type: string; time: string; data: unknown };
export type Address = { id: string; url: string; types: string[]; secrets: Secrets; active: boolean; givenUp: number };
type Delivery = { address: Address; body: string; tries: number; due: number; sending: boolean };
export type Options = {
  now: () => number;
  /** Sends a request without following redirects, and gives the status; throws when there is no answer in `timeout`. */
  post: (url: string, body: string, headers: Record<string, string>, timeout: number) => Promise<number>;
  tell: (address: Address, reason: string) => void;
};

const MINUTE = 60_000;
/** How long after a failed try the next one comes. */
const DELAYS = [1, 5, 30, 120, 720].map(minutes => minutes * MINUTE);
const TIMEOUT = 10_000;
const GIVEN_UP_LIMIT = 20;

const takes = (subscribed: string, type: string) => (subscribed.endsWith('.*') ? type.startsWith(subscribed.slice(0, -1)) : subscribed === type);

export class Webhooks {
  private addresses = new Map<string, Address>();
  private waiting: Delivery[] = [];

  constructor(private options: Options) {}

  add(id: string, url: string, types: string[], secret: string): Address {
    if (this.addresses.has(id)) throw new Error('There is an address with this id already.');
    const address: Address = { id, url, types, secrets: { current: secret }, active: true, givenUp: 0 };
    this.addresses.set(id, address);
    return address;
  }

  replaceSecret(id: string, secret: string) {
    const address = this.get(id);
    address.secrets = replaceSecret(address.secrets, secret, this.options.now());
  }

  /** Queues the event for whoever subscribed; `run` sends it. */
  publish({ id, type, time, data }: Event) {
    // Written once: a later change of `data` does not reach the next tries.
    const body = JSON.stringify({ id, type, time, data });
    for (const address of this.addresses.values()) {
      if (!address.active || !address.types.some(subscribed => takes(subscribed, type))) continue;
      this.waiting.push({ address, body, tries: 0, due: this.options.now(), sending: false });
    }
  }

  switchOn(id: string) {
    const address = this.get(id);
    if (!address.active) Object.assign(address, { active: true, givenUp: 0 });
  }
  switchOff(id: string, reason = 'You switched it off.') {
    const address = this.get(id);
    if (!address.active) return;
    address.active = false;
    this.waiting = this.waiting.filter(delivery => delivery.address !== address);
    this.options.tell(address, reason);
  }

  /** Sends all that is due. Called every few seconds; a call may begin before the one before it has ended. */
  async run() {
    const due = this.waiting.filter(({ due, sending }) => !sending && due <= this.options.now());
    for (const delivery of due) delivery.sending = true;
    await Promise.all(due.map(delivery => this.send(delivery)));
  }

  private async send(delivery: Delivery) {
    const { address, body } = delivery;
    const headers = { 'Content-Type': 'application/json', 'X-Signature': sign(body, address.secrets, this.options.now()) };
    const status = await this.options.post(address.url, body, headers, TIMEOUT).catch(() => 0);
    // Switched off while this one was under way: dropped already, and it changes nothing any more.
    if (!this.waiting.includes(delivery)) return;
    delivery.sending = false;
    if (status >= 200 && status < 300) {
      this.drop(delivery);
      address.givenUp = 0;
      return;
    }
    if (status === 410) return this.switchOff(address.id, 'The address answered that it is gone (410).');
    const delay = DELAYS[delivery.tries];
    delivery.tries += 1;
    if (delay !== undefined) {
      delivery.due = this.options.now() + delay;
      return;
    }
    this.drop(delivery);
    address.givenUp += 1;
    if (address.givenUp >= GIVEN_UP_LIMIT) this.switchOff(address.id, `${GIVEN_UP_LIMIT} deliveries in a row did not go through.`);
  }

  private drop(delivery: Delivery) {
    this.waiting = this.waiting.filter(each => each !== delivery);
  }
  private get(id: string): Address {
    const address = this.addresses.get(id);
    if (!address) throw new Error('There is no such address.');
    return address;
  }
}

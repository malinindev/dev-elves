# Webhooks to the addresses of a customer

## Requirements

- **R1.** An event is sent to every active address of the customer that subscribed to its type. An address may subscribe to a group: `invoice.*` takes `invoice.paid` and `invoice.line.added`, but not `invoices.sent`.
- **R2.** The body is JSON with the id, the type, the time and the data of the event. All tries of an event send the same body, byte for byte.
- **R3.** Each request has the header `X-Signature: t=<seconds>,v1=<hex>`: an HMAC-SHA256 of `<seconds>.<body>` with the secret of the address. `t` is the time of that try.
- **R4.** For 24 hours after a secret was replaced, a request has two signatures, `v1=<new>,v1=<old>`. After that it has the new one only.
- **R5.** An answer of 200 to 299 within 10 seconds is a delivery. Anything else is a failure, a redirect too: it is not followed.
- **R6.** A failed delivery is tried again 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours after the failure before it. After that it is given up.
- **R7.** An address that answers 410 is switched off at once, and nothing more is sent to it.
- **R8.** An address where 20 deliveries in a row were given up is switched off. A delivery that goes through starts the count anew, and so does switching the address on again.
- **R9.** When an address is switched off, its waiting tries are dropped. When it is switched on again, only new events are sent.
- **R10.** Switching an address off, by the customer or by the rules above, tells the customer once, with the reason.

## Acceptance examples

- **AE1.** The address is away for 3 minutes: the event is sent at once, after 1 minute, and after 5 more, when it goes through.
- **AE2.** An address subscribed to `invoice.paid` and `invoice.*` gets `invoice.paid` once.

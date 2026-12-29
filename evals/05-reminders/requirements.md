# Reminders

Dates and times are those of the person; the app keeps them in one time zone.

## Requirements

- **R1.** A reminder has a text, a date and a time, and repeats never, daily, weekly or monthly.
- **R2.** A monthly reminder of the 29th, 30th or 31st rings on the last day of a month that is shorter, and on its own day again in the next long enough month.
- **R3.** A reminder rings at its time. When the app was closed then, it rings when the app is next open: once, however many of its times were missed. A reminder that rang waits, and does not ring again before it is snoozed or marked as done.
- **R4.** Marking a reminder as done ends one that does not repeat. One that repeats waits for its next time after now.
- **R5.** A reminder that rang can be snoozed for 10 minutes, 1 hour or 3 hours. It rings again that long after the moment of snoozing.
- **R6.** Snoozing moves this one ring only. The later ones stay on their days and at their time.
- **R7.** A repeating reminder may have a last day. It rings on that day still, and then it is finished.
- **R8.** A paused reminder does not ring, and one that rings falls silent. Resumed, it goes on with its first time after now, and a one-time reminder whose time has passed is finished.
- **R9.** The list of what comes shows the reminders that will ring, the next one first. Paused and finished ones, and those that rang and wait, are not in it.
- **R10.** Changing the text changes nothing else.

## Acceptance examples

- **AE1.** A daily reminder of 09:00 rings and is snoozed for an hour. It rings at 10:00, is marked as done, and rings the next day at 09:00.
- **AE2.** A monthly reminder of 31 January rings on 28 February and on 31 March.

## Out of scope

Time zones and daylight saving time. Changing the date, the time or the repetition.

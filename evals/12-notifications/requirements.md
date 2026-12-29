# When a notification reaches a person

A notification is about a mention, a comment or a status. All times are those of the person's clock.

## Requirements

- **R1.** For each kind a person chooses: at once, in the daily summary, or never. Before they choose, mentions and comments come at once and status changes in the summary.
- **R2.** A person may set quiet hours from one time of the day to another. They may go over midnight. The time they begin is quiet, the time they end is not.
- **R3.** What would come at once in the quiet hours waits and comes when they end.
- **R4.** A person can mute a project. Nothing of it comes, but for mentions, which come as chosen for mentions.
- **R5.** A person gets no notification about what they did themselves.
- **R6.** Several notifications about the same task that wait for the end of the quiet hours come as one, with the number of them and the text of the last.
- **R7.** The summary comes at 09:00 every day, with what was collected since the last one, in the order it happened. A day with nothing has no summary.
- **R8.** The summary is not held back by the quiet hours.
- **R9.** When a person changes a setting, it holds for what happens from then on. What waits already comes as it was to come.
- **R10.** Quiet hours that begin and end at the same time are refused.

## Acceptance examples

- **AE1.** Quiet hours are from 22:00 to 07:00. A comment at 23:30 comes at 07:00 of the next day, one at 06:59 at 07:00 of the same day.
- **AE2.** Three comments on one task come in at night: at 07:00 there is one notification, "3 new", with the text of the third.

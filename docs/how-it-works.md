# How Taska works

## Counting time

1. **Time left** is the last day you did it, plus how often, plus the days it was paused since then, minus today.
2. **A new task** has no history, and Taska doesn't make one up. It remembers the day its time is up, from the slider.
3. **Changing how often** counts again from the last time you did it. Without history the time left stays as you set it, but never more than one full round.
4. **Once a day.** Two people pressing Done on the same day counts once.
5. **About now** starts a little before time is up: 1 day before for a weekly task, 2 days before for a four-weekly one, and never more than a week. It is a tenth of the round, but at least a day. What comes round in less than a week waits for the day itself.
6. **Words.** Up to 13 days in days, then weeks up to 12, then months, and years from 2 years.
7. **Months are real months.** Something monthly that you did on 31 January is up on 28 February.
8. **A day ends at 03:00**, so doing something at half past midnight counts for the evening before.

All of this is in one small file, [shared/time.ts](../shared/time.ts).

| Example | Result |
|---|---|
| Every 4 weeks, done on 1 December | On 26 December: 3 days left |
| The same, still not done on 4 January | 6 days overdue |
| The same, but done early on 20 December | 4 weeks left again |
| Every 2 weeks, paused with 8 days left, resumed months later | 8 days left |

## Messages

- Nothing to mention means no message.
- A message is written at the moment it is sent, so something you just finished isn't in it.
- "Each task once" means until ntfy has accepted a message about it, once every round.
- If ntfy can't be reached, the daily message is tried again later that day. One that was planned late in the evening can still come up to six hours after its time. Otherwise the next one covers it. After a week offline you get one message, not seven.
- Tasks that come round in less than a week are not in the daily message, unless you choose that when you edit them.
- A message of its own for a task is tried for an hour, then again at the same time the next day.
- Changing a setting or a task never sends a message right away.
- If it keeps failing, Taska tells you above the cards.
- After a crash at exactly the wrong moment you may get a message twice.

On ntfy.sh anyone who knows your topic can read along. That is why Taska suggests a long random one. You can also hide the names of tasks, or use your own ntfy server. For iPhones that server needs `upstream-base-url: https://ntfy.sh`, or messages can arrive hours late.

## Your data

- **Saved means saved.** Every change is on disk before the screen shows it.
- **Nothing disappears by itself.** Undo marks something as undone. Deleted tasks go to a trash that only you can empty.
- **Nobody overwrites anybody.** If someone else changed a task while you were editing it, Taska shows their change and keeps what you typed, so you can save again.
- **Updates** make a backup first. Before an update becomes final, Taska checks that every task still has the same name, notes, group, history and time left, and that your settings are the same. If not, nothing changes.
- **Every released version** leaves a sample database behind in [test/fixtures](../test/fixtures). Each new version must update all of them correctly.
- **A missing database** never turns into an empty Taska while there are backups. Taska tells you which one to restore.
- **Export** gives you one readable file with everything you entered. Your password, devices and ntfy details are not in it.

## Safety

- One password for the household, stored with Argon2. You stay signed in for 90 days after you last used it.
- The first start needs a code from the log, so a stranger can't claim a fresh Taska.
- Guessing gets slower and slower, but nobody can lock you out: a device that signed in before is counted separately.
- Other websites you have open can't press buttons in Taska.
- Notes are plain text. The access token for ntfy can be filled in, but is never shown again or sent to another server.
- There are no default passwords, and the container runs without root rights.

Found a security problem? Please [report it privately](https://github.com/Troglobitten/taska/security/advisories/new).

<div align="center">

<img src="web/public/icon.svg" width="88" alt="">

# Taska

**A calm overview of the things at home that come round again.**

Bed sheets, the kettle, the boiler, the plants. Taska shows how much time is left for each of them.<br>
You run it yourself, and it works on your phone, tablet and computer.

[![Tests](https://github.com/Troglobitten/taska/actions/workflows/tests.yml/badge.svg)](https://github.com/Troglobitten/taska/actions/workflows/tests.yml)
[![Release](https://img.shields.io/github/v/release/Troglobitten/taska?color=1f766d&label=release)](https://github.com/Troglobitten/taska/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-1f766d)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/desktop-dark.png">
  <img src="docs/images/desktop-light.png" alt="Taska on a computer. Cards under 'About now' and 'Coming up', each with the time left, a bar and a Done button." width="900">
</picture>

</div>

## How it works

- **You add something once**, such as "Change bed sheets, every 4 weeks".
- **The bar slowly runs down.** Each block in the bar is a day.
- **You press Done**, the bar fills up and the card moves to its new place.

That's all. There are no points, no streaks and no deadlines. A few days late is fine: the card turns soft red and waits for you.

<table>
  <tr>
    <td align="center"><img src="docs/images/phone-light.png" width="210" alt="The cards on a phone"></td>
    <td align="center"><img src="docs/images/phone-list.png" width="210" alt="The same tasks as a compact list"></td>
    <td align="center"><img src="docs/images/phone-task.png" width="210" alt="The window of one task, with notes and the button 'Mark as done'"></td>
    <td align="center"><img src="docs/images/phone-add.png" width="210" alt="Adding a task: name, how often, group and time left"></td>
  </tr>
  <tr>
    <td align="center">Cards</td>
    <td align="center">Or a list</td>
    <td align="center">One task</td>
    <td align="center">Adding one</td>
  </tr>
</table>

**Also in there**

- By time or by group, light or dark
- Done earlier, undo, pause, notes, history and a trash
- Messages on your phone through [ntfy](https://ntfy.sh): one a day, or a message of its own for a task. You choose when
- One password for everyone at home, with a list of signed-in devices
- Daily backups that are really opened and checked, plus export and import
- Nothing is loaded from other companies: no trackers, no outside fonts or scripts

## Start it with Docker

Save [compose.yaml](compose.yaml) in an empty folder and run this in it:

```sh
docker compose up -d
docker compose logs taska
```

The log shows a **code for the first start**. Open `http://<address of your server>:8275`, fill in that code and choose a password.

The image works on normal PCs and on small boards such as a Raspberry Pi (64-bit).

## Start it without Docker

You need [Node 26](https://nodejs.org) or newer.

```sh
git clone https://github.com/Troglobitten/taska.git
cd taska
npm install
npm start
```

Then open the link that appears. Your data is kept outside the program folder. The Backups window in Settings shows where.

Only want to look around? `npm run demo` starts Taska with made-up tasks that disappear when you stop it.

## On your phone

Open Taska in the browser of your phone and choose **Add to Home Screen**.

For messages, go to **Settings → Phone messages → Connect your phone** and follow the three steps.

## Good to know

> [!IMPORTANT]
> Never put Taska on the internet over plain `http://`. At home that's fine. To use it away from home, put an HTTPS proxy in front of it and set `TASKA_BASE_URL`. [Here is how](docs/server.md#use-it-away-from-home).

- **Updating** is `docker compose pull` and `docker compose up -d`. Taska makes a backup first, and changes nothing unless every task comes through with the same history and time left.
- **Backups** are made every day. Give them a [second place](docs/server.md#backups), because otherwise a broken disk takes them along.
- **Forgot the password?** Run `docker compose exec taska taska password`.

More about [running it on a server](docs/server.md) and [how Taska counts and looks after your data](docs/how-it-works.md).

## Working on Taska

```sh
npm run dev      # server and screens, both restart when you change something
npm run check    # types
npm test         # rules, data, security, and pulling the plug on a real server
npm run e2e      # the screens on phone, tablet and desktop size, in your own Chrome
```

It is TypeScript from front to back: [Svelte](https://svelte.dev) for the screens, [Hono](https://hono.dev) on Node for the server, and one SQLite file for the data. Two packages at runtime, no build step for the server.

| Folder | What is in it |
|---|---|
| `shared/time.ts` | How time is counted. Nothing else does date maths |
| `server/` | Data, updates, backups, sign-in, messages |
| `web/` | The screens |
| `test/`, `e2e/` | The tests |

## License

[MIT](LICENSE). The font is [Figtree](https://github.com/erikdkennedy/figtree), under the SIL Open Font License.

# Running Taska on a server

## Settings

At home, over plain `http://`, you need none of these. With Docker, put them under `environment` in `compose.yaml`.

| Setting | What it does | Normally |
|---|---|---|
| `TASKA_BASE_URL` | The one address everybody uses, such as `https://taska.example.com` | Any address works |
| `TASKA_BACKUP_DIR` | A second folder for the backups | None |
| `TASKA_TRUSTED_PROXIES` | Addresses of your proxy, such as `172.18.0.0/16`. Only used to slow down people who guess the password one by one, instead of all visitors together | None |
| `TASKA_DATA_DIR` | Where your data is kept | `/data` in Docker, your own user folder without it |
| `PORT` | The port | `8275` |
| `HOST` | The network address to listen on | All |

## Use it away from home

Put a proxy that handles HTTPS in front of Taska, and tell Taska which address it has. With [Caddy](https://caddyserver.com) that is one line in its `Caddyfile`:

```
taska.example.com {
	reverse_proxy localhost:8275
}
```

And in `compose.yaml`:

```yaml
    environment:
      TASKA_BASE_URL: https://taska.example.com
```

From then on, use only that address, also at home. Taska refuses changes from any other address and tells you which one to use.

Over HTTPS your phone can also open Taska like a real app, without the address bar.

## Backups

Taska makes a backup every day. It keeps 7 daily ones, 4 weekly ones and every one from before an update. Of the ones you make yourself, and the ones from before an import or a restore, it keeps the last 5. Each is opened and checked before an old one is removed.

They are in the folder `backups` inside the data folder. If that disk breaks, they are gone too, so give them a second place:

```yaml
    volumes:
      - taska-data:/data
      - /path/on/another/disk:/backups
    environment:
      TASKA_BACKUP_DIR: /backups
```

Taska runs as user 1000 in the container. If it says it can't write there, this helps: `sudo chown -R 1000 /path/on/another/disk`.

Keep that place private. A backup contains your ntfy token and a scrambled form of your password.

## Restore a backup

Stop Taska, look which backups there are, and put one back:

```sh
docker compose stop
docker compose run --rm taska backups
docker compose run --rm taska restore taska-2026-12-26T021000Z-daily-v1.db
docker compose up -d
```

What you had until then is saved first, so you can always go back. The password stays the one you use now, and every device has to sign in again. If the current data is damaged, it is set aside untouched and you choose a new password.

Without Docker it is `npm run taska -- backups` and `npm run taska -- restore <name>`.

## All commands

| Command | What it does |
|---|---|
| `backups` | Lists the backups |
| `backup` | Makes one now |
| `restore <name>` | Puts one back. Stop Taska first |
| `password` | Asks for a new password and signs out every device |

While Taska runs, use `docker compose exec taska taska <command>`.

## Updating

```sh
docker compose pull
docker compose up -d
```

`compose.yaml` follows version 1. You get everything new, except a version 2 that might ask something of you first.

If an update can't change your data safely, it changes nothing. Taska then shows a page that tells what happened and how to go back. An older Taska never opens data of a newer one. It names the backup that fits instead.

## Moving from "without Docker" to Docker

Stop Taska. The Backups window in Settings showed the data folder: it is the folder that contains `backups` and `taska.db`. Copy everything in it to where the container keeps its data, and start the container:

```sh
docker compose create
docker compose cp /path/to/your/data/. taska:/data
docker compose run --rm --user root --cap-add CHOWN --cap-add DAC_OVERRIDE --entrypoint chown taska -R node:node /data
docker compose up -d
```

Or use **Export everything** in the old one and **Import** in the new one. That brings all tasks and their history, but not the password and the connection to ntfy.

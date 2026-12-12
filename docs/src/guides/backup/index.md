---
sidebar_position: 11
title: Backups
---

# Backups

Cornerstone has a built-in backup feature that snapshots your entire app data directory -- the SQLite database and any associated files like diary photos -- into a single compressed archive. Backups can be created manually from the admin UI or run automatically on a schedule, with optional retention limits to keep the backup directory tidy.

This guide walks through configuring the backup directory, scheduling automatic backups, and restoring from an archive when you need to roll back. It also covers downloading a backup, uploading one from another server, and the reverse proxy settings that large uploads need.

## What Gets Backed Up

A backup is a `tar.gz` archive of the **entire app data directory** -- the same directory that contains your SQLite database file (`cornerstone.db` by default). That means a single archive captures:

- A consistent snapshot of the SQLite database (tasks, money records, users, companies, diary entries, etc.)
- Diary photo attachments stored under the data directory
- Any other state Cornerstone keeps next to the database

Cornerstone uses SQLite's online backup API to snapshot the database safely while it is running, so you do not need to stop the container to take a backup. The snapshot is a frozen point-in-time copy of the database; it never includes the live database file or transaction log (`-wal` or `-shm` files).

Archives are named with a UTC timestamp:

```
cornerstone-backup-2026-04-29T143022Z.tar.gz
```

Archives created by earlier Cornerstone versions (which contained the live database files alongside snapshots) can still be restored; the restore process automatically detects the archive format and restores all restorable data.

## Configuration

All backup behaviour is controlled by four environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `BACKUP_DIR` | `/backups` | Directory where backup archives are written. Must be outside the app data directory. |
| `BACKUP_CADENCE` | -- | Cron expression for automatic scheduled backups. If unset, only manual backups are available. |
| `BACKUP_RETENTION` | -- | Maximum number of local backup archives to keep. Oldest local archives are deleted when the limit is exceeded. Uploaded backups are never counted or deleted. If unset, archives are kept indefinitely. |
| `BACKUP_UPLOAD_MAX_SIZE_MB` | `20480` (20 GB) | Largest backup that can be uploaded, in MB. Larger uploads are refused. Must be a positive whole number. |

These are also listed alongside the other server settings in [Configuration](/getting-started/configuration#backups).

:::caution `BACKUP_DIR` must be outside the app data directory
Cornerstone refuses to start if `BACKUP_DIR` is the same as -- or a subdirectory of -- the app data directory (the directory that contains your SQLite database). Storing backups inside the data directory would mean the next backup would also archive the previous backup, ballooning archive size and defeating the purpose. Always mount a separate volume or path for backups.
:::

## Mounting the Backup Directory

The default `BACKUP_DIR` is `/backups` inside the container, but that path is only useful if you mount a host directory or named volume to it -- otherwise archives live in the container's writable layer and disappear when the container is recreated.

### Docker Run

```bash
docker run -d \
  --name cornerstone \
  -p 3000:3000 \
  -v cornerstone-data:/app/data \
  -v cornerstone-backups:/backups \
  steilerdev/cornerstone:latest
```

To bind-mount a host directory instead:

```bash
docker run -d \
  --name cornerstone \
  -p 3000:3000 \
  -v cornerstone-data:/app/data \
  -v /path/on/host/cornerstone-backups:/backups \
  steilerdev/cornerstone:latest
```

A bind mount is often the easier choice for backups because the archives are directly accessible from the host -- you can copy them off-site, list them with `ls`, or hand them to your existing backup tooling without having to enter the container.

### Docker Compose

```yaml
services:
  cornerstone:
    image: steilerdev/cornerstone:latest
    ports:
      - '3000:3000'
    volumes:
      - cornerstone-data:/app/data
      - cornerstone-backups:/backups
    environment:
      BACKUP_CADENCE: '0 2 * * *'
      BACKUP_RETENTION: '30'

volumes:
  cornerstone-data:
  cornerstone-backups:
```

## Manual Backups

Backups are at **Settings > Backups**. Only admins can see the page.

From the Backups page you can:

- **Create Backup** -- triggers a new backup archive immediately
- **Restore** -- restores from a selected archive (see [Restoring from a Backup](#restoring-from-a-backup) below)
- **Download** -- saves a copy of an archive to your computer
- **Upload backup** -- adds an archive from another server, or one you downloaded earlier
- **Delete** -- removes a specific archive from disk

The list shows each archive's filename, creation timestamp, and size on disk, sorted newest-first. Uploaded backups show an **Uploaded** badge.

:::note Admin-only
All backup actions -- create, list, restore, and delete -- require an admin role. Members do not see the Backups page.
:::

### Downloading a Backup

Select **Download** on a backup row to save it to your computer. The file is the same `.tar.gz` archive that Cornerstone made.

:::caution Keep downloaded backups safe
A backup holds all your data and your sign-in details, including password hashes and tokens. Store downloads somewhere private, and never share them.
:::

Some browsers, such as Safari, unpack a downloaded `.gz` file automatically. If that happens, upload the original `.tar.gz` file instead.

### Uploading a Backup

Select **Upload backup** on the Backups page to add an archive from another server, or one you downloaded earlier. Choose the `.tar.gz` file.

- Cornerstone shows the upload progress, then checks the file. A large backup can take a while to check.
- An uploaded backup appears in the list with an **Uploaded** badge. Its date is the time the backup was made.
- Uploaded backups stay until you delete them. Retention never counts or removes them.
- **Cancel** stops an upload. If you leave the page during an upload, the upload stops and nothing is saved.
- Only one upload runs at a time. While an upload runs, **Upload backup** and **Restore** are unavailable. **Create Backup**, **Download** and **Delete** still work.

The limit for an upload is set by `BACKUP_UPLOAD_MAX_SIZE_MB` (20 GB by default). A note under the toolbar on the Backups page shows the limit.

### What Cornerstone Refuses

Cornerstone checks a file before it is kept. It refuses these:

| Message | Why |
|---------|-----|
| This file is not a Cornerstone backup. Choose a backup you downloaded from Cornerstone. | The file is not a Cornerstone archive, or it is a raw database file. A backup without an active administrator, such as one made before set-up, is refused too. |
| This backup is damaged and cannot be used. Download it again and try once more. | The archive cannot be read to the end, or its database fails the integrity check. |
| This backup was made with a newer version of Cornerstone. Update Cornerstone first. | The backup comes from a newer release than the one you run. Update, then upload it again. |
| This file is too large. The limit is set by `BACKUP_UPLOAD_MAX_SIZE_MB`. | The file is above the upload limit. |
| The file is too large for the proxy in front of Cornerstone. | A reverse proxy refused the upload. Raise its limit (see [Large Uploads Behind a Reverse Proxy](#large-uploads-behind-a-reverse-proxy)). |
| There is not enough free space on the server to keep this backup. | The disk does not have room for the file and a small reserve. |
| The connection was lost before the upload finished. Nothing was saved. | The network dropped during the upload. Try again. |

A refused upload changes nothing. Cornerstone removes the partial file.

## Scheduled Backups

Set `BACKUP_CADENCE` to a standard cron expression to run backups automatically. Cornerstone uses the [node-cron](https://www.npmjs.com/package/node-cron) parser, which supports the standard 5-field cron syntax:

```
┌───────────── minute (0 - 59)
│ ┌───────────── hour (0 - 23)
│ │ ┌───────────── day of month (1 - 31)
│ │ │ ┌───────────── month (1 - 12)
│ │ │ │ ┌───────────── day of week (0 - 7, 0 and 7 = Sunday)
│ │ │ │ │
* * * * *
```

### Common Cadences

| Cron expression | Schedule |
|-----------------|----------|
| `0 2 * * *` | Daily at 02:00 |
| `0 2 * * 0` | Weekly on Sunday at 02:00 |
| `0 2 1 * *` | Monthly on the 1st at 02:00 |
| `0 */6 * * *` | Every 6 hours |
| `30 1 * * 1-5` | Weekdays at 01:30 |

### Docker Compose Example

```yaml
services:
  cornerstone:
    image: steilerdev/cornerstone:latest
    volumes:
      - cornerstone-data:/app/data
      - cornerstone-backups:/backups
    environment:
      BACKUP_CADENCE: '0 2 * * *'   # Daily at 2 AM
      BACKUP_RETENTION: '14'        # Keep last 14 archives
```

Scheduled backups run with the same logic as manual ones -- they appear in the Backups page list immediately and respect the retention policy. The schedule uses the container's local time zone (UTC by default in most Docker images).

:::tip
If a scheduled backup fails -- for example because the backup directory is full or read-only -- the failure is logged but does not crash the server. Check the container logs to confirm scheduled backups are running successfully.
:::

## Retention Policy

Set `BACKUP_RETENTION` to a positive integer to cap the number of local backups Cornerstone keeps. After every backup (manual or scheduled), Cornerstone counts the local archives in `BACKUP_DIR` and deletes the oldest ones until the count is at or below the limit.

For example, with `BACKUP_RETENTION=7` and a daily cadence, you always have roughly the last week of backups on disk.

If `BACKUP_RETENTION` is unset, archives accumulate indefinitely -- you are responsible for pruning them manually.

Uploaded backups are never counted or deleted automatically. They stay until you delete them, however many there are.

:::caution Retention only counts valid archives
The retention sweep only inspects files matching the `cornerstone-backup-*.tar.gz` naming pattern. Uploaded archives are named `cornerstone-upload-*.tar.gz` and are never inspected. Other files in `BACKUP_DIR` are ignored, so you can safely keep notes or off-site copies alongside the managed archives without risking accidental deletion.
:::

## Restoring from a Backup

Restoring replaces the **entire app data directory** with the contents of the selected archive. Any tasks, money records, photos, or other data added since that backup was taken will be lost.

Everyone is signed out after a restore, so every user signs in again.

To restore:

1. Open the **Backups** page (admin only)
2. Find the archive you want to restore from
3. Click **Restore** and confirm the warning dialog
4. Cornerstone returns a confirmation, closes the database, swaps the data directory in place, and exits

After the process exits, your container orchestrator (Docker, Compose, Kubernetes, etc.) will restart the container automatically -- and the new instance comes up against the restored data.

For an uploaded backup, the warning dialog also says that users and passwords from the backup replace the current ones, and that calendar apps and API tokens must be set up again.

:::caution API tokens
A restore can bring back an API token that was revoked after the backup was taken, so that token works again. Administrators cannot see other users' tokens. After a restore, ask each user to check their tokens in **Settings › Account › API access**. Deactivate an account to stop that person's tokens at once. An uploaded backup carries no API tokens, so users create them again. See [Use the API with a token](/guides/users/api-tokens).
:::

:::caution Restoring is destructive
A restore replaces all current data with the archive contents. This is a **full replacement** -- tasks, money records, photos, and other files added since the backup was taken will be permanently deleted. There is no automatic "undo." Before restoring, take a fresh manual backup of your current data so you can roll forward again if you change your mind. The previous data is removed immediately after the restore succeeds; there is no timestamped copy kept for recovery.
:::

:::note Restart policy required
The restore flow exits the Node.js process intentionally so the new data directory is picked up cleanly on the next start. This requires your container restart policy to be set to **`unless-stopped`** or **`always`**. The policy `on-failure` does **not** work for a successful restore, because the process exits with code 0 (which signals "do not restart" to Docker). A bare `docker run` without a `--restart` flag will stop after the restore and stay stopped -- you must start it manually. The default `docker-compose.yml` and `docker run` examples in this documentation use `restart: unless-stopped`, which is correct.
:::

### File Permissions After a Restore

A restore writes the data folder again. Its files are readable only by the user Cornerstone runs as: files get mode 0600 and folders mode 0700. A tool on the host that runs as another user, such as a copy job or a sync agent, cannot read them. Run the tool as the Cornerstone user, or as root, or copy the data as that user, as described in [Off-Site Copies](#off-site-copies).

### Restoring on a New Host

To move Cornerstone to another server with a backup:

1. On the old server, download the backup you want (see [Downloading a Backup](#downloading-a-backup)).
2. On the new server, start Cornerstone with a backup folder mounted at `BACKUP_DIR`, and sign in as an admin.
3. Open **Settings > Backups** and select **Upload backup**. Choose the `.tar.gz` file.
4. Select **Restore** on the uploaded backup and confirm.

Accounts and passwords come along with the backup. After the restore:

- Check **Settings > Users**.
- Connect your calendar apps again. Calendar and contact sync stop working until you do.
- Create your API tokens again. An uploaded backup carries no tokens.
- Everyone signs in again.

If your proxy refuses a file that is too large to upload, copy the archive into the backup folder, keeping its file name, and restore it from the list. Cornerstone lists the archives it recognises.

### Restore Failure Handling

If a restore fails:

- **Archive rejected during validation** (corrupt, from a newer version, or missing the database) -- the server logs the failure (`RESTORE_FAILED`), **keeps running** with your current data intact, and another backup or restore can be started. No data is modified. Check the container logs for details and try a different archive. The web interface still shows the 'Server is restarting' message, so if the data looks unchanged after refreshing, check the container logs.
- **Swap failure** -- if the data swap encounters an error after the archive is validated, the server automatically rolls back to reinstate your original data, logs the error, and exits with code 1. On restart, your original data is restored.
- **Failed upgrade** -- a backup made by an earlier version is upgraded during the restore. If the upgrade fails, nothing changes.

:::info
If a restore is interrupted by a crash (for example, power loss) during the swap, the next startup detects it automatically. If the swap had not finished, your original data is reinstated. If it had finished, the leftover temporary files are removed and the restored data is kept.
:::

### Disk Space and Photo Storage Limitations

**Disk space during restore:** A restore checks the available free space before extracting. It needs about the uncompressed archive size plus a small margin (64 MiB, plus about 4 KiB per file). The restore process stages the extracted archive in the data directory, then swaps it in place. If there is insufficient free space, the restore logs "Not enough free disk space to restore this backup" and changes nothing. Archives with more than 1,000,000 files are rejected.

**Photo storage limitation:** If `PHOTO_STORAGE_PATH` is configured to point outside the data directory, photos are neither backed up nor restored. Only the database and files stored within the data directory are included in archives. This is typically only relevant if you have customized the photo storage location.

## Off-Site Copies

Cornerstone's backup feature manages archives on a single volume. For true disaster recovery, copy archives to a different machine or cloud storage on a regular basis. Some options:

- **`rsync` to a remote host:** schedule `rsync` (or `restic`, `rclone`, etc.) on the host to mirror the bind-mounted backup directory to off-site storage
- **Cloud sync agents:** point a tool like `rclone` at the bind-mounted directory to sync to S3, Backblaze B2, Google Drive, etc.
- **Snapshot the volume:** if you use ZFS, btrfs, or a managed volume service, take periodic snapshots of the volume holding `BACKUP_DIR`

Bind mounts make this easier than named volumes, since the archives live at a known host path you can hand to standard tooling.

:::note Archive file permissions
New archives are created readable only by the user Cornerstone runs as (the `node` user in the official image; check with `docker exec <container> id -u`), with mode 0600. A copy job that runs as a different, non-root UID (for example an automated off-site sync service) cannot read the archives. Solutions: run the copy job as the same UID or as root, or have the copy job `chmod` the archives itself. Archives created by earlier versions of Cornerstone keep their original mode.
:::

## Large Uploads Behind a Reverse Proxy

An uploaded backup can be as large as `BACKUP_UPLOAD_MAX_SIZE_MB` (20 GB by default). Your reverse proxy must accept a request body that large and must not cut the upload short. Check these settings in the proxy:

- **Body size:** the largest request the proxy accepts. nginx accepts only 1 MB by default. Set it to at least `BACKUP_UPLOAD_MAX_SIZE_MB`.
- **Timeouts:** a large upload can take an hour or more. Do not set a limit on the total upload time. In nginx the timeouts count only pauses, so 300 seconds is enough. Traefik stops every upload after 60 seconds by default, so turn that limit off. Cornerstone itself drops an upload after 2 minutes without data.
- **Request buffering:** turn it off, so the proxy passes the file on as it arrives instead of storing a full copy first.

**nginx**

```nginx
server {
    # ...
    client_max_body_size 20G;
    client_body_timeout 300s;
    proxy_request_buffering off;
    proxy_max_temp_file_size 0;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;

    location / {
        proxy_pass http://cornerstone:3000;
    }
}
```

`proxy_max_temp_file_size 0` keeps slow backup downloads off the proxy's disk.

**Caddy**

```caddy
{
    servers {
        timeouts {
            read_body_idle 5m
        }
    }
}

cornerstone.example.com {
    request_body {
        max_size 20GiB
    }
    reverse_proxy cornerstone:3000
}
```

Caddy stops an upload that pauses for a minute. The `read_body_idle` option in the global block sets a longer pause limit. Caddy does not store request bodies before it forwards them, so it needs no request-buffering setting. The `request_body` block is optional: it caps the upload size, and it counts GiB, not GB.

**Traefik**

Traefik 3.8 or newer: set the read timeout on the Cornerstone router in the dynamic configuration. Other sites keep their protection against slow clients.

```yaml
http:
  routers:
    cornerstone:
      respondingTimeouts:
        readTimeout: 0s
```

Older Traefik versions: set it on the entry point in the static configuration. This removes the protection against slow clients for every site on that entry point.

```yaml
entryPoints:
  websecure:
    address: ':443'
    transport:
      respondingTimeouts:
        readTimeout: 0s
```

:::tip Hosted proxies
Some hosted proxies and load balancers have a fixed upload limit that you cannot change. If your proxy refuses the upload, copy the backup file into the backup folder instead. See [Restoring on a New Host](#restoring-on-a-new-host).
:::

These settings were tested with nginx 1.26, Caddy 2.11.9 and Traefik 3.8.1.

## Troubleshooting

### "The backup could not be created"

Backups are always enabled (`BACKUP_DIR` defaults to `/backups`). This UI message appears when a backup operation fails. Check the container logs for the specific error — the server logs one of three possible lines and the fix depends on which one:

- **`Backup directory could not be created or is not writable`** — `BACKUP_DIR` or its parent directory must be creatable and writable by the container user (the `node` user in the official image; check with `docker exec <container> id -u`). A bind-mounted or named volume must exist and not be mounted read-only.
- **`Database snapshot failed`** — The database backup step failed. The underlying SQLite error (e.g., `SQLITE_FULL`, `SQLITE_CORRUPT`) is appended to this log line in the container log (`docker logs <container>`). Check the container logs for the specific error and ensure sufficient free space on the filesystem.
- **`Backup archive could not be created`** — The backup archive cannot be written. Verify the filesystem has sufficient free space and the backup directory is writable.

:::info
If no host directory or volume is mounted at `BACKUP_DIR`, backup archives land in Docker's anonymous `/backups` volume and are lost if the container is removed with its volumes. Always bind-mount or use a named volume at `BACKUP_DIR` to persist backups.
:::

**To fix:** Check container logs to identify which error occurred above, then apply the corresponding fix. `BACKUP_DIR` and its parent must be creatable and writable by the container user.

### "The backup archive could not be read, so nothing was restored"

This error occurs when a restore operation finds the backup archive file but cannot read it. The archive exists but is not readable by the container user (the `node` user in the official image; check with `docker exec <container> id -u`). Check that:

- The archive file permissions allow the container user to read it
- The archive file ownership is correct (or the file is world-readable)
- The filesystem allows the container user to access the file

**To fix:** Adjust the archive file's permissions or ownership so the container user can read it, then retry the restore.

### A scheduled backup didn't run

- Check container logs for messages starting with `Backup scheduler initialized` (logged at startup) and `Scheduled backup` (logged on each run)
- Verify your cron expression with a tool like [crontab.guru](https://crontab.guru/)
- Remember the schedule uses the container's time zone (UTC by default) -- a `0 2 * * *` schedule fires at 02:00 UTC, which may not be 2 AM in your local time

### "Backup in progress"

Only one backup or restore can run at a time. If you trigger a manual backup while a scheduled one is still running -- or while a restore is mid-flight -- the second request is rejected. Wait for the first operation to finish and try again.

### "Invalid restore marker" (server refuses to start)

The server logs this error and refuses to start because it found a damaged `.restore-state.json` file in the data directory. This file tracks the restore process. If it becomes corrupted -- typically due to a crash or unclean shutdown during a restore -- manual intervention is required.

The data directory may contain several restore-related items:

- `.pre-restore-<timestamp>/` -- holds the data from before the restore. **This may be the only copy of your data.**
- `.restore-staging-<timestamp>/` -- holds the partly-restored data from the archive. This is safe to delete, because the archive can recreate it.
- `.restore-state.json` and `.restore-state.json.tmp` -- the restore's progress marker and temporary file.

**To fix:**

1. Stop the container.
2. Open the data volume (or use `docker run --rm -it -v cornerstone-data:/data alpine sh` to access it).
3. If `.pre-restore-*` exists and is not empty, carefully delete any entries in the data directory's top level that also exist in `.pre-restore-*`. Do not delete `lost+found` or any `.restore-*` and `.pre-restore-*` directories themselves.
4. Move the contents of `.pre-restore-*` back into the data directory.
5. Delete `.restore-staging-*`, `.pre-restore-*` (now empty), `.restore-state.json`, and `.restore-state.json.tmp`.
6. Start the container. If it still refuses to start with the same error, open an issue at https://github.com/steilerDev/cornerstone/issues and describe the contents you found in the data directory. Do not delete `.pre-restore-*` in the meantime.

### "Leftover pre-restore directory found without a restore marker" (server log warning)

The server found a `.pre-restore-<timestamp>` directory during startup but no active restore marker (`.restore-state.json`). This is a leftover from an interrupted restore. The directory may contain data you need.

**To fix:**

Check whether the directory holds data you need:

- **If you need to recover that data:** Stop the container, reinstate it (follow steps 3--5 from the "Invalid restore marker" section above), and start the container.
- **If you do not need that data:** Stop the container, delete the directory while it is stopped, and start the container. The server will no longer warn about it.

The server leaves such directories on purpose to avoid data loss from a crash. Always verify the directory's contents before deleting it.

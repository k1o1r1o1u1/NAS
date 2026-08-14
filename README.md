# Lantern NAS

A small, dependency-free web file manager for an Ubuntu home server. It is designed to be reachable on your local network and securely over your Tailscale tailnet.

## What it does

- Browse folders, search the current folder, create folders, rename, delete and move items to the root.
- Upload many files at once or select a complete folder. Uploads are split into 8 MB chunks, so large files do not depend on one long HTTP request.
- Download files with HTTP Range support (download managers and browsers can resume them). Downloading a folder creates a standard ZIP download.
- Drag-and-drop uploads, responsive phone-friendly interface, and a small recent-first view.

## Run on Ubuntu

Mount your data drives, then copy this directory to the server and run:

```bash
cd /opt/lantern-nas
node server.js
```

Lantern automatically discovers mounted data drives and shows each as a top-level drive. It excludes the Ubuntu root filesystem and virtual/system mounts, so locations such as `/etc`, `/usr`, `/var`, `/proc`, and `/boot` are never offered. It must be writable by the account running the service. Visit `http://SERVER_LAN_IP:8787` from a device on your LAN.

For a permanent service, create `/etc/systemd/system/lantern-nas.service`:

```ini
[Unit]
Description=Lantern NAS
After=network.target

[Service]
Type=simple
User=lantern
WorkingDirectory=/opt/lantern-nas
Environment=PORT=8787
Environment=NAS_APP_DATA=/var/lib/lantern-nas
ExecStart=/usr/bin/node /opt/lantern-nas/server.js
Restart=on-failure
RequiresMountsFor=/mnt/media /mnt/archive
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/var/lib/lantern-nas /mnt/media /mnt/archive

[Install]
WantedBy=multi-user.target
```

Create the service account and its state folder first, then run `sudo systemctl daemon-reload && sudo systemctl enable --now lantern-nas`:

```bash
sudo useradd --system --create-home --home-dir /var/lib/lantern-nas --shell /usr/sbin/nologin lantern
sudo chown -R lantern:lantern /var/lib/lantern-nas
```

The `lantern` account also needs read/write access to every selected mount. The safest usual approach is to grant it an ACL per mount (this leaves ownership unchanged):

```bash
sudo setfacl -R -m u:lantern:rwX /mnt/media
sudo setfacl -R -m u:lantern:rwX /mnt/archive
```

## Tailscale (recommended)

Install and sign in to Tailscale on the Ubuntu server, then publish the local-only service to your tailnet:

```bash
sudo tailscale serve --bg 8787
```

Open the HTTPS URL Tailscale prints from any signed-in device. Keep access restricted through your Tailnet's ACL/grants. Do **not** use Tailscale Funnel or forward router ports for this service: the app deliberately has no login screen because Tailscale is intended to be its private access boundary.

## Important operational notes

- Ensure every data drive is mounted before the service starts. The app discovers them automatically; it never shows the Ubuntu root disk.
- The browser uploads chunks sequentially. If a connection drops, select the file again to start a fresh upload; already completed files remain untouched.
- Folder ZIP downloads use the uncompressed ZIP format for low server overhead. Very huge folders will still need sufficient temporary browser disk space and may be slow; for multi-terabyte backup/restore, use `rsync` or Syncthing alongside this UI.
- Deletions are permanent. Keep normal disk backups (and ideally SMART monitoring) for important data.

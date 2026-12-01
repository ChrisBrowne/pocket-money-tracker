# Deployment

How to take a bare Proxmox host to a running Pocket Money Tracker. The split between runbook and Makefile targets follows [ADR-0033](adr/0033-provisioning-split-runbook-and-makefile.md): host-side work, pre-clone bootstrap, and Web UI / secret steps are documented here; repo-installable artifacts are provisioned via `make`.

## Overview

The deployed shape (per [ADR-0009](adr/0009-deployment-on-proxmox-lxc-with-tailscale.md), [ADR-0019](adr/0019-deployment-systemd-git-pull.md), [ADR-0039](adr/0039-lan-access-via-homelab-reverse-proxy.md)):

- The app runs in an unprivileged Proxmox LXC.
- A `pocket-money` system user owns the code at `/opt/pocket-money` and the SQLite database at `/var/lib/pocket-money/`.
- systemd (`pocket-money.service`) runs `bun src/index.tsx`, bound to `0.0.0.0:3000` (`BIND_ADDRESS`).
- The homelab's Caddy reverse proxy (`<proxy-ip>`) serves it at `https://pocketmoney.home.example.com/` with its Let's Encrypt wildcard certificate. LAN only, no public internet exposure. Caddy blocks `/api/*`.
- The Proxmox firewall on the LXC allows port 3000 from the proxy only, so nothing bypasses HTTPS.
- Google OAuth authenticates parents; an email allowlist restricts who can use the app.
- A daily cron inside the LXC calls `/api/backup` over loopback and writes JSON to a bind-mounted Windows SMB share, which is itself backed up to Backblaze.

**Placeholders:** `pocketmoney.home.example.com` stands for the app's real name on the proxy, and `<proxy-ip>` for the proxy's LAN address. The real values are kept in the homelab's own docs, not in this public repo.

## Prerequisites

- Proxmox host with a network bridge (typical `vmbr0`) and outbound internet.
- The homelab's Caddy reverse proxy on a fixed LAN IP (`<proxy-ip>` below), serving a wildcard name such as `*.home.example.com` with a valid certificate.
- The Proxmox firewall enabled at datacenter level, so per-LXC rules take effect (see [A.4](#a4-firewall-only-the-proxy-reaches-the-app)).
- Google Workspace account if you want to use OAuth User Type "Internal" (one less verification hassle); a regular Google account works with "External" but adds test-user management.
- A Windows host on the LAN with a share that's covered by Backblaze, and an SMB credentials file on the Proxmox host (`/root/.smbcredentials` or similar).

---

## Category A — Proxmox host

Everything in this section runs on the Proxmox host itself, as root.

### A.1 Mount the Windows SMB share for backups

Skip if you already have a working share mount (e.g. for other LXCs). Otherwise add a line like this to `/etc/fstab`:

```
//<windows-host-ip>/<share-name> /mnt/<mountpoint> cifs credentials=/root/.smbcredentials,_netdev,x-systemd.automount,noatime,rw,uid=100000,gid=100000,file_mode=0770,dir_mode=0770 0 0
```

Key options: `uid=100000,gid=100000` map the share's host-side ownership to "root inside an unprivileged LXC". `file_mode=0770,dir_mode=0770` enforces group-write semantics regardless of any chmod inside the container.

```bash
mkdir -p /mnt/<mountpoint>
mount -a
ls -la /mnt/<mountpoint>                      # should list share contents
```

Create the destination folder for our backups on the share:

```bash
mkdir -p /mnt/<mountpoint>/path/to/pocket-money-backups
```

### A.2 Create the LXC

In the Proxmox web UI, "Create CT":

- **Template**: Ubuntu 24.04 or similar minimal Debian/Ubuntu.
- **Disk**: 4 GB is plenty.
- **CPU**: 1 vCPU.
- **Memory**: 512 MB.
- **Network**: `eth0`, bridge `vmbr0`, IPv4 = **DHCP** (forgetting this leaves the container with no network — wrinkle 1).
- **Unprivileged**: yes (default).
- **Firewall**: tick it on the network device (used in [A.4](#a4-firewall-only-the-proxy-reaches-the-app)).

Then give the LXC a **fixed IP** (a DHCP reservation on the router for its MAC): Caddy proxies to it by address.

### A.3 Edit the LXC config for the backup mount

Stop the LXC, then edit `/etc/pve/lxc/<vmid>.conf`:

```
mp0: /mnt/<mountpoint>/path/to/pocket-money-backups,mp=/mnt/backups
```

The `mp0` line bind-mounts the share's backup folder to `/mnt/backups` inside the container. (Before ADR-0039 there were also three `tun` lines for Tailscale; they're no longer needed.)

Start the LXC again.

### A.4 Firewall: only the proxy reaches the app

The app listens on `0.0.0.0:3000` so the proxy can reach it over the LAN ([ADR-0039](adr/0039-lan-access-via-homelab-reverse-proxy.md)). This rule is what stops anything else on the LAN reaching it over plain HTTP. Add it to `/etc/pve/firewall/<vmid>.fw`, or the LXC's Firewall tab in the web UI:

```
[OPTIONS]
enable: 1
policy_in: ACCEPT

[RULES]
IN ACCEPT -source <proxy-ip> -p tcp -dport 3000 -log nolog # Caddy reverse proxy only
IN DROP -p tcp -dport 3000 -log nolog # everyone else
```

`policy_in: ACCEPT` keeps everything else as it was (SSH, ping); the default for an LXC firewall is to drop all inbound traffic. Only port 3000 is restricted.

Per-LXC rules only take effect if the firewall is also enabled at **Datacenter → Firewall → Options**, and the LXC's network device has `firewall=1`. Check with `pve-firewall status` on the host (`disabled/running` means the datacenter switch is off).

Enabling the datacenter firewall also turns on the **host's** own firewall, whose default input policy is DROP. Proxmox's built-in rules allow the web UI (8006) and SSH from the local network, but anything else listening on the host would be cut off. If the host had no firewall before and you don't want to start managing one now, enable the datacenter firewall with an inbound policy of ACCEPT, so the host behaves exactly as before and only LXCs with their own `enable: 1` are filtered. With no existing `/etc/pve/firewall/cluster.fw`, that's:

```
[OPTIONS]
enable: 1
policy_in: ACCEPT
```

Write the LXC's `.fw` file first, so its rules are in place the moment the datacenter switch goes on. Keep a second host shell open while you do it. The firewall picks up changes within about 10 seconds; check with `iptables-save | grep -- '--dport 3000'`, which should show the ACCEPT for `<proxy-ip>` then the DROP.

**Closed ports time out once the firewall is on.** On an LXC with its firewall enabled, a port with nothing listening no longer answers "connection refused": the reply is dropped (as conntrack-INVALID) and the client times out. So a timeout on port 3000 proves nothing while the app isn't listening on the LAN address. To test the rule before the app binds `0.0.0.0`, run a temporary listener on the LXC's LAN address (it doesn't clash with the app on `127.0.0.1:3000`). On the host:

```bash
pct exec <vmid> -- timeout 300 python3 -m http.server 3000 --bind <lxc-ip> --directory /var/empty
```

From the proxy, `curl http://<lxc-ip>:3000/` should get a 404 from the test server; from any other LAN machine it should time out. Ctrl+C when done.

Verify from another LAN machine once the app runs (see [Verification](#the-bind-and-the-firewall)).

---

## Category B — In-LXC bootstrap (pre-clone)

Everything in this section runs **inside the LXC** as root. You can't `make` anything yet — the Makefile doesn't exist until we clone the repo.

### B.1 Install base utilities

Fresh Ubuntu LXC templates are minimal. The following packages aren't there by default and we need each of them later (wrinkles 4, 5):

```bash
apt update
apt install -y curl unzip git make
```

### B.2 Install Bun

The project pins one Bun version in `.bun-version` (ADR-0041); install exactly that one. The repo isn't cloned yet at this step, so take the version from `.bun-version` on `main` (currently `1.3.14`).

The official installer drops the binary into the running user's `~/.bun/bin/`. As root, that's `/root/.bun/bin/bun` — but `/root` is mode 700, so the `pocket-money` service user can't traverse it (wrinkle 3). Install, then **copy** the binary to `/usr/local/bin` (don't symlink into `/root`). `bunx` is a symlink to `bun` in the same directory, as the installer makes it:

```bash
curl -fsSL https://bun.sh/install | bash -s "bun-v1.3.14"   # match .bun-version
install -m 755 /root/.bun/bin/bun /usr/local/bin/bun
ln -sf bun /usr/local/bin/bunx
bun --version                                 # verify
```

Use `install`, not `cp`: on an upgrade `cp` fails with "Text file busy" while the service is running. `install` replaces the file, and the running process keeps the old binary until it restarts. `make bun-install` does the same.

Both `bun` and `bunx` are needed — `bunx` is invoked by the Tailwind CSS build (wrinkle 6).

### B.3 Create the service user and directories

```bash
useradd --system --shell /usr/sbin/nologin --no-create-home pocket-money
mkdir -p /opt/pocket-money /var/lib/pocket-money
chown pocket-money:pocket-money /opt/pocket-money /var/lib/pocket-money
chmod 750 /var/lib/pocket-money
```

`/opt/pocket-money` stays at default `755` (code, not secret); `/var/lib/pocket-money` is `750` (the SQLite DB inevitably contains child names and transactions we'd rather lock down).

### B.4 Clone the repo

Clone **as the service user** so files end up with the right ownership from the start:

```bash
sudo -u pocket-money git clone https://github.com/<your-user>/pocket-money-tracker.git /opt/pocket-money
sudo -u pocket-money bun install --cwd /opt/pocket-money
```

If you `git pull` as root later, you'll get "fatal: detected dubious ownership" (wrinkle 7) — git refusing to operate on a repo owned by another user. Always operate on the repo as the `pocket-money` user.

---

## Category D — Web UI and secrets

### D.1 Add the app to the homelab reverse proxy

Add this block to the homelab's Caddyfile (inside the wildcard site block), then reload Caddy:

```
	# pocketmoney: Pocket Money Tracker. /api (backup API) is loopback-only, and /dev (the
	# DEV_MODE login bypass) must never be reachable via the proxy (ADR-0039, ADR-0028)
	@pocketmoney host pocketmoney.home.example.com
	handle @pocketmoney {
		@pocketmoney_blocked path /api /api/* /dev /dev/*
		respond @pocketmoney_blocked 403
		reverse_proxy <lxc-ip>:3000
	}
```

**Block both `/api` and `/api/*`.** In Caddy, `/api/*` only matches paths _under_ `/api/`, not the bare `/api`. No route answers at bare `/api` today, but if one is ever added to the `/api` group in `src/index.tsx` it would be exposed through the proxy without anyone noticing. Don't shorten the matcher to `/api*` instead: that also matches unrelated paths such as `/apiary`.

**Block `/dev` and `/dev/*` too.** `/dev/login` is the dev-mode login bypass (ADR-0028). It only exists when `DEV_MODE=true`, but if that were ever set in production by mistake, every device on the LAN could sign in as a parent. The same `/dev*` caution applies (`/devices` must still reach the app).

No DNS or certificate work is needed: the homelab's `*.home.example.com` record and wildcard certificate already cover the name.

### D.2 Create the Google OAuth client

In <https://console.cloud.google.com>:

1. **New Project** named something like "Pocket Money Tracker".
2. **APIs & Services → OAuth consent screen**:
   - **User Type**: Internal if you have Workspace and the only users are in your domain (cleanest — no unverified-app warning, no test users to manage). External otherwise.
   - **App information**: app name, support email.
   - **Scopes**: add `userinfo.email` and `userinfo.profile`.
   - **Test users**: required only for External — add every email that will use the app.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - **Application type**: Web application.
   - **Authorized redirect URIs**: `https://pocketmoney.home.example.com/auth/callback` — must match `GOOGLE_REDIRECT_URI` in `.env` byte-for-byte. If Google asks, add the domain (e.g. `example.com`) under the consent screen's authorised domains.
4. Copy the **Client ID** and **Client Secret** from the modal.

### D.3 Populate `.env` on the LXC

As the service user, copy and edit:

```bash
sudo -u pocket-money cp /opt/pocket-money/.env.example /opt/pocket-money/.env

# Generate fresh secrets (don't reuse from dev)
openssl rand -base64 32       # → COOKIE_SECRET
openssl rand -base64 32       # → BACKUP_API_KEY
```

Edit `/opt/pocket-money/.env` as root (file is owned by `pocket-money`, but root can write):

| Variable               | Value                                                           |
| ---------------------- | --------------------------------------------------------------- |
| `DATABASE_PATH`        | `/var/lib/pocket-money/pocket-money.db`                         |
| `COOKIE_SECRET`        | first `openssl` output                                          |
| `BACKUP_API_KEY`       | second `openssl` output                                         |
| `ALLOWED_EMAILS`       | comma-separated emails — must include every authorised parent   |
| `GOOGLE_CLIENT_ID`     | from D.2                                                        |
| `GOOGLE_CLIENT_SECRET` | from D.2                                                        |
| `GOOGLE_REDIRECT_URI`  | `https://pocketmoney.home.example.com/auth/callback`            |
| `BIND_ADDRESS`         | `0.0.0.0` (behind the proxy; the A.4 firewall rule is the gate) |
| `DEV_MODE`             | leave commented (defaults to `false`)                           |

Lock down the file (secrets):

```bash
chmod 600 /opt/pocket-money/.env
chown pocket-money:pocket-money /opt/pocket-money/.env
```

---

## Category C — Provision (one command)

With `.env` in place, install the systemd unit, sudoers entry, and backup cron in one go. Run as root:

```bash
sudo make -C /opt/pocket-money provision
```

That target runs `install-systemd-unit`, `install-sudoers`, and `install-cron` in order. Each is idempotent — safe to re-run if you change `scripts/pocket-money.service`, `scripts/deploy.sudoers`, or `scripts/backup.cron` later.

### First start

`make provision` installs the systemd unit but doesn't build the CSS or start the service. Use `make deploy` for that — it builds the CSS, then restarts the (currently stopped) unit. The same target handles every subsequent code change too — "land code on the box" is always `make deploy`, first time or hundredth.

```bash
sudo -u pocket-money make -C /opt/pocket-money deploy
systemctl status pocket-money
journalctl -u pocket-money -n 30 --no-pager
```

`git pull` and `bun install` inside the target are no-ops on first run (bootstrap step B.4 already did them); `make build` creates the CSS; `systemctl restart` on a stopped unit starts it just as well as it restarts a running one.

You're looking for a Pino startup line: `bindAddress: "0.0.0.0"` (from `BIND_ADDRESS`; `127.0.0.1` means it isn't set and Caddy can't reach the app), `port: 3000`, `devMode: false`, the right DB path.

---

## Verification

### The app

From any device on the home LAN (or the tailnet, via the homelab's subnet router):

```
https://pocketmoney.home.example.com/
```

Expected flow: Google sign-in → consent → bounce to `/auth/callback` → home page (empty state, styled).

### The bind and the firewall

Inside the LXC:

```bash
ss -tlnp | grep 3000                          # should show 0.0.0.0:3000
curl -s http://127.0.0.1:3000/health          # <span>ok</span> (loopback, used by the backup cron)
```

From another machine on the LAN (not the proxy):

```bash
curl -m 5 http://<lxc-ip>:3000/health                                   # must time out (firewall)
curl -s https://pocketmoney.home.example.com/health                     # <span>ok</span> (via Caddy)
curl -s -o /dev/null -w '%{http_code}\n' https://pocketmoney.home.example.com/api/backup   # 403 (blocked at the proxy)
curl -s -o /dev/null -w '%{http_code}\n' https://pocketmoney.home.example.com/api          # 403 (bare /api blocked too)
curl -s -o /dev/null -w '%{http_code}\n' https://pocketmoney.home.example.com/dev/login    # 403 (dev-mode bypass blocked)
```

If the direct request answers instead of timing out, the A.4 firewall rule isn't in force: fix it before anyone uses the app.

### A backup

Force a manual backup run to confirm the script + share mount + API key all work together:

```bash
/opt/pocket-money/scripts/backup.sh
ls -lh /mnt/backups/                          # should show pocket-money-YYYY-MM-DDTHH-MM-SS.json
```

The scheduled cron will run at 03:00 UTC daily; check `/var/log/syslog` afterwards for the entry.

---

## Regular ops

### Deploy a code change

On the LXC, as the service user (with the sudoers entry from `install-sudoers` providing the restart permission):

```bash
sudo -u pocket-money make -C /opt/pocket-money deploy
```

This does `git pull`, checks the installed Bun against `.bun-version` (`make bun-check`), then `bun install && make build && sudo systemctl restart pocket-money`.

**If the commits being deployed change the Makefile, pull first.** `make` reads the Makefile before its own `git pull` runs, so the deploy otherwise runs the _old_ recipe. That's how the first deploy after ADR-0041 would have skipped `bun-check`. It's always safe to pull first; the deploy's own pull is then a no-op:

```bash
sudo -u pocket-money git -C /opt/pocket-money pull
sudo -u pocket-money make -C /opt/pocket-money deploy
```

### Upgrade Bun

When a commit bumps `.bun-version`, `make deploy` stops at the Bun check with a message to upgrade. The new code is already pulled at that point, but nothing is installed or restarted, so the running service is unaffected. Upgrade before the next restart or reboot, or the service would start the new code on the old Bun. As root, install the new version (the target also copies it to `/usr/local/bin`; that works with the service running), then deploy again, which restarts onto the new Bun:

```bash
sudo make -C /opt/pocket-money bun-install
sudo -u pocket-money make -C /opt/pocket-money deploy
```

### Watch logs

```bash
journalctl -u pocket-money -fn 50
```

### Update a Category C artifact

Edit the artifact in `scripts/`, commit, push, deploy, then re-run the relevant install target:

```bash
sudo -u pocket-money make -C /opt/pocket-money deploy
sudo make -C /opt/pocket-money install-systemd-unit    # or install-sudoers, or install-cron
```

Or just `sudo make provision` to reinstall all three. Both are idempotent.

---

## Migrating an existing install from Tailscale

For an LXC that was set up the pre-[ADR-0039](adr/0039-lan-access-via-homelab-reverse-proxy.md) way (Tailscale in the LXC, `tailscale serve`, loopback bind). **The order matters:** the app must not listen on `0.0.0.0` until the firewall rule is in force and Tailscale is gone. Otherwise plain-HTTP port 3000 is open to the LAN, or to the tailnet (whose interface the Proxmox firewall doesn't see).

0. **Back up first.** Inside the LXC run `/opt/pocket-money/scripts/backup.sh` (see [A backup](#a-backup)), and on the host take a snapshot or vzdump of the LXC. After step 4 has purged Tailscale, going back to the old setup means reinstalling it, so the host-level backup is the cheap rollback.

   `pct snapshot` fails with "snapshot feature is not available" when the LXC has a bind mount (the `mp0` backup share). Use a vzdump instead; it skips bind mounts, and stop mode takes the LXC offline for under a minute for a consistent SQLite copy:

   ```bash
   vzdump <vmid> --mode stop --storage local --compress zstd
   # rollback: pct stop <vmid>; pct restore <vmid> /var/lib/vz/dump/vzdump-lxc-<vmid>-<timestamp>.tar.zst --force; pct start <vmid>
   ```

1. **Deploy the code.** Merge to `main`, then on the LXC `sudo -u pocket-money git -C /opt/pocket-money pull` followed by `sudo -u pocket-money make -C /opt/pocket-money deploy` (pull first: see [Deploy a code change](#deploy-a-code-change)). Deploying the code on its own, before any network change, keeps code problems and network problems apart. With `BIND_ADDRESS` unset the app still binds `127.0.0.1`, so nothing changes yet. The startup log line should now show `bindAddress: "127.0.0.1"`.
2. **Prepare the new path while the old one still works:**
   - Give the LXC a fixed IP (DHCP reservation for its MAC) — see [A.2](#a2-create-the-lxc).
   - Add the Caddy block and reload Caddy — see [D.1](#d1-add-the-app-to-the-homelab-reverse-proxy). Until step 5 the new name returns 502; that's expected.
   - In Google Cloud Console, **add** `https://pocketmoney.home.example.com/auth/callback` as a second authorised redirect URI — see [D.2](#d2-create-the-google-oauth-client). Keep the `ts.net` one for now.
3. **Firewall.** Add the rules from [A.4](#a4-firewall-only-the-proxy-reaches-the-app), and make sure the datacenter firewall is enabled (if it was off, see A.4 for enabling it without changing the host). Check with `pve-firewall status` on the host. **Prove the rule now, while Tailscale still works,** with the temporary listener from A.4: a timeout on its own proves nothing, because closed ports time out once the firewall is on.
4. **Remove Tailscale.** Inside the LXC:

   ```bash
   tailscale serve reset
   tailscale logout
   apt purge -y tailscale
   rm -rf /var/lib/tailscale                     # purge leaves the old node state behind
   ```

   Then delete the machine in the Tailscale admin console (Machines): in practice `tailscale logout` left it listed.

   Then **on the host** (not inside the LXC: `/etc/pve` only exists on the host), stop the LXC, delete the two `tun` lines (`lxc.cgroup2.devices.allow: c 10:200 rwm` and `lxc.mount.entry: /dev/net/tun …`) from `/etc/pve/lxc/<vmid>.conf`, make sure `net0` has `firewall=1`, and start it again (or skip the stop/start and let the reboot in step 5 pick the change up). Leave `features: nesting=1` alone. The old tailnet URL stops working from here on. The app is unreachable by either name until step 5, so do steps 4–6 together, when nobody is using it.

5. **Switch the bind.** In `/opt/pocket-money/.env` set `BIND_ADDRESS=0.0.0.0` and change `GOOGLE_REDIRECT_URI` to `https://pocketmoney.home.example.com/auth/callback`, then `systemctl restart pocket-money` (or `pct reboot <vmid>` on the host, which also applies the step 4 config change). The startup log line should show `bindAddress: "0.0.0.0"`.
6. **Verify straight away** with the checks in [The bind and the firewall](#the-bind-and-the-firewall). If the direct `http://<lxc-ip>:3000/health` request answers instead of timing out, set `BIND_ADDRESS` back to `127.0.0.1` and restart until the firewall is fixed. Then sign in via the new name, and run a manual backup ([A backup](#a-backup)) to confirm the loopback path still works.
7. **Tidy up.** Remove the old `https://<magicdns-hostname>/auth/callback` redirect URI from the Google OAuth client.

---

## Wrinkles to watch for

These bit us during the first install. Knowing about them up front saves debugging time.

1. **LXC has no networking after first boot.** Easy to miss `ip=dhcp` when creating the LXC. Symptom: `ping 192.168.1.1` returns "Network is unreachable". Recreate or `pct set <vmid> -net0 name=eth0,bridge=vmbr0,ip=dhcp` and restart.

2. _(Removed: Tailscale-specific, no longer applies since [ADR-0039](adr/0039-lan-access-via-homelab-reverse-proxy.md).)_

3. **`sudo -u pocket-money bun install` returns "Permission denied".** Bun installer drops the binary in `/root/.bun/bin/bun`, but `/root` is mode 700. Symlinking from `/usr/local/bin` doesn't help — the service user still can't traverse `/root`. **Copy** the binary, don't symlink. See [B.2](#b2-install-bun).

4. **`make: bunx: No such file or directory`.** Same wrinkle as 3, second instance. The Tailwind CSS build runs `bunx`, which the installer puts in `/root/.bun/bin/` as a symlink to `bun`. Add the same symlink in `/usr/local/bin` (`ln -sf bun /usr/local/bin/bunx`).

5. **`git pull` as root fails with "dubious ownership".** Repo is owned by `pocket-money`; git refuses to operate when run as a different user. Always operate on the repo as the service user (`sudo -u pocket-money git pull`, or run `make deploy` as the service user — which does the right thing).

6. **OAuth "Access blocked: This app's request is invalid".** Two causes:
   - `GOOGLE_REDIRECT_URI` in `.env` doesn't match what's registered in Google Cloud Console — must be byte-for-byte identical.
   - For User Type "External" + Testing, the authenticating email isn't in the test-users list. Add it, or switch to "Internal" if you have Workspace.

7. _(Removed: Tailscale-specific, no longer applies since [ADR-0039](adr/0039-lan-access-via-homelab-reverse-proxy.md).)_

8. **Backup script fails: "Permission denied" writing to `/mnt/backups`.** The share is mounted with `uid=100000,gid=100000` (root in an unprivileged LXC). The backup script runs as root inside the LXC (via cron's `0 3 * * * root …` entry), which is exactly UID 100000 on the host. If you accidentally run it as the `pocket-money` user (UID 999 in container = 100999 on host), the write is rejected.

9. **`pct exec <vmid> -- bun --version` fails with `Failed to exec "bun"`.** `pct exec` runs with a minimal PATH that doesn't include `/usr/local/bin`. Bun is there; use the full path (`/usr/local/bin/bun`), or `pct enter <vmid>` for a normal shell.

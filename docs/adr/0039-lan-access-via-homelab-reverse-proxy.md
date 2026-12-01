# ADR-0039: LAN access via the homelab's Caddy reverse proxy

## Status

Accepted

Supersedes ADR-0031 (HTTPS via Tailscale Serve) and the networking parts of ADR-0009 (Tailscale MagicDNS as the hostname; tailnet-only access).

## Context

The app has been tailnet-only: Tailscale inside the LXC, `tailscale serve` for HTTPS on the MagicDNS name, and the app bound to `127.0.0.1` (ADR-0009, ADR-0031). That works for one parent, but the other parent needs to use it too, won't install Tailscale on their phone, and only ever uses the app at home on the LAN.

Since ADR-0031 was written, the homelab has gained a shared reverse proxy: Caddy, on its own LXC at a fixed LAN address (`<proxy-ip>` below). It holds a Let's Encrypt wildcard certificate for `*.home.example.com` and serves LAN services under that name. `*.home.example.com` is a public DNS record pointing to the private IP, so it resolves on every home Wi-Fi network and on the tailnet, but nothing is reachable from the internet (the WAN is CGNAT). The homelab's own decision record sets the policy: household apps go on the LAN behind Caddy, and private, single-user services go on the tailnet.

(`example.com` and `<proxy-ip>` are placeholders; the real values are kept in the homelab's own docs, not in this public repo.)

Options considered:

1. **Stay on the tailnet and invite the other parent.** Needs Tailscale on their phone. Rejected.
2. **Tailscale node sharing to her own tailnet.** Same problem. Rejected.
3. **LAN access behind the homelab Caddy proxy, at `pocketmoney.home.example.com`.** Nothing to install. Google OAuth accepts the redirect URI: it's HTTPS on a real domain, and the browser does the redirect, so Google never needs to reach the app. **Chosen.**

## Decision

- The app is served at **`https://pocketmoney.home.example.com/`**. Caddy terminates TLS with the homelab's wildcard certificate and proxies to `http://<lxc-ip>:3000`.
- A new optional env var, **`BIND_ADDRESS`** (default `127.0.0.1`), sets the production listen address. In the homelab it is **`0.0.0.0`**: Caddy reaches the app over the LAN, and the backup cron (ADR-0017) keeps calling `http://127.0.0.1:3000/api/backup` over loopback. Dev mode still always binds `0.0.0.0` (ADR-0031's dev-mode exception).
- **Only the proxy can reach the app port.** The Proxmox firewall on the LXC allows TCP 3000 from `<proxy-ip>` only. This replaces the loopback-only bind as the "nothing bypasses HTTPS" guarantee.
- **The backup API isn't exposed through the proxy.** Caddy answers both `/api` and `/api/*` with 403 for this host (`/api/*` alone doesn't match the bare `/api`), so `/api/backup` stays reachable only over loopback, from the cron inside the LXC.
- **Neither is the dev-mode login.** Caddy also answers `/dev` and `/dev/*` with 403. `/dev/login` (ADR-0028) only exists when `DEV_MODE=true`, but ADR-0028 counted on the tailnet to limit the damage if that were ever set in production by mistake. Blocking it at the proxy replaces that boundary without a code change.
- `GOOGLE_REDIRECT_URI` becomes `https://pocketmoney.home.example.com/auth/callback`, registered in the Google OAuth client.
- **Tailscale is removed from the LXC.** With `0.0.0.0` the plain-HTTP port would otherwise be open on the tailnet interface, which the Proxmox firewall doesn't see. Its tun lines in the LXC config can go too. The tailnet still reaches the app the same way as every `*.home` name: through the homelab's Pi-hole subnet router to Caddy.
- The app's own checks are unchanged:
  - Google OAuth plus the email allowlist (ADR-0002).
  - `Secure` session cookies (ADR-0016): HTTPS ends at Caddy, and the browser only sees HTTPS.
  - The CSRF `Origin` check (`session-middleware.ts`): Caddy passes the `Host` header through unchanged, so `Origin` and `Host` still match.

## Consequences

- **The other parent can use the app from any home Wi-Fi with no app to install.** Away from home, it works only for devices on the tailnet.
- **Protection drops from two layers to one.** Before, an attacker needed to be on the tailnet _and_ hold an allowlisted Google account. Now any device on the home LAN (kids' tablets, IoT) can reach the login page. Accepted: nothing is published to the internet, and only allowlisted Google accounts get past `/auth/callback`. The pre-login attack surface is the OAuth routes, `/health` and static assets.
- **ADR-0028's risk changes.** Without the proxy block, `DEV_MODE=true` in production would let any LAN device sign in as a parent through `/dev/login`; before, only tailnet devices could. The block, the explicit opt-in and the startup warning now cover it.
- **The Proxmox firewall rule is load-bearing.** Without it, anything on the LAN could reach port 3000 over plain HTTP. Deployment must verify it (see `docs/deployment.md`).
- **New dependency on the homelab's Caddy LXC.** If it's down, the app is unreachable; there's no direct fallback, by design. Certificate renewal is Caddy's job, not Tailscale's.
- **The LXC needs a fixed LAN IP** (a DHCP reservation), because Caddy proxies to it by address.
- **ADR-0017's defence in depth changes.** The backup API was protected by the tailnet plus the API key. It's now protected by the proxy's `/api/*` block plus the firewall, then the API key.
- `tailscale funnel` (forbidden by ADR-0031) is moot: there's no Tailscale on the LXC.

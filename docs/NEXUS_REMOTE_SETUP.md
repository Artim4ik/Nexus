# NEXUS Remote — Windows / Android

Remote control is an **opt-in controller for the existing local NEXUS Electron orchestrator**. Its worker processes, worktrees and SQLite database remain on the main Windows PC.

## Quick start

1. Install NEXUS on the main Windows computer using the Windows EXE artifact from the packaging workflow (unsigned experimental build).
2. Open **NEXUS → Settings → Remote Orchestrator → Enable remote access**.
3. Install and log into [Tailscale](https://tailscale.com/) on the main PC and on the other PC/Android device, in the **same tailnet**. Do not use Funnel.
4. On the main PC, run the command displayed in NEXUS Settings: `tailscale serve --bg --https=443 http://127.0.0.1:47931`. This is the only local provisioning step; **no PowerShell administrator bypass** is performed by NEXUS.
5. From another PC, open the device's HTTPS Tailscale Serve URL. On Android, install the `NEXUS-Remote-Android-APK` artifact and enter the same `https://<device>.<tailnet>.ts.net` URL.
6. Enter the 43-character access key shown in Settings. The web UI holds it in **sessionStorage**, not in the address bar or a URL query.

You can view task status and summarized results, create a plan for an already configured local project, run the scheduler, stop/resume, approve/reject/cancel/retry tasks. Remote access does **not** expose raw shell execution, file access, Git merges or unreviewed tool gateway privileges.

## Security boundaries

- Remote HTTP server binds **only to `127.0.0.1:47931`**, never `0.0.0.0`. You must enable it yourself in Settings.
- A high-entropy random bearer key is generated locally and stored in NEXUS's existing local SQLite settings. Disable/rotate to revoke active remote sessions.
- Tailscale Serve provides a tailnet-scoped HTTPS endpoint. Both devices need working Tailscale connectivity; a raw port forward or public Tailscale Funnel is not supported.
- Android APK accepts only an HTTPS `*.ts.net` server, rejects invalid TLS certificates and blocks external browser navigation. It does not bundle credentials, request storage access, or use a JavaScript native bridge.
- The server does not return local paths, agent prompts, full logs or git diffs. It enforces a small action allowlist, checks browser request origin, and authenticates all API calls.
- Running remote UI does **not** prove real agent process availability. The main PC must stay on, connected, and configured with provider CLIs.

## Build artifacts

Workflow: `.github/workflows/nexus-packages.yml`, triggered for remote-control PRs and via manual dispatch. Windows job builds Electron + existing Tailwind Vite renderer and produces an **unsigned** `NEXUS-Setup-*.exe`; Windows SmartScreen may warn. Android job builds an **installable debug-signed** `app-debug.apk`; it is not a Play Store production release. Neither artifact is production-signed or published to an app store.

### Follow-up verification before production

- Run a Windows GUI E2E check of the installed EXE, including CLI providers and SQLite recovery.
- Test end-to-end with two logged-in Tailscale devices, using a real Android phone.
- Sign the Windows installer and the release APK with user-controlled signing keys (never commit private keys).
- Add Android lifecycle, accessibility, backup/restore and token-rotation tests.

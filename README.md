# Suga — private short-video publishing workspace

A replacement for the previous Python backup scripts. Node.js 22+, Express, a self-hosted dashboard, official OAuth connection flows for YouTube, Instagram, Threads and TikTok, and a persistent publishing queue.

**Status:** implemented and locally tested; live platform authorization/publishing is **not verified**. No developer credentials or real social accounts are bundled. There is no authorization bypass. The code does not silently connect accounts, scrape passwords, download existing YouTube Shorts, or monitor channels for new posts. Submit an original video URL once to distribute it. The always-on Node process automatically advances submitted jobs. Deployment targets Suga hosting only; no other host integration is included.

## What works in the application

- Password-only private workspace. Salted scrypt hashes, never a hardcoded/default password.
- After **five failed attempts**, the whole workspace is locked for **five minutes**, including attempts with the correct password. The counter is atomic and shared across deployed instances using PostgreSQL; changing an IP header cannot bypass it. Successful login resets the counter. This global policy intentionally permits denial of service through deliberate bad attempts; use host-level rate limiting/WAF too.
- Eight-hour, non-sliding server-side sessions; random session tokens stored hashed; HttpOnly, SameSite=Lax cookies, Secure and `__Host-` in HTTPS. Logout invalidates the session.
- Exact-Origin protection for mutations, Helmet security headers, restrictive CSP, no third-party frontend scripts/fonts, no HTML interpolation of captions.
- OAuth state is single-use, session-bound, ten-minute expiry; Google uses PKCE. Tokens are encrypted at rest with AES-256-GCM. Tokens and client secrets never go to the browser.
- Each submission has one title, description, and hashtag string. Instagram/Threads/TikTok receive the exact same combined caption; YouTube gets the title separately and that caption in its description. A common 500-character caption limit and 100-character title limit avoid silent truncation. Platforms may render hashtags differently and do not expose identical title/description fields.
- Instagram and Threads: create video container, poll readiness, publish. **These may be public.** YouTube uploads are **private**; TikTok uses **SELF_ONLY** and disables interactions. No hidden public-posting option.
- Tokens with refresh tokens (YouTube/TikTok) refresh on use. Instagram/Threads exchange for long-lived tokens at connection time; reconnect when they expire. No automatic Meta refresh scheduler is included.
- Upload MP4s directly to the app (100 MB per file, 500 MB total, seven-day retention), without an external storage service. Temporary unlisted random links let platforms fetch the files. Anyone holding such a link can read the video until it expires or is deleted. The MP4 container header is checked; this is not a malware scan or transcoder. An optional storage-host allowlist supports external video URLs. YouTube transfers stream without buffering the whole file, refuse redirects, require a video MIME type and known length, and cap size at 100 MB.
- Up to 100 queue/history entries. Jobs are claimed atomically before external API calls. No automatic retry of errors or ambiguous side effects, to avoid duplicate posts. `sending` after an interrupted process requires operator reconciliation with the platform. Finished/failed history can be removed; this does not delete a remote post.

## Local setup

```sh
npm ci
cp .env.example .env
# In bash, enter a new strong password without echoing or putting it in shell history:
read -rs -p 'Workspace password: ' P; echo
printf '%s' "$P" | npm run --silent password
unset P
# Copy the resulting PASSWORD_HASH into .env. Never commit .env or the hash.
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# Set TOKEN_KEY to that output in .env.
npm start
```

Set `APP_URL=http://localhost:3000` for local development, or the **exact HTTPS origin** of your deployment (no trailing slash). For an Arena live preview use its HTTPS origin, not localhost. The server binds to `0.0.0.0:3000`. All browser requests use same-origin relative paths.

SQLite under ignored `data/` works for local development. On Suga, mount a persistent volume at `/data` and set `DATA_DIR=/data` (the Dockerfile default). Keep exactly **one replica and one Node process** with SQLite. Production refuses to start unless `DATA_DIR` is absolute or `DATABASE_URL` is set; the operator must actually mount durable storage. Back up the volume **and** encryption key; changing `TOKEN_KEY` makes existing tokens unreadable. An optional PostgreSQL backend supports a shared atomic state row; use verified TLS, scoped credentials and backups if choosing that alternative. Uploaded media still needs the persistent volume. Schema creation is automatic. Passwords, tokens, local state, and media are not committed. For the supplied workspace, the requested password was configured only in the ignored local environment; it is not included in this repository. Treat any password shared in chat as exposed and change it before public use.

## Platform configuration (unavoidable one-time owner setup)

Create official developer applications in each platform's console. Put their client IDs and secrets into server environment variables; **do not send secrets in chat**. Then the dashboard offers direct platform login/consent, without typing platform credentials into Suga.

| Platform | Environment prefix | Exact callback path | Notes |
| --- | --- | --- | --- |
| YouTube | `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | `/oauth/youtube/callback` | Google web OAuth client; enable YouTube Data API. Upload and readonly scopes. Testing-mode refresh expiry, verification, quota and private-upload restrictions apply. |
| Instagram | `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET` | `/oauth/instagram/callback` | Instagram API with Instagram Login. Professional account required. `instagram_business_basic`, `instagram_business_content_publish`; configure approved testers or obtain app review. This is not the Facebook Login/Page-token flow. |
| Threads | `THREADS_CLIENT_ID`, `THREADS_CLIENT_SECRET` | `/oauth/threads/callback` | Threads app; `threads_basic`, `threads_content_publish`; app review/tester requirements. |
| TikTok | `TIKTOK_CLIENT_ID`, `TIKTOK_CLIENT_SECRET` | `/oauth/tiktok/callback` | Login Kit + Content Posting API with `user.info.basic,video.publish`. Client ID here is TikTok's client key. URL ownership verification for pull-from-URL, app audit, creator privacy choices and content restrictions apply. This private-only implementation is not a substitute for passing TikTok's UX/audit review. |

Prepend your exact `APP_URL` to each callback. Register URLs in the provider consoles. Only approved permissions can be granted; no app can obtain “manage everything” without platform approval or consent. Connection success does not guarantee permission to publish a given video.

App uploads need no external storage configuration. Optionally add operator-controlled public video storage hostnames to `MEDIA_HOSTS`, comma-separated. Example: `media.your-domain.example`. Use a direct HTTPS MP4 URL readable by all selected platforms, with sufficient expiry. Never allow a general proxy, arbitrary user-controlled storage, a localhost/private-address hostname, or a shortener. DNS for allowed media hosts is trusted configuration; this is not an arbitrary-URL fetch service. Do not paste YouTube watch URLs. Vertical format, codec, duration, size, rights, API usage and account eligibility must meet each platform's current rules.

The application never asks for your social passwords. To disconnect fully, also revoke Suga in each platform's app settings: dashboard disconnect deletes the local encrypted credential, not the upstream grant. An in-flight publish may already have been accepted when you disconnect.

## Deploy on Suga only (free plan)

Suga is the hosting service at **[suga.app](https://suga.app/)**, not an address this application can take over. Use the free **generated HTTPS `*.suga.run` URL** from your service. The [Suga quickstart](https://docs.suga.app/quickstart) describes generated addresses. Custom domains are not included on its Free plan according to the [pricing table](https://suga.app/pricing).

As checked on 2026-12-09, Suga advertises a Free plan with no credit card: one project, one environment, one replica, 0.1 vCPU, 256 MiB RAM and 1 GB storage. These are tight limits, not unlimited video hosting. This app uses a single container, SQLite on a volume, and streamed video transfers to fit a small private workspace. Live resource use and provider behavior still need verification; pricing/limits can change. Do not enable a paid upgrade to deploy this repository.

### Owner steps in the Suga dashboard

1. Sign up/sign in at [dashboard.suga.app](https://dashboard.suga.app/signup) and choose the **Free** plan. Import this GitHub repository as a new project. Choose the checked-in **Dockerfile** for the Node container. This repo contains no other hosting integration.
2. Keep **one replica**, within the free CPU/RAM allocation. Attach a persistent volume within the 1 GB free allowance at **`/data`**. Ensure it is writable by container UID/GID **1000:1000** (`node`). Do not use ephemeral disk for your database or uploads. An empty/new volume resets account connections, login counters, sessions and jobs; losing it is not a supported password recovery method.
3. Expose container port **3000** through Suga's generated **public HTTPS URL** (Networking → Addresses → Add public URL). Use `/healthz` as the health-check path. Save the generated origin; do not guess one.
4. In the service's saved environment/secret variables, set:
   - `NODE_ENV=production`, `PORT=3000`, `DATA_DIR=/data` (also in the Dockerfile).
   - `APP_URL=https://<the-actual-generated-host>.suga.run` (exact real origin, no slash).
   - `PASSWORD_HASH` and `TOKEN_KEY` generated locally as above. Set a new password before public deployment; the requested password is only configured in the ignored development environment.
   - Each official platform's client ID/secret after completing developer-app setup.
   - Optionally `MEDIA_HOSTS` for your own external video hosts; leave empty if uploading to this app.
5. Save variables, review the draft, and deploy. Register that exact generated origin plus each callback path with the platform developer consoles. Missing security configuration stops startup rather than creating an open site.
6. Visit the generated HTTPS URL, enter your workspace password, authorize accounts, upload your short, enter title/description/hashtags, select destinations, and confirm publication. The worker checks queued and processing deliveries every 30 seconds while the service is running. The **Process / check status** button can also advance a job. Paused or stopped services cannot run automation.
7. Test a small private video first, check each platform's result, and monitor Suga's memory/storage and platform quota. Instagram and Threads can publish publicly even during tests. TikTok pull-from-URL requires verifying URL ownership; the provider may not accept a generated hosting subdomain for verification. If so, TikTok delivery cannot work on that address without an approved ownership-verification method; there is no bypass in this app.

No Suga account was accessed, deployment created, public hostname assigned or paid service provisioned by this change. Arena has no Suga connector in this session. The owner must complete dashboard setup. A Docker daemon is not available in the development sandbox, so the container build remains unverified. The Node app and test suite run directly in the sandbox.

No application can promise “no hacker.” Enable Suga's available WAF/rate controls, secure your accounts with MFA, rotate secrets, patch dependencies, restrict volume access and keep backups. A shared workspace password is not a multi-user identity system or MFA. Public health status and unlisted media links do not grant dashboard access. `PREVIEW_EMBED=true` is only for the Arena development preview; leave it unset on Suga so framing is denied.

### Media cleanup

Expired uploads are deleted during worker sweeps. To remove an unneeded upload early, send an authenticated same-origin `DELETE /api/media/<id>` request (the ID is in its URL). Deletion is blocked while a queued/processing/sending job needs the file. Removing a queue/history record does not remove its media or remote post. The browser currently exposes upload and publishing controls, not a media-library management screen. Do not upload irreplaceable originals; keep your own backups.

## Tests

```sh
npm test
npm audit --omit=dev --audit-level=high
```

Tests cover password lockout including concurrent attempts, fake-IP non-bypass, session expiry/logout, HTTPS cookie flags, Origin checks, invalid OAuth state, missing credentials, token encryption/tampering, allowlisted URLs, consent validation, shared captions, local upload access/expiry/validation, and mocked queue delivery. Tests do not publish real videos or prove app-review approval. PostgreSQL and Suga live deployment need separate integration verification. OAuth provider APIs are unreachable from the restricted development sandbox; platform adapters remain unverified against live services.

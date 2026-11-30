# Installable app and offline browsing

Riviamigo ships as an installable progressive web app (PWA). This page covers
how it is built and the rules that keep it safe to change. The user-facing
guide is [Install Riviamigo as an app](../guides/install-app.md).

## Pieces

| Piece | Location | Role |
| --- | --- | --- |
| Web app manifest | `apps/web/public/manifest.webmanifest` | Name, colors, icons, shortcuts, `standalone` display. |
| Icons | `apps/web/public/pwa/` | 192/512 `any` icons, 192/512 `maskable` icons, 180 px Apple touch icon. Rendered from `docs/assets/readme/logo-lockup-dark.png`. |
| Head metadata | `apps/web/index.html` | Manifest link, Apple standalone tags, `viewport-fit=cover`, fallback `theme-color`. |
| Service worker source | `apps/web/sw/service-worker.ts` | Install, activate, and fetch handling. Type-checked with `apps/web/sw/tsconfig.json` (WebWorker lib). |
| Routing rules | `apps/web/src/pwa/serviceWorkerRouting.ts` | Pure request classification and shell validation, shared by the worker and its unit tests. |
| Build plugin | `apps/web/tooling/pwaServiceWorkerPlugin.ts` | Bundles the worker with esbuild and injects this build's precache manifest as `dist/sw.js`. Runs only for `vite build`. |
| Registration and updates | `apps/web/src/pwa/serviceWorkerRegistration.ts` | Registers `/sw.js` in production, detects a waiting build, applies it on request. |
| Install prompt | `apps/web/src/pwa/installPrompt.ts`, `apps/web/src/features/settings/InstallAppCard.tsx` | Captures `beforeinstallprompt`; Settings → Appearance offers install or platform instructions. |
| Theme color | `apps/web/src/pwa/themeColor.ts` | Keeps `<meta name="theme-color">` equal to the active `--rm-bg-surface` token. |
| Offline session | `packages/hooks/src/serverReachability.ts`, `packages/hooks/src/useAuth.ts`, `apps/web/src/components/layout/AuthGuard.tsx` | Tells "signed out" apart from "server unreachable" and shows saved data read-only. |
| Status banner | `apps/web/src/components/layout/AppStatusBanner.tsx` | Offline and update-ready notices above page content. |
| Edge config | `compose/nginx/nginx.conf` | `no-cache` for `sw.js` and the manifest, manifest media type, `worker-src`/`manifest-src` CSP. |

## Service worker policy

The worker serves only the static application shell and build output. It never
caches or answers API traffic.

- **Never intercepted:** non-GET requests, cross-origin requests, `/v1/*`,
  `/v2/*`, `/health`, websockets, and `/sw.js` itself. These include the
  single-use OIDC callback, so navigation preload stays disabled: it would issue
  a second request for navigations the worker bypasses.
- **Navigations:** network first. The precached `index.html` is used only when
  the network request throws. A reachable server's response, including an
  identity-aware proxy's sign-in redirect, always reaches the page.
- **`/assets/*` (content-hashed):** cache first from the precache, then the
  runtime cache, then the network. Tabs still running an older build keep
  loading their lazy chunks after a deploy removes them from the server.
- **Public icons, brand art, packaged vehicle fallbacks:** served from cache and
  revalidated in the background.

### Precache and versioning

The build plugin precaches every emitted JS, CSS, and font file plus the public
SVGs, manifest, and `pwa/` icons. Source maps and vehicle fixture images are
excluded. The manifest version is a hash of the precached file names, public
file contents, and `index.html`, so any deploy that changes the shell produces a
new `sw.js`.

On install the worker fetches `/index.html` with `cache: 'reload'` and stores it
only when it is a same-origin, unredirected `200 text/html` response that
references this build's entry chunk. A proxy sign-in page or error page aborts
the install; the browser retries on a later visit. Activation deletes older
`riviamigo-precache-*` caches.

### Updates

A new worker installs in the background and waits. When one is waiting and the
page already has a controller, the status banner offers **Reload**. Accepting
posts `riviamigo:skip-waiting`; the new worker activates and only the tab that
asked reloads. Other open tabs keep their loaded build, so unsaved edits there
are not discarded. Open tabs check for a newer worker hourly and whenever they
become visible.

### Turning the worker off

A build made with `VITE_PWA_DISABLED=true` (for the image, `docker build
--build-arg VITE_PWA_DISABLED=true` against `compose/Dockerfile`) unregisters
any existing worker on load instead of registering one. Use it only as a release-level escape hatch;
because navigations are network first, a normal deploy already replaces the
shell for every online client.

## Offline browsing

The query cache already persists selected query roots to `localStorage` per
user for up to 24 hours (`apps/web/src/queryClient.ts`). Offline browsing reuses
that cache; it does not add a second store.

1. The transport reports every response and connection failure to
   `useServerReachability`. A request that never reaches the server is
   `NETWORK_ERROR`. A 502, 503, or 504 **without** the API's JSON error envelope
   is `SERVER_UNAVAILABLE` (the gateway answered, the API did not). The API's own
   502/503/504 responses, such as an unavailable Rivian upstream, keep their
   API code and count as reachable. Caller-cancelled requests are ignored.
2. `resumeSessionOutcome()` returns `resumed`, `signed-out`, or `unreachable`.
   `resumeSession()` remains the boolean wrapper.
3. On bootstrap, an `unreachable` outcome with a persisted user id and a fresh
   saved cache calls `enterOfflineSession(userId)`. There is no access token in
   this state, so every `useAuthReady`-gated query stays idle and renders only
   cached data. A `signed-out` outcome, or no saved cache, goes to sign-in as
   before.
4. While offline (or whenever the server is unreachable), `AuthGuard` probes
   `GET /v1/auth/config` with backoff (5 s up to 60 s), immediately on the
   browser `online` event, when the tab becomes visible, and when the banner's
   **Retry now** is pressed. When the server answers, an offline session
   resumes for real or ends at sign-in; an online session refetches queries
   that failed during the outage.
5. The cache is not re-saved while the server is unreachable, so offline use
   does not extend the 24-hour limit. Signing out still clears it.

Offline browsing persists the account context the shell needs (`me`, theme,
time zone, unit preferences) alongside the existing history roots. Full-density
metric series are not persisted, so charts that were not cached show their
normal loading state until the connection returns.

### Security notes

- Offline mode never fabricates authentication. It shows data that was already
  stored on the device for that user, under the same 24-hour, per-user rules as
  before, and clears on sign-out.
- An explicit sign-out removes the persisted user id, so offline mode cannot
  start for a signed-out browser.
- A different account resuming after offline browsing clears the previous
  account's in-memory data before hydrating its own.

## Mobile standalone layout

`viewport-fit=cover` makes `env(safe-area-inset-*)` meaningful. The shared mobile
header in `packages/ui/src/primitives/Sidebar.tsx` adds the top inset to its
height and padding and the side insets to its horizontal padding;
`AppLayout`'s content wrapper offsets by the same amount and pads for the
bottom and side insets. iOS uses `apple-mobile-web-app-status-bar-style:
default`, so the status bar follows `theme-color` instead of drawing white
text over a light header.

## Verification

- Unit tests: `apps/web/src/pwa/__tests__/`, `apps/web/src/test/serverReachability.test.ts`,
  `apps/web/src/test/appStatusBanner.test.tsx`, and the offline cases in
  `apps/web/src/test/authGuard.test.tsx`.
- `pnpm --filter @riviamigo/web build` prints the precache summary
  (`[pwa] sw.js <version>: <n> precached files`).
- Manual: serve a production build (`vite preview`), check the Application panel
  for the manifest and an activated worker, then stop the API and reload to see
  the offline banner over saved data.

## Not included

Push notifications need a server-side alert system that does not exist yet.
They are tracked on the [roadmap](../roadmap.md).

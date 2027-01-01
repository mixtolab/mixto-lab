# 0058. Security headers and content policy

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed; one point changed by [ADR
0383](0383-google-apple-and-another-provider-set-up-from-the-app.md): the routes with a token carry
`Referrer-Policy: strict-origin`. Fix (S2: CN-01, plus SR-02, SR-05 and CN-02 of the issue's
comment). It touches sensitive routes: `apps/web/src/proxy.ts` and `apps/web/src/server/auth/`
(`auth.ts`, `actions.ts`, `paths.ts`, `instance.ts`, `oidc-http.ts` and the test `auth.test.ts`).
Anything marked as a proposal was not requested. What the review changed is at the end, in "Changes from
the review".

## What changes from earlier ADRs

From [ADR 0007](0007-authentication.md), which otherwise stays in force:

- signing out was `signOutAction` and is now a route;
- over https, the session cookie carried the library's `__Secure-` and now carries `__Host-`.

From [ADR 0015](0015-sign-in-with-an-oidc-provider.md), which otherwise stays in force: starting the
sign-in with the provider was `startOidcSignInAction` and is now a route (review).

## What was missing

The app sent no security headers. It had no content policy. The page with an invitation's
token sent its address to other sites and could be indexed. Pages with a session could be
cached. Signing out did not clean the browser. Over https, the preference cookies
went without `Secure` and the session one without `__Host-`.

## Decision

### Where they are set

They are set by `apps/web/src/proxy.ts`, Next's request proxy, which runs on **every** request
(`matcher: "/:path*"`): pages, API routes, build files (`/_next/static/…`), pages that do not exist and
the responses the proxy itself rejects. What goes into each response is built by
`apps/web/src/server/security-headers.ts`, which does not depend on the framework and is tested
directly.

They do not go in `next.config` because:

- the nonce changes on each request;
- and whether the app is served over https is known at startup, from `APP_URL`, not at build time. The
  same build serves an installation over http and another over https.

It is the same in both modes: in both, encryption is provided by whatever sits in front (Caddy or the
platform), and the app knows it is served over https from its `APP_URL`. Caddy adds none of these
headers, so it does not contradict the app.

### The headers

| Header                      | Value                                 | When                                             |
| --------------------------- | ------------------------------------- | ------------------------------------------------ |
| `Content-Security-Policy`   | the policy below                      | always                                           |
| `X-Content-Type-Options`    | `nosniff`                             | always                                           |
| `Referrer-Policy`           | `same-origin`                         | always, except on routes with a token            |
| `Referrer-Policy`           | `no-referrer`                         | `/invite/<token>` and `/reset-password/<token>`  |
| `X-Robots-Tag`              | `noindex, nofollow`                   | on those same routes                             |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | only if `APP_URL` is https                       |
| `Cache-Control`             | `no-store`                            | everything, except the files of `/_next/static/` |
| `Clear-Site-Data`           | `"cache", "storage"`                  | the sign-out response                            |
| `Refresh`                   | `0;url=<pantalla del proveedor>`      | the response of starting the provider sign-in    |

- **`same-origin` and not `no-referrer` for the whole app.** With `no-referrer`, a form sent without
  JavaScript goes out with `Origin: null`. The proxy's guard (`isCrossSiteWrite`) and the framework's
  reject it as if it came from another site. With `same-origin`, nothing leaks outside: neither the path
  (which says which space and which dataset is being looked at) nor the origin.
- **Routes with a token** (`isTokenPath`, in `auth/paths.ts`) also carry the tag
  `<meta name="referrer">` and that of `robots` on their page. The reset one already had it. That is why those
  two pages can only be sent with JavaScript: without it, the form goes out with `Origin: null`.
  It already happened in main with the reset one.
- **HSTS** carries no `preload`: getting onto the browsers' list is irreversible, and that is for
  whoever operates the domain to decide. `includeSubDomains` covers only the subdomains of the app's
  name (`*.bi.ejemplo.test`), not those of the domain above.
- **Build files** keep their own cache (`public, max-age=31536000,
  immutable`). They carry the policy without nonce (`script-src 'self'`), `nosniff` and, with https, HSTS.
- On the "not found" page, the framework sets its own `Cache-Control`
  (`private, no-cache, no-store, …`), which also carries `no-store`.

### The content policy

With nonce (everything that is not a static file):

```
default-src 'self';
script-src 'self' 'nonce-<16 random bytes>' 'strict-dynamic' 'report-sample';
style-src 'self' 'nonce-<the same>' 'report-sample';
img-src 'self' data:;
font-src 'self';
connect-src 'self';
object-src 'none';
base-uri 'none';
form-action 'self';
frame-ancestors 'none';
upgrade-insecure-requests        (only with https)
```

- **Without `'unsafe-inline'` or `'unsafe-eval'`.** Only the scripts that carry the response's nonce and
  what those scripts load (`'strict-dynamic'`) run. `'self'` stays for browsers that do not understand
  `'strict-dynamic'`; those that do ignore it. The proxy puts the nonce in the request (`x-nonce` and
  the policy header) and overwrites whatever the client sends. Next reads it from there and puts it on
  its own scripts.
- **Styles.** A `<style>` tag needs the nonce. A `style` attribute written in the HTML never
  passes. What React puts in `style` from the browser goes through the CSS object model and
  is not an attribute, so it passes.
- **`'report-sample'`** lets nothing through. It asks for the report of what was blocked to include its
  first 40 characters. That shows what it was, and the walkthroughs use it to recognize what they inject
  on purpose.
- **`form-action 'self'`, with no external origin.** Forms only go to the app, also in an installation
  with an identity provider. `form-action` also governs the redirects that follow a submission, so
  signing in with the provider does not end in a redirect: see "Signing in with the identity provider",
  below.
- **In development** (`next dev`, `NODE_ENV=development`) `'unsafe-eval'` is added to scripts and
  `'unsafe-inline'` to styles, without nonce in styles (with a nonce in the list, the browser
  ignores `'unsafe-inline'`). The framework needs them to show its errors. `next build` and
  `next start` always run in production: a test checks it.

#### The only extra opening: `img-src data:`

The connectors' icons go in as `<img src="data:image/svg+xml,…">` (`ConnectorIcon`). As an image, an SVG
runs nothing and requests nothing from the network. Only images allow `data:`, and a test checks that no
other directive has it. Rejected:

- **Serving the SVG from an app route.** Whoever opened that address would have an SVG document
  in the app's origin, with whatever the SVG brings. It is more dangerous than a `data:` image, which the
  browser never opens as a document.
- **Putting it inline in the page.** It would run inside the page: the policy would block its
  scripts, but also its `style` attributes.
- **A `blob:`.** It is one more opening and only exists in the browser.

### What the app adds to the page carries the document's nonce

When navigating within the app, the document is not reloaded and its policy is still that of the first
response. The nonces of later requests are no use to it. That is why what is added after loading uses
the document's nonce (`documentNonce()` in `lib/csp-nonce.ts`). It reads it from the `nonce` property of
a script: the browser hides the attribute, but the property keeps it.

- **The theme** (`ThemeStyle`): a `<style>` tag painted on the server with the request's
  nonce and, in the browser, with the document's. On hydrating they are the same.
- **The SQL editor**: `EditorView.cspNonce`.
- **Radix menus and dialogs** lock scrolling with a `<style>` tag. The library that writes it takes the
  nonce from `__webpack_nonce__`, the variable other styles libraries also read.
  `components/browser-setup.tsx` defines it as a property that returns `documentNonce()` at that moment
  (and ignores what is written to it). Adding `get-nonce` as a direct dependency to call `setNonce` was
  rejected: it changes `pnpm-lock.yaml` and still depends on there being a single copy of the module.
  **What it assumes:** that the bundler leaves `__webpack_nonce__` as a global variable (Turbopack does;
  it was checked in the build). If one day it does not, Radix's tag comes out without nonce, the browser
  blocks it and the walkthroughs' watcher fails. Nothing is lost or corrupted.
- **Zod**, the first time it validates an object, checks whether it can build a validator with
  `Function`. The policy does not let it, and the browser warns even if Zod catches the error. With
  `z.config({ jitless: true })` in the browser it does not try.
- **The color swatch** of Settings › Appearance was a `style={{ background }}` painted on the
  server, which the policy blocks. Now it is an SVG with `fill`, a presentation attribute that is not
  a style.
  _Note of 25-Nov-2026: besides, that SVG has to be drawn by a client component. See
  [ADR 0147](0147-svgs-are-drawn-by-a-client-component.md)._
- **Typing over an editor selection.** When Chrome replaces a selection that begins in a colored word,
  it puts what is typed in an element with `style="color: …; font-weight: …"` so it looks like what was
  deleted. It was tried with `contenteditable="plaintext-only"` and with `-webkit-user-modify`, and it
  does the same. `type-over-selection.ts` cancels that `beforeinput` and makes the change through the
  editor, going through its handlers (closing parentheses, autocomplete). What comes in through an input
  method with composition cannot be canceled and still goes through the browser.

### Signing out

Signing out is a route (`POST /api/auth/sign-out`, `SIGN_OUT_PATH`), not a server action. An action does
not allow setting custom headers on its response, and signing out needs `Clear-Site-Data`. The route
closes the session, deletes its cookies and responds 303 to `/login` with:

- `Clear-Site-Data: "cache", "storage"`;
- `Cache-Control: no-store`.

The forms send the request directly, so they also work without JavaScript. The account menu submits a
hidden form (`SIGN_OUT_FORM_ID`). `signOutAction` no longer exists. The proxy's guard rejects a sign-out
request coming from another site.

- **Without `"cookies"`.** That value deletes the cookies of the whole registrable domain (`ejemplo.test`
  and all its subdomains): it would close the session of other applications of the same domain. The session
  cookie is already deleted by the response with its `Set-Cookie`.
- `"storage"` deletes what the app saves in the browser (today it saves nothing) and `"cache"`, its
  copies. The browser only honors this header in a secure context (https or `localhost`).

### Signing in with the identity provider

Starting the sign-in is a route (`POST /api/auth/oidc/start`, `OIDC_START_PATH`), not a server action,
and the sign-in screen calls it with a normal form. The route sets the flow cookie and responds **200,
with an app page and the `Refresh` header** that takes the person to the provider's screen
(`providerHandoff`, in `auth/oidc-http.ts`). It does not respond with a redirect.

- **Why not a redirect.** The browser applies `form-action` to each hop of a navigation that starts from
  a form. A redirect to the provider only passes if the policy names the origin of each hop, and the app
  cannot know them: the standard lets the sign-in screen be on a different origin from the issuer, and
  the provider may go through others before showing it. An app page that then navigates is a new
  navigation, and `form-action` does not look at it.
- **A single path.** The browser does the submission in all three cases: with the page ready, with a
  click before its scripts load and without JavaScript. It does not depend on how long the page takes to
  be ready.
- **The handoff page** carries a link to the provider, with its text in the app's languages, in case the
  browser does not follow the header. It has no scripts or styles. With a zero delay, the browser
  replaces it in the history: going back from the provider leads to the sign-in screen, without sending
  the form again.
- **Only to http or https addresses.** If the provider's description contains anything else, the person
  goes back to the sign-in screen with the usual notice and no flow cookie is left.
- The proxy's guard rejects a start coming from another site, as before.

### Cookies (CN-02)

Over https, the four cookies (`mixto.session_token`, `mixto-mode`, `mixto-locale`,
`mixto-sidebar`) carry `Secure` and the `__Host-` prefix:

- the browser only saves a `__Host-` cookie if it has `Secure`, with `Path=/` and without `Domain`;
- so nobody can write it in place of the app, neither from an unencrypted connection nor from another
  subdomain.

Over http (a test installation on one's own machine) they have no prefix: the browser would not accept
the cookie.

- The names come from `lib/cookie-names.ts` (`cookieName`). Whether the app is served over https is
  decided by `servedOverHttps()` in `server/config.ts`, from `APP_URL`; `usesSecureCookies()` uses it.
- **The preference cookies**: `__Host-` and `Secure` too, proposal. CN-02 asked for `Secure`; with the
  same prefix, a cookie planted from another subdomain does not change anyone's language or mode either.
- **The session cookie.** The library, with secure cookies, prepends `__Secure-` and does not let
  another prefix be chosen. That is why it is turned off (`useSecureCookies: false`) and the name with
  `__Host-` and `Secure` are set here. The same goes for the other cookies the library writes or deletes
  (`session_data`, `dont_remember`, `account_data`). The handoff cookies of the provider sign-in already
  carried `__Host-`.
- **The rename signs out open sessions, once,** on an installation served over https. The cookie
  `__Secure-mixto.session_token` stops being read and each person signs in again. The preferences (mode,
  language, sidebar) are reset to the defaults that one time. The previous name is not read as a
  fallback, because that undoes what the prefix protects. The old cookies stay in the browser until they
  expire, without anyone reading them. The database's session rows expire by themselves.

### How it is checked

- `e2e/cabeceras.spec.ts` checks each header with its value on four installations: server mode
  and serverless mode, each without https and with https (`FLOWS_HTTPS` and `FLOWS_SERVERLESS_HTTPS`,
  ports 3104 and 3105, configured with an https address and served over http). It asks each
  one for:
  - a page (its scripts carry the same nonce as the policy);
  - an API route;
  - a static file taken from the page itself;
  - a page that does not exist;
  - a submission from another site;
  - the two routes with a token.

  It also tests:
  - signing out with https (`__Host-`, `Secure`, `Clear-Site-Data`);
  - `form-action` exactly `'self'`;
  - that with https preferences are only read with `__Host-`;
  - pages with a session are not cached, also as the app requests them when navigating;
  - that after signing out, going back does not show the space;
  - `tick` not cached, with and without the secret.
- **The watcher** (`e2e/fixtures.ts`) listens to `securitypolicyviolation` and the console on each page
  of each context, including those a walkthrough opens separately. It fails the walkthrough if it sees a
  violation. `src/e2e-rules.test.ts` requires every walkthrough to use that `test` and none to open its
  own browser.
- **The canary** (`e2e/politica-de-contenido.spec.ts`) injects into a real response a script, a style
  tag and a `style` attribute. It checks they do not run and that the watcher saw them through both of
  its paths, also in a separate context.
- `e2e/entrar-con-proveedor.spec.ts` (review) signs in with a fake provider whose screen
  is on another origin than its issuer, on an installation of its own (port 3106; the provider, on
  3126). It reaches the provider and returns in all three cases: with the page ready, with a click before
  its scripts load and without JavaScript. The first goes on until linking the account and signing in.
- Unit tests:
  - the route that starts the provider sign-in and its response (`oidc/start/route.test.ts`,
    `oidc-http.test.ts`);
  - the policy and the headers (`security-headers.test.ts`);
  - the proxy (`proxy.test.ts`);
  - the cookies' names and attributes (`cookie-names.test.ts`, `preferences.test.ts`, and
    `auth.test.ts` on signing in, renewing and signing out over https);
  - `tick` not cached on its three exit paths;
  - `isTokenPath`.
- `e2e/datasets.spec.ts` types over an editor selection: it replaces, a parenthesis
  wraps it and undo goes back.

## Proposals (not requested)

- **`no-store` on everything that is not a build file**, not only on `/w/**` and `tick`.
  Every response of the app comes from the database or depends on who asks (session, language), and in main
  no route asked to be cached: those that set `Cache-Control` already said `no-store`.
- `__Host-` also on the preference cookies.
- `'report-sample'`.
- `Referrer-Policy: same-origin` across the app.

## What it costs

Measured on this machine, against main's build and the branch's, with 3000 consecutive requests to
a static file and 750 to `/login`, in two rounds each:

| What                         | main            | with the fix    |
| ---------------------------- | --------------- | --------------- |
| static file, median          | 0.52 to 0.55 ms | 0.62 to 0.63 ms |
| static file, 95th percentile | 0.80 to 0.91 ms | 1.07 to 1.08 ms |
| `/login`, median             | 8.5 to 9.4 ms   | 9.4 ms          |
| `/login` HTML                | 68,422 bytes    | 69,767 bytes    |
| headers of a response        | 477 bytes       | 863 bytes       |

- **Static files now go through the proxy.** In main its `matcher` excluded them. It costs some 0.1 ms
  per file, without touching the database or the session: it returns early.
- **The nonce does not change how a page is rendered.** In main the 58 routes were already dynamic (`ƒ`
  in the output of `next build`: the root reads the language cookie). With the fix there are 59, because
  of the sign-out route. The difference on `/login` falls within the noise.
- **The HTML grows 1.3 KB** (the nonce on each script and style) and **each response carries some 390
  more bytes** of headers.
- **No cached copy.** Chrome does not keep in its back/forward cache a page with `no-store`:
  going back to the app with the back button, from another site, asks for it again. Inside the app one
  navigates without reloading, so nothing changes.
- **Once, when deploying to an installation served over https**: sessions are closed and preferences go
  back to the usual.
- **Zod without JIT** in the browser validates a bit slower: data the size of a form.

## What remains without these headers

- **What Caddy answers on its own**: the 404 of `/api/internal/*` from outside and the 502 or
  504 when no instance answers. They carry no data.
- **In serverless, if the platform serves `/_next/static/` without going through the app**, those files
  carry the platform's headers. They are the build's scripts and styles, with their correct
  type. The serverless guide asks not to put another policy on the platform: two policies
  add up, and one without the nonce would block the app.

## For the tasks that follow

- **No `style` in anything rendered on the server**: the policy blocks it. For appearance, use classes,
  the theme variables or SVG attributes. A `style` React puts in the browser passes. _Note of
  25-Nov-2026: an `<svg>` or a `<math>` goes in a client component ([ADR
0147](0147-svgs-are-drawn-by-a-client-component.md))._
- **A `<style>` or `<script>` tag added in the browser** carries `documentNonce()`.
- **A new external origin** (fonts, images, a service) goes in `contentSecurityPolicy`, with its reason
  in this ADR and its test.
- **Each new walkthrough** imports `test` from `./fixtures`. `pnpm test` fails if it does not.
- **A form that ends outside the app** is not built with a redirect or by adding origins to
  `form-action`: the route responds with an app page that sends the person, like `providerHandoff`.
- **Account screen:** signing out is a `POST` form to `SIGN_OUT_PATH`, not an action. The shell's hidden
  form will do (`SIGN_OUT_FORM_ID`).
- **A new cookie** is named with `cookieName(base, servedOverHttps())` and carries `Secure` over
  https.
- **A new route with a single-use token** is added to `TOKEN_PATHS` (`auth/paths.ts`), and its
  page carries `referrer` and `robots` in its `metadata`.
- **A response that must be cached** (a public image, for example) is deliberately exempted from
  `no-store` in `securityHeaders`, with a test.
- **Showing the app inside another site** requires changing `frame-ancestors 'none'` for that route.

## Changes from the review

A review of its own before going into main (Fable 5.2, high effort). One serious finding, fixed
here, and four minor ones that stay for an issue. Everything browser-related was tested in Chromium, the
only one installed on the review's machine.

### Serious: signing in with the provider depended on the page being ready already

- **What was happening.** The start was a server action that ended in a redirect to the provider, and
  `form-action` added only the issuer's origin (`OIDC_ISSUER`). With the page already ready, the app
  went to the provider from code and it worked. But with a click before the page's scripts loaded, or
  without JavaScript, the submission was the browser's: if the provider's screen was on another origin
  than its issuer, Chromium blocked the redirect and the click did nothing. The sign-in screen is the
  first one opened, with an empty cache: it is where an early click is most likely.
- **Why it is serious.** It only worked if the page was ready before the click. The PR claimed that with
  JavaScript it worked the same, and it does not reproduce. And it did not meet "any provider that meets
  the standard serves" (ADR 0015). Before the policy there was no blocking.
- **How it is reproduced.** `e2e/entrar-con-proveedor.spec.ts` against the previous code: all three
  cases fail, the last two with Chromium's notice ("Sending form data to … violates …
  form-action").
- **The fix.** The section "Signing in with the identity provider". `form-action` stays at
  `'self'` and what the policy assumed about the provider disappears (`formOriginsFor`).
  `startOidcSignInAction` no longer exists.
- **Rejected:**
  - adding to `form-action` the origin of the `authorization_endpoint` read from discovery: the
    first request does not have it yet, and it does not cover the hops the provider makes afterwards;
  - starting with a link (`GET`): the cross-site guard only looks at submissions that change something,
    so another site could start someone's sign-in;
  - a redirect to a route of its own that redirects to the provider: Chromium checks each hop.
- **What it assumes.** That the browser follows the `Refresh` header, which is part of the HTML
  standard. It was tested in Chromium; in other browsers it was not. If one does not follow it, the person
  sees the handoff page with the link to the provider. Nothing is lost.

### Checked in the review, without findings

- **Over real https** (a TLS terminator in front of the app, in Chromium): the four cookies are left
  with `__Host-` and `Secure`; the first start, signing in, changing mode and language, collapsing the
  sidebar, signing out and going back work. A session cookie with the previous name or a preference
  without prefix open or change nothing, and leave nobody unable to sign in. The walkthroughs only made
  direct requests to the https installation.
- **Signing out:** 403 from another origin, with `Origin: null` and with a foreign `Sec-Fetch-Site`; it closes the
  session in the database (the same cookie gives 307 and 401 afterwards); 303 also without a session. The route
  accepts a normal submission, without JavaScript; inside the space, the only one that fires it is the account
  menu, which does need it.
- **No page brings scripts, styles or `style` attributes without nonce**, and the nonce does not repeat:
  all screens, with a session and without it, requested and opened in Chromium. The 60 routes of the
  build are dynamic, so none saves its HTML with a fixed nonce.
- **Responses that are not pages** (a malformed address, a 405, a 500, `/_next/image`
  and a static file that does not exist) carry their headers.
- **`type-over-selection.ts` is needed:** without the extension, two existing walkthroughs
  (`datasets.spec.ts` and `consultas-largas-editor.spec.ts`) fail because of the watcher. No way was
  found to lose or duplicate text: double click or drag and typing immediately, several characters at
  once, paste, undo and redo, composition, reversed and multi-line selection, and an edit the browser
  does not let cancel.
- **The session library's cookies:** it writes none besides the four that carry the
  prefix.
- **The 22 walkthroughs** changed only their `import`.

### Minor ones (they stay for an issue)

1. **The deployment guide does not warn about HSTS.** An installation that goes from https to http stops
   opening for a year in browsers that already visited it, and `includeSubDomains` reaches
   the subdomains of the app's name (the whole domain, if the app is at its root).
   `docs/deployment/server.md` and `serverless.md` do not say it.
2. **The app has no error screen of its own** (`error.tsx`, `global-error.tsx`). On a 500 error the
   framework's one appears, in English, and its style tag goes without nonce: the policy blocks it and
   reports a violation. The text reads the same.
3. **The new test of `datasets.spec.ts` does not fail without `type-over-selection.ts`.** It types over
   a single word, and there Chromium did not attempt the style. It does attempt it in the two
   walkthroughs above, which replace all the text at once: they are the ones that truly cover the
   extension.
4. **`SAFE_FONT` (`lib/theme-css.ts`) lets an unpaired quote through.** A theme font with a stray quote
   swallows the rest of the sheet and the space is left without colors. Tried in Chromium with single
   and double quotes in each font and in both: a rule the app did not write never appears and nothing is
   hidden, only variables are lost. Today nobody can edit the theme. It predates this PR; it should be
   fixed before the task that lets it be edited.

## Note of 26-Nov-2026

The `@mixto/ui` dialog uses Radix; a walkthrough checks that its `<style>` tag carries the nonce. The
tabs are its own because Radix's write `style` in the server's HTML. See [ADR
0161](0161-base-components-and-live-catalog.md).

## Note of 2026-11-26 (task 9 of F2)

`browser-setup.tsx` no longer imports Zod: it sets `jitless` in Zod's global configuration
(`lib/zod-jitless.ts`), with the same effect, so that screens that do not validate do not
download it (ADR 0166).

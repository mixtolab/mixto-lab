# 0212. Images from another origin go through the app

Phase and task: Fix

Date: 2026-11-29. Status: accepted, reviewed (fixed in another change, see "Changes from the second
review"). Sensitive path: it carries its own review.

What was asked: an image whose address comes in the data (a table cell, a card of the
gallery) or is written by the author in the options of a widget (the image widget of task 18)
is seen without the browser calling that origin. The content security policy does not change:
`img-src 'self' data:`.

## Why this way

If the browser loads the address, each visit hands the owner of that address the IP, the time
and the page of whoever looks: it is a tracking pixel, and the data of a source is not to be trusted. Opening
`img-src` (to `https:` or to a list per workspace) lets exactly that through. The app brings the image through its
server and serves it from its own origin: the third party sees a single request of the app, without
cookies, without the origin page and without the IP of whoever looks.

Bringing something through the server opens the opposite risk: that the app call, at the request of whoever looks, a
place of its own network. That is why the route **never receives an address**: it receives which image of which
widget, and the address is read by the server from the published document or from the data result, with
the permissions of whoever looks. Whoever looks cannot ask for an address that is not already in what they can
see.

## The route

`GET /api/w/[slug]/pages/[pageId]/images`, with these parameters:

| Parameter   | What it is                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------- |
| `version`   | The published version the viewer draws. Another: `409` `stale_page_version`, as in data.     |
| `widget`    | The id of the widget in that version.                                                        |
| `image`     | The path of the option with the image, with numbers in lists (`image`, `columns.2.image`).   |
| `row`       | The row number in the main shape of the widget. Only if the option names a field.            |
| `variables` | The values the viewer draws with, in JSON. They are checked as in the data route (ADR 0185). |

It is `GET` because an `<img>` tag asks for it, which sends the session cookie of its own origin and
nothing else.

**Where the address comes from.**

- The widget type **declares** which options are images: `images` in its version, a list of
  paths like those of `optionLabels` (`image`, `columns.*.image`). The type check verifies
  that each path exists. `image` has to fit a declared one; if not, `400`
  `unknown_image`. An arbitrary text of the widget (a title) cannot be asked for as an image.
- If the value at that path is a reference to a field (`{ kind: "field", field }`), the address
  is the `row` cell of that column in the main shape of the widget, computed as the data
  route computes it: with the permissions of whoever looks, row and column access, and the result
  cache (an image of an already drawn table does not go back to the source). A masked column,
  a row that does not exist or a cell that is not text: `400` `bad_row`.
- If the value is a text, it is the address the author wrote.

**Who can.** The same door as the data route (`openPageData`): the published page, which the
person sees, and the widget they see with those values. Whoever does not see the page receives `404`, the same as if it did not
exist. The data route only accepts widgets with data; the images one asks also for those that do not
have it (`withoutData`), because the address written by the author is in the options (the image
widget carries no data). A widget hidden by a variable still cannot be asked for.

## What is brought

- **Only `https`.** Not `http`: the image would travel unencrypted and anyone on the way could
  change it, and almost every public site already serves `https`. An address with a user or password, or
  of more than 2048 characters, is not brought.
- **Only port 443, without exceptions** (`bad_port`), also on each redirect. The reason for the
  rejection goes back to whoever looks (`unreachable`, `timeout`, `bad_status`), and the address is written by
  an author or any row of a source: with other ports, the app would serve to probe which
  services a public server has open, from the installation's IP. It would reach nothing
  internal (the door checks the destination all the same), but it would be a borrowed scanner. Public images
  are served on 443; one that is not, is not seen.
- **A door to the own network, more closed than that of the connectors** (ADR 0025): the same
  check of the resolved address, but private networks, this machine and what is shared
  (`10/8`, `172.16/12`, `192.168/16`, `127/8`, `fc00::/7`, `100.64/10`) are blocked **always**,
  regardless of `CONNECTOR_PRIVATE_NETWORKS`. This machine is also each address of its
  interfaces, even if public (`denyThisMachine`). Link-local and metadata are already always blocked. The
  reason: a connection is configured by whoever administers, but an image address is written by
  any row of any source. `CONNECTOR_BLOCKED_NETWORKS` and the services of the
  installation are added (ADR 0121). This does not change what ADR 0025 promises: it is another call to the same
  door, with a stricter rule.
- **Redirects**: at most 3, followed by the route. Each hop has to be `https` and goes through
  the door again.
- **Nothing of whoever looks**: the request carries only `accept` and a fixed `user-agent`. No cookie, no
  `authorization`, no `referer`, no IP of whoever looks.
- **Only bitmap images, looking at the content**: PNG, JPEG, GIF and WebP, recognized by
  their first bytes. The header has to say `image/…` and not SVG, but what rules is the
  content: it is served with the recognized type, never with the one the other server said.
- **SVG is not accepted**, neither sanitized nor turned into a bitmap. An SVG can carry code, and served
  from the own origin it would run as the app. Sanitizing it is a known source of bypasses, and turning it
  into a bitmap asks for a native drawing engine with its own risk. If it is needed, it is left
  pending: turning it into PNG in a separate thread.
- **Caps**: 5 MiB per image (it is cut on going over, even if the header does not say the length) and 10
  seconds for everything, redirects included.
- **Cap of pixels**: 40 million (width by height), read from the image header (the IHDR of
  PNG, the SOF of JPEG, the GIF canvas enlarged by its first frame, VP8, VP8L or VP8X of WebP)
  before saving or serving it
  (`too_many_pixels`). What weighs in the browser of whoever looks is the opened image, about 4 bytes
  per pixel: a PNG of a few KiB can open into hundreds of MiB and hang the tab. An image
  whose size cannot be read, or that measures zero, is not served (`not_an_image`). In a GIF or an animated
  PNG the canvas is measured, not the sum of the frames.

## What is saved and for how long

- **The copy**, in the file store: `image-copies/<workspace>/<sha256 of the address>.img` (the store asks for an extension; the true type goes in the entry). **What
  is said of it** (type, size), in the shared cache, with an expiry of **1 hour**: past
  the hour, the next view brings it again. The key carries the workspace: two workspaces with the same
  address do not share a copy.
- **A rejection** (forbidden destination, not an image, too large, does not answer) is remembered for **5
  minutes**, so that a table of a hundred broken rows does not go out a hundred times to the network on each view.
- **The cleanup**: a task every hour (`image_copy.sweep`, in `appJobsOf`) deletes the copies whose
  entry in the installation cache has already expired, and the loose files without an entry.
- **In the browser: `cache-control: no-store`**, that of every answer that is not a file of the
  build. `proxy.ts` puts it (`security-headers.ts`), and Next only adds a header of the
  route if `proxy.ts` did not put it before. The route does not write `cache-control`: the draft put
  `private, max-age=300` and it never arrived. Measured with the server running: the walk, over
  a build that still had that line, received `no-store` (and checks it since then).
  `no-store` is besides what this route needs: the address names the row by its number
  (`row=0`), so with a copy in the browser, two people in the same browser with different row
  access, or data that changed order, would see the image of another row. The app's copy
  (on the server) already saves the network; the browser asks the app again.
- The answer carries the recognized type (never the one the other server said),
  `x-content-type-options: nosniff` and the policy of the whole app, which `proxy.ts` puts on each
  answer (ADR 0058) and does not let code run that is not the app's. What is served is already a
  bitmap image checked by its content: it carries no code.
- **Pending: own headers of this route.** Any header that `proxy.ts` also puts is
  lost if the route writes it: the policy (`content-security-policy`) and `cache-control`, today.
  - The draft put a more closed policy only for this route (`default-src 'none'; sandbox`);
    the walk showed that it does not arrive, because `proxy.ts` puts that of the app.
  - Putting it requires that `proxy.ts` know of headers per route, which is a change of that door with its
    own review; it was not done here. Without it, the image still cannot run anything.
  - When it is done, this route has to stay on `no-store` (or something equivalent), because of the
    row point above.
- **Pending: re-encoding the image on the server.** Today a polyglot file passes: a PNG
  with HTML behind is served as `image/png`, and `GIF89a=1;alert(1)//` as `image/gif`. With
  `nosniff`, the recognized type, `cross-origin-resource-policy: same-origin`, `content-disposition:
  inline` and the app's policy, that does not run as a page or as a script: opened directly, it is seen
  as an image. Re-encoding it (opening it and saving it again) would remove what goes behind and
  would measure the true size, but it asks for a native image engine, with its own risk and its
  own review; it was not done here. The cap of pixels above covers what weighs most meanwhile.

## Errors

| Answer                              | When                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `404` `not_found`                   | The page does not exist, is not published or the requester does not see it                                                                                         |
| `409` `stale_page_version`          | The version is not the one published now                                                                                                                           |
| `400` `validation_failed`           | A parameter is missing or does not fit (`unknown_widget`, `unknown_image`, `bad_row`, `invalid_variables`…)                                                        |
| `424` `source_error`, with `reason` | It was tried and could not: `not_https`, `bad_port`, `blocked_destination`, `not_an_image`, `too_large`, `too_many_pixels`, `timeout`, `unreachable`, `bad_status` |
| `429` `rate_limited`                | Too many downloads waiting for a turn, or it waited more than 15 s (`image_fetches_full`)                                                                          |

No error or log writes the address: at most the server (ADR 0025).

## What it costs

- An image of the internal network is not seen, even if the installation has its bases there. If the
  case appears, it is a new installation setting, not a hole in this rule.
- The app spends network and storage for each distinct image. The size cap and the copy bound it.
- **How many at once** (`image-fetch-slots.ts`). Each download goes out to the network for up to 10 s and keeps
  up to 5 MiB in memory (twice while it is assembled). Without a cap, a source with many distinct
  addresses, or many rows asked for in parallel, would launch them all at once. Per process:
  - Two requests for the same image (same workspace and address) that arrive at once wait for **a single
    download**. The one that joins takes no slot.
  - At most **4 downloads per person and 12 per process**. The one that does not fit waits in a queue, up to 15
    s; the free slot goes to the first in the queue whose person has a slot, so a person with the
    queue full does not stop another. With 100 of one person or 400 in total waiting, or past the 15 s,
    the next receives `429` `rate_limited`, without going out to the network or being remembered as a rejection: the
    browser can ask for it again.
  - The download nobody waits for anymore (each request that leaves discounts) is cut, whether it is in the queue or on
    the network, and that cut is not remembered as a rejection of the address.
  - The caps belong to each process, in memory: with several processes, each one has its own, and two
    processes may bring the same image at once. A cap for the whole installation would ask the database
    or Redis for each image; it is not needed while the memory being taken care of is that of each process.
  - The first view of a large table without copies is slower: its images come out 4 at a time. The
    second, already copied, does not go through the caps.
- The image of a cell asks for computing the shape of the widget; almost always the result
  cache gives it, which the table has just filled.

## The walk: a foreign origin on this machine, without opening the door

The walk has to test that the image is seen and that the browser does not call its origin. For that
an image server "of another origin" that lives on this machine is needed, and the production
door never reaches this machine: it is right that it does not, and it has no setting for doing it.

- **The easy way, ruled out**: a setting or a variable that opens `127.0.0.1` to the images
  door "only for tests". It would stay in the product: a badly configured installation, or a
  variable that slips in, would open the own network to any row of any source.
- **What was done**: a harness of the walks, `apps/web/e2e/origen-de-imagenes.ts`, the same as that
  of the fake connectors (`conectores-de-prueba.ts`). `serve.ts` builds it with esbuild and
  loads it with `--import` before the app, only in the installation of the walks that asks for it
  (`testImageOrigin`). It leaves in the process the images network (`__mixtoImageNetwork`) with a single
  destination: `https://imagenes.otro-origen.test` (`.test` does not exist outside a test), which leads to the
  server the walk brings up on `FLOWS_IMAGE_ORIGIN_PORT`. Any other destination is rejected
  as forbidden. `getImageNetwork` uses the network it finds in the process, like
  `getConnectorRegistry`; without the harness it builds the production one.
- **More than a piece of the test build**: the harness is not in `src/` and no build carries it,
  not even the test one. The app does not bring a second way out that is turned on with a variable: the only thing
  there is in production is the closed door, and whoever could leave another network in the process already runs
  code inside it.
- **The check**: the harness carries the mark `mx-marca-prueba-origen-imagenes`, which starts like
  that of the test widgets. `scripts/test-widgets-in-build.mjs`, which runs on the
  normal build (CI and the image, ADR 0166), fails if it finds it: if someone imports the harness
  from the app, the build does not pass. `test-widgets-in-build.test.mjs` reads the harness mark and
  checks that the review finds it.
- **What the walk does not test**: the real door. `image-fetch.test.ts` tests that one, with
  the production rule and a fake resolver, and nothing more: the walk cannot go out to the
  internet.

## The rule of widget addresses

The rule of ADR 0208 rejects an address built in a widget (`<img src={x}>`). That of an
image comes out of `images.src(opción, fila)`, which the viewer builds and is always of the own origin, so
the rule lets it pass, **only if `images` arrives through the props**: `props.images.src(…)` or the
destructured prop (`({ images })`, `const { images } = props`, also with another local name). Who
`images` is, the compiler says (the declaration of that name), not the text: a constant or a
parameter called `images`, or one that covers the prop inside the component, are rejected.

What it does not see: what whoever calls a function passes to it. A function of one's own that destructures `images` from
its first parameter is taken for a component. This rule is the second barrier; the real one is the
app's policy, `img-src 'self' data:`, which does not let another origin be loaded even if a widget
skips it.

## Sensitive paths

`apps/web/src/server/image-fetch*.ts` (the door to the network and its caps, `image-fetch-slots.ts`),
`apps/web/src/server/page-images*.ts` (which address whoever looks can ask for),
`scripts/test-widgets-in-build.mjs` (leaves the test network out of a build),
`apps/web/e2e/origen-de-imagenes.ts` (that test network, which does reach this machine) and
`apps/web/e2e/serve.ts` (decides in which installation it is loaded) go into the list (row "Images
from another origin"). The route was already there (`apps/web/src/app/api/w/[slug]/pages/`).

## Changes from the second review (26-Dec-2026)

Cold review of what came in after the first (`9094057c..098d3c5c`). Four failures, each
measured before fixing it and with its test in `image-fetch.test.ts`:

- **The memory of a download had no real cap.** The 5 MiB were counted well, but each
  chunk was kept as it arrived. With an origin that answers one byte at a time, a single image raised
  the process memory by 1.3 GiB (four at once, 2.2 GiB): with the 12 slots, the app falls over.
  Now each chunk is copied as soon as it arrives to a single block that grows (57 MiB in the same measure).
- **A GIF got past the cap of pixels.** With a 1×1 canvas and a first frame of 3000×2000,
  Chromium opens 3000×2000 (and 20000×20000 with 35 bytes). Now the first frame is counted.
- **A JPEG got past the cap of pixels.** An `FF 00` before the frame was read as a chunk with a
  length and jumped to a fake size hidden in a comment; the browser opened 9000×6000.
  Now a code libjpeg does not recognize before the frame leaves the image without a size.
- **The public address of the machine itself passed.** The rule looks at the class of the address, and
  that of a public interface is `public`: a service on 443 of the same machine, closed from
  outside by the firewall, was left within reach of any row. `createGuardedNetwork` accepts
  `denyThisMachine`, which the images door turns on; connections stay the same (ADR 0025).

What it does not cover: another machine of the same network with a public address (it is closed with
`CONNECTOR_BLOCKED_NETWORKS`), nor a public address the cloud translates outside the machine (there
the request comes in from outside and the firewall stops it like anyone).

## How it is tested

- `image-fetch.test.ts`: each internal address (localhost, `127/8`, `10/8`, `172.16/12`,
  `192.168/16`, `169.254/16`, metadata, internal IPv6), a name that resolves to an internal one, a
  redirect to an internal one and to `http`, `http`, a type that is not an image, SVG, content that lies
  in its header, an image too large with and without a declared length, one that never finishes
  arriving, and that no cookie or credential travels. Each port that is not 443 (also in
  a redirect) is rejected without going out to the network. The width and height of each format (PNG, baseline
  and progressive JPEG, GIF, WebP in its three forms), an image of each format that measures too much even if
  it weighs few bytes, one that measures exactly the cap, and one without a readable size or of zero size.
- `image-fetch-slots.test.ts`: two equal requests wait for one download, a rejection reaches all,
  the caps per person and per process (and that the queue gives the slot to another person who fits), the
  full queue and the excess wait give `rate_limited`, and the download is cut when the last one waiting
  for it leaves, on the network or in the queue.
- `page-images.test.ts`, with a database: whoever does not see the page does not ask for it, an old version receives the
  `409`, a widget or an undeclared option are rejected, the written address comes out also of a
  widget without data and carries no row, a widget without data hidden by a variable is not asked for (and with the
  value that shows it, yes), the row comes out of the result with the permissions of whoever looks (a
  masked column or a row that row access does not give them: `bad_row`), the copy is reused,
  belongs to each workspace and expires, five equal requests at once go out to the network only once, a
  download nobody waits for anymore is cut without being remembered as a rejection, a rejection is remembered and expires, and the cleanup (also as an hourly
  task) deletes what expired.
- `rules.test.ts` (`widgets-kit`): `images.src` through the props in each form passes; a local
  `images` constant, one that covers the prop, an `images` parameter that is not that of the props, one the
  file does not declare and `otro.images.src` are rejected.
- `imagenes-de-otro-origen.spec.ts`: the photo of each row and the written mark are seen (`naturalWidth`),
  each `<img>` points to the route of the own origin, the browser asks nothing of the foreign origin (neither by
  its name nor by its port, looking at each request of the page), the foreign origin receives one request
  per image without a cookie, `referer` or `authorization`, and the answer carries the recognized type,
  `nosniff`, `cache-control: no-store` and the app's policy.

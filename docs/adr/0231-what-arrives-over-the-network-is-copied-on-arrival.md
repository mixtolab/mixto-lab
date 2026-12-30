# 0231. What arrives over the network is copied on arrival

Phase and task: Fix

Date: 2026-12-26. Status: proposed. It follows the review of ADR 0212.

## What was happening

Every reader bounded the bytes it read, but kept each chunk as it arrived (`chunks.push`) or
added the text chunk by chunk. The size of each chunk is chosen by the sender, and each one costs
hundreds of bytes even if it brings a single one. With one-byte chunks, the byte cap does not bound the memory.

Measured in the cloud (Node 24), with a body of 4 MiB one byte at a time, how much the process grew:

| Reader                                    | Before  | Now    |
| ----------------------------------------- | ------- | ------ |
| Only reading and discarding (the minimum) | 173 MB  | 187 MB |
| API connector                             | 1.2 GB  | 216 MB |
| Online spreadsheet connector              | 1.35 GB | 265 MB |
| `source-kit` (reading a response)         | 1.8 GB  | 393 MB |
| BigQuery (64 MiB cap)                     | 840 MB  | 266 MB |
| Excel workbook (100 MiB cap)              | 1.8 GB  | 387 MB |
| Body of a request (`server/api.ts`)       | 1.95 GB | 220 MB |

And the worst was before the product code. **Next copies the body of each request** so that
`proxy.ts` can read it, and keeps each chunk in both copies. It happens on any route, also without
a session and even if the route does not exist. In the built app, 4 MiB one byte at a time to `/api/auth/oidc/start`
raised the process 1.8 GB. The cap of that copy is 10 MB, so a single request could reach
about 4.5 GB (calculated, not measured).

Besides, `FLOAT_TEXT` (`connectors/values.ts`) and `NUMBER_TEXT` (`widgets-kit/numbers.ts`) took
a time that grew with the square of the length: 100,000 digits and one letter stalled 4.6 seconds.

## The memory cap of the threads

The CI thread saw it. If the process starts with `--max-old-space-size` (or `--max-heap-size`), by
hand or in `NODE_OPTIONS`, V8 uses that figure in every new heap and does not look at the `resourceLimits` of a
thread. Measured: with 8192 MB in the process, a thread with a 64 MB cap reached 3 GB. The cap of the
shape threads (ADR 0175) did not hold, and three `apps/web` tests failed in the cloud.

Before creating each thread, the pool sets both arguments to 0 (`worker-heap.ts`): the main
heap is already built and keeps its figure, and the thread gets its own again. Changing a
V8 argument with the process running is not promised by Node, so `worker-heap.test.ts`
checks it in a separate process: if a new version stops doing it, it fails there. Asking that
nobody use the argument was ruled out (it is common in an installation), and so was moving the shapes to separate
processes (a big change for the same thing). A thread without a cap of its own, created afterwards, is left with the
normal maximum of Node and not that of the process; the product has none.

## What was decided

1. **The readers copy each chunk on receiving it** to a block that grows by doubling, without going past the
   cap: `ByteCollector`, in `@mixto/connectors`. The text is decoded only once at the end.
2. **Next goes patched** (`patches/next@16.4.6.patch`, as in ADR 0218): the copy joins the
   chunks in blocks of 64 KiB. With the patch, the same 4 MiB raise 18 MB and 12 MiB raise 41 MB.
   The newest version of Next at the time of writing this (16.6.0-canary.36) does the same as 16.4.6.
3. **The two expressions** ask for the digits after the point in a separate group. They accept the same.

## The provider sign-in form

The review found it. `/api/auth/oidc/start` read its form with `request.formData()`, without
a session and without a cap of its own. With an `application/x-www-form-urlencoded` body of many fields, that
read grows with the square of the length and occupies the main thread: 512 KiB were 0.7 seconds, 1 MiB
2.5 and 2 MiB 11 without serving anyone. Now it is read with a cap of 16 KiB (it brings two short fields) and
with `URLSearchParams`, which does not grow that way. A body that does not fit, or that is not of that type, is treated
as an empty form. Measured in the built app: with 9 MiB, the worst wait of another request was
40 ms.

It was the only route that used `formData()`. Server actions do not have this problem: Next
does not process those of a URL-encoded form, and multipart ones have a cap of 1 MB and
grow in a straight line (48 ms with 1 MiB).

## What was considered

- **Lowering the cap of the copy** (`proxyClientMaxBodySize`). The parts of a file are 4 MiB,
  so it cannot go below that: it would still be almost 2 GB per request.
- **Trusting the intermediary in front** (Caddy). It may join chunks or not, and an installation
  may put another. The app has to hold up on its own.
- **Taking out of `proxy.ts` the routes that receive a body.** The security headers and the
  rejection of what comes from another site are there.

## What to take care of

- **On raising Next** the patch has to be redone. `pnpm install` fails if it does not fit, and
  `next-body-patch.test.ts` fails if the copy keeps the chunks again.
- **A new reader** of something that comes from outside uses `ByteCollector` or processes chunk by chunk without
  keeping them. Nothing forces it by itself: the review looks at it.
- **Do not use `request.formData()`** in a route: it is read with `readBytes` and a small cap.

## What was not changed

- The download of a remote file (`connector-remote-file/content.ts`) joins chunks, but never
  more than one block of 256 KiB. Measured: it does not grow with the file.
- Own storage (`platform/files/s3.ts`) and the browser reads go against
  servers of the same installation.
- The Postgres driver already copies what arrives to a block of its own. It was not measured.
- Many requests at once still add up their memory: here what each one costs is bounded.

# 0378. The model library loads Node modules without an import

Phase and task: F5a

Date: 2027-01-01. Status: accepted.

## What was happening

The built app logged `unhandledRejection: Cannot find module as expression is too dynamic` three
times the first time the analyst code loaded (issue 42). `@earendil-works/pi-ai`
(`dist/env-api-keys.js`) loads `node:fs`, `node:os` and `node:path` with an `import()` whose name is
built at run time, so that a browser bundler leaves it alone. The bundler of the server build cannot
resolve it either, and the library does not catch the rejection. The build itself printed the same
error while collecting the pages.

## Decision

A patch (`patches/@earendil-works__pi-ai@1.10.0.patch`) replaces those three imports with
`process.getBuiltinModule`. It is synchronous, no bundler reads it and it leaves the library doing
what it does when Node runs it unbundled.

Keeping the package out of the bundle (`serverExternalPackages`) was the other way. The app does not
depend on it directly, the deployed output would have to carry it and everything it loads as files,
and the next package that reaches it through the bundle would bring the error back. The patch is
twelve lines in one file.

The patch is tied to the version: upgrading the library stops the install until somebody looks at it
again.

## What is left as it was

The library builds other import names at run time, in `auth/context.js`, `auth/oauth/load.js` and
the Bedrock provider. None runs when the module is loaded: the app gives its own authentication
context, always passes the key of the workspace and does not offer those providers or signing in to
one. A future use of any of them has to be tried on the built app.

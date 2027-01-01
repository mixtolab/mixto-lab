# Try a new library on the built app and read what it logs

Date: 2027-01-01

**What happened.** The log of the built app showed three unhandled rejections when the analyst code
loaded. Every test was green.

**Cause.** A library builds the name of what it imports at run time. Node resolves it, and so does a
test; the bundler of the server build does not, and nothing caught the rejection. The tests of the
analyst run the source, and no walk over the built app asked it anything.

**Since then.** The library is patched ([ADR 0378](../adr/0378-the-model-library-loads-node-modules-without-an-import.md)).
A walk starts the built app, asks the analyst and reads everything the app printed.

**Guarded by.** `apps/web/e2e/analyst-library.spec.ts`, that fails with the old library.

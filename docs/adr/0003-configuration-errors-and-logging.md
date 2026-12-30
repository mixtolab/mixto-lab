# 0003. Configuration, errors, identifiers and logging

Phase and task: F0 · 3

Date: 2026-11-17. Status: accepted.

## Decision

- Configuration lives in environment variables and is validated with Zod at startup (`@mixto/core`
  `loadConfig`). If something fails, the process ends with code 1 and the error names each variable with
  a problem, including those that depend on others (for example `FILES_DIR` when `FILES_DRIVER=disk`).
  An empty variable counts as absent.
- Rules on combinations that the app enforces: serverless mode allows neither an in-memory cache nor
  files on disk, and with more than one instance there is no in-memory cache.
- Errors: `AppError` with a stable code (`forbidden`, `not_found`, ...) and its HTTP status. Only the
  public form leaves the app; an internal error never leaks its cause.
- UUID v7 identifiers, sortable by time, with a counter for the same millisecond.
- JSON logs, one line per event, with an identifier per request, hiding any field whose name suggests a
  secret.
- Messages for whoever operates the installation (logs, startup errors) are in English, which any
  operations tool expects. Text that people see in the interface goes through the language keys.

## Adjustments from the review (2026-11-17)

- `APP_URL` has to be http or https and `REDIS_URL`, if used, redis or rediss.
- `TICK_SECRET` has to be different from `AUTH_SECRET`: the task secret travels with every call from the
  external scheduler and must not be usable to sign sessions.
- Writing to the log never throws. Anything that cannot be written is replaced with a marker: circular
  references, objects nested too deeply and values that fail to convert. Previously, a deeply nested
  object got through unchecked, secrets and all.
- The log also hides the password inside an address (`esquema://usuario:contraseña@servidor`) and
  secrets in its parameters, whether they are in a field, in the message or in an error.
- For an error, the log records its name, message, trace, code, details and cause. Outside the app, only
  the public form is still shown.
- A field cannot overwrite the line's time, level or message.
- The identifier generator has its own clock and counter. `uuidv7()` does not take the time as an
  argument; tests create their own generator with `createUuidv7Generator`, without affecting the app's.

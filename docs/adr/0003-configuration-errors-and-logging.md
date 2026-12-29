# 0003. Configuration, errors, identifiers and logging

Date: 2026-11-17. Status: accepted.

## Decision

- The configuration lives in environment variables and is validated with Zod on starting
  (`@mixto/core` `loadConfig`). If something fails, the process ends with code 1 and the error
  names each variable with a problem, including those that depend on others (for example
  `FILES_DIR` when `FILES_DRIVER=disk`). An empty variable counts as absent.
- Combination rules the app enforces: in serverless mode there is no in-memory cache
  or files on disk; with more than one instance there is no in-memory cache.
- Errors: `AppError` with a stable code (`forbidden`, `not_found`, ...) and its HTTP status.
  Outwards only the public form goes out; an internal error never leaks its cause.
- UUID v7 identifiers, sortable by time, with a counter for the same millisecond.
- Log in JSON, one line per event, with an identifier per request and hiding
  any field whose name suggests a secret.
- Messages for whoever operates the installation (log, startup errors) go in English,
  which is what any operations tool expects. The texts a person sees in the
  interface go through the language keys.

## Adjustments from the review (2026-11-17)

- `APP_URL` has to be http or https and `REDIS_URL`, if used, redis or rediss.
- `TICK_SECRET` has to be different from `AUTH_SECRET`: the task secret travels on each
  call of the external scheduler, and must not serve to sign sessions.
- Writing to the log never throws an error. What cannot be written is replaced with
  a mark: circular references, objects nested too deep and values that fail on
  being converted. Before, a deeply nested object passed unchecked, with its secrets.
- The log also hides the password inside an address
  (`esquema://usuario:contraseña@servidor`) and secrets in its parameters, whether they are in a field,
  in the message or in an error.
- Of an error the name, message, trace, code, details and cause are written. Outwards still
  only the public form goes out.
- A field cannot step on the line's time, level or message.
- The identifier generator has its own clock and counter. `uuidv7()` does not receive the
  time; tests create their generator with `createUuidv7Generator`, without altering the app's.

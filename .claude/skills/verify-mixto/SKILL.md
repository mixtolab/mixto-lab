---

name: verify-mixto
description: Verify Mixto Lab by using it the way a person does. Brings up its own instance from an empty database, drives it in a browser by role and accessible name, leaves evidence and cleans it up. Use it whenever you need to check that something in the app really works (a screen, a form, a flow such as creating a connection or a dataset, or inviting someone), before calling a visible change finished, or when asked to "check that you can...", "try it in the app", "show me that it works" or for screenshots.
---

# Verify Mixto Lab the way a person uses it

Tests and walks say that the code does what someone foresaw. This is something else: using the app
and looking at what happens. The result is evidence that someone else can review.

Before driving anything, open `features/README.md` and the file of the feature you are going to
verify: its entry points, exact commands and pitfalls are there. If the feature has several entry
points, checking one is not checking them all: say which ones you tried.

Everything is asked for with `.claude/skills/verify-mixto/verify` (below, `V`). It runs from any
folder of the copy.

## Start

All you need is Node 24, `MIXTO_PG_PORT` and `FLOWS_ADMIN_DATABASE_URL` pointing to a Postgres on
that port on the same machine, with a user that can create databases and roles, and Playwright's
browser (`pnpm --filter @mixto/web exec playwright install chromium`, or its path in
`FLOWS_CHROMIUM_PATH`). Never read or write a `.env` file. Each terminal command loses the
variables: repeat the `export` and the `source` in the same command as `V`.

```sh
.claude/skills/verify-mixto/verify construir
.claude/skills/verify-mixto/verify arrancar
```

- `construir` runs `pnpm build` and notes which sources it came from.
- `arrancar` creates an empty database, migrates it and brings up the built app on a free port. It
  is usable when it says `lista:` with the address and the evidence folder. It uses neither the
  walks' ports nor their databases, so it does not get in their way.
- If you change the code, `limpiar`, `construir` and `arrancar` again. `arrancar` refuses if the
  built app is not the one of the current sources.

## Diagnosis

```sh
.claude/skills/verify-mixto/verify diagnostico
```

It only reads. Run it before the first batch and every time something looks odd. It says, one by
one, whether the instance is this copy's (its process, its port, its folder, its Postgres and its
database), whether it answers and whether it serves this branch's version (commit, sources and
build). With a single `FALLA` do not drive it: what you see proves nothing about your change.

## Drive

```sh
V manejar [--como <persona>] [--telefono] <paso> [+ <paso>]...
```

One command is a **batch**: the steps are done in order on the same page and the first one that
fails cuts it. When it ends, the session and the address are saved, and the next batch of the same
person carries on from there. **What is typed into a form and not submitted is lost between
batches**: fill in and submit in the same one. Each person's first batch starts with `abrir`.

| Step       | Data                           | What it does                                       |
| ---------- | ------------------------------ | -------------------------------------------------- |
| `abrir`    | `ruta=/…` (or a saved link)    | goes to an address of the instance, and only of it |
| `clic`     | target                         | clicks                                             |
| `llenar`   | target, `valor=`               | types into a field (the SQL editor too)            |
| `elegir`   | target, `opcion=`              | chooses from a list                                |
| `marcar`   | target                         | ticks a checkbox                                   |
| `subir`    | target, `archivo=`             | uploads a file (absolute path, made up)            |
| `tecla`    | `tecla=Enter`, optional target | presses a key                                      |
| `ver`      | target, `plazo=<seconds>`      | waits until it is visible; if not, fails           |
| `no-ver`   | target, `plazo=`               | waits for it not to be visible                     |
| `guardar`  | target, `como=x`               | notes down a value from the screen; later, `{{x}}` |
| `leer`     |                                | the screen as a screen reader reads it             |
| `captura`  | `nombre-de-archivo=`           | screenshot and screen reading, into the evidence   |
| `recargar` |                                | reloads the page                                   |

**The target** is one of these three: `rol=button nombre=…`, `etiqueta=…` (form fields; a password
has no role) or `texto=…`. It matches exactly; with `parcial=si`, a part. To choose between two
equal ones, narrow it: `dentro-rol=form dentro-nombre=…` or
`dentro-rol=listitem dentro-texto=…`. There are no coordinates and no "the second one in the list".

**The app's texts are asked for by their language key**: `@connections.new`, and with parameters
`@home.welcome{workspace=Espacio de prueba}`. The keys are in `apps/web/messages/es.json`: look for
them there (`grep -n "text you see" apps/web/messages/es.json`), do not guess them. The labels of a
connector's fields are declared by the connector and are written out. Quote every `key=value` with
spaces or braces: `"valor=Ana Prueba"`.

If a step fails, the screen is printed (summarized) with the names that do exist: read them and fix
the step. If the screen shows a failure of the app, that is your answer; do not change the recipe to
get around it. An `AVISO` (error on the page, in the console or a 500 response) is explained in your
report.

Other commands:

- `V fuente`: creates a made-up source database (a schema and a read-only account in the copy's
  Postgres) and says which data to connect with.
- `V base "select …"`: a **read-only** query to the instance's database.

## Evidence

Everything stays in `~/.mixto/evidencia/<branch>/<time>-<letters>/`, outside the repo (another
parent folder with `MIXTO_EVIDENCIA_DIR`): `registro.md` with each step and its result, an
`.aria.txt` and a `.png` for each step that did something, and on cleanup, `servidor.log`.

A verification counts when it has all three things:

1. **The action**, done the way a person does it. Calling the API or writing to the database to
   produce the state you want to show does not count.
2. **The resulting state**, checked with a `ver` step: a screenshot taken right after a click may
   still show what was there before.
3. **A second view** that confirms what was saved: `recargar`, another screen (the list, the audit),
   another person's session or `V base`.

Look at the screenshots before claiming anything about how it looks. In the report: which entry point
you used, what you did, what you saw, the evidence folder, and what you could not test and why.
Something that could not be tested through one entry point is not proven by another.

The evidence has made-up data, but it includes single-use links in the saved screens: do not upload
it anywhere.

## Cleanup

```sh
.claude/skills/verify-mixto/verify limpiar
```

Always when you finish, also if something failed, and also if `arrancar` was cut off or killed
halfway. It stops **by its process number** only what this instance started: the server inherits a
unique mark at birth, and it is recognized by it even if its number was never noted down. Then it
deletes its database, the made-up source and its temporary folder, checks that they are gone and says
where the evidence is, which it does not touch. If it cannot, it says so and leaves the state noted
so it can be repeated.

**Never kill a process you did not start**, nor by name (`pkill`, `killall`): other jobs run on the
machine, and several are other copies of Mixto Lab with the same process name. There is nothing else
to close: the browser closes at the end of each batch.

## When something does not work

- `ya hay una instancia anotada` (an instance is already noted down): it is this copy's.
  `diagnostico`; if it is no good, `limpiar`.
- `otra orden de verificación sigue corriendo` (another verification command is still running): wait
  for your other command to finish.
- `la base … ya existe y no hay estado que diga de quién es` (the database already exists and no
  state says whose it is): someone deleted `~/.mixto/verificar/`. Do not delete it without knowing it
  is yours: ask.
- The app does not answer but the process is alive: `limpiar` and `arrancar`; the log stays in the
  evidence.

## Keep the map

If your change adds, removes or changes a person's path, update its file in `features/` in the same
PR, and check the commands you touch by driving them. The check
(`node scripts/check-feature-map.mjs`) only sees screens, sections and keys: nobody sees whether a
recipe still works unless you run it.

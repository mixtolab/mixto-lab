# Instructions for working in this repo

The rules for contributing are in [CONTRIBUTING.md](CONTRIBUTING.md).

Before opening a pull request, or pushing test changes to one, run the short check of the test gate,
so that the description is born with a complete `compuerta` block and nothing left over:

```sh
git show origin/main:scripts/compuerta/lanzador.sh | COMPUERTA_PARALELO=1 sh -s -- . origin/main --short --cuerpo <description file>
```

A test of `main` that fails with your code is first a possible bug. Details:
[CONTRIBUTING.md](CONTRIBUTING.md#run-the-test-gate-before-you-push).

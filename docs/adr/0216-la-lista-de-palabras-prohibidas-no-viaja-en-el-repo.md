# 0216. La lista de palabras prohibidas propias no viaja en el repo

Fecha: 2026-12-26. Estado: en main, sin revisar.

## Contexto

`pnpm check:agnostic` vigila que no entren nombres de clientes ni de productos ajenos. Los guardaba
como SHA-256 en `scripts/agnostic.config.json`. Con el repo abierto eso ya no sirve: la huella de
una palabra corta se adivina probando palabras, así que la lista publica lo que quiere ocultar.

## Decisión

- `blockedHashes` queda vacía en el repo. Ahí solo van palabras que pueden ser públicas.
- La lista propia entra por `MIXTO_BLOCKED_HASHES` (huellas separadas por comas o espacios) o por
  `scripts/agnostic.local.json` (`{ "blockedHashes": ["..."] }`), que git ignora.
- En GitHub Actions es el secreto `MIXTO_BLOCKED_HASHES`.
- Una lista mal escrita da error. El resultado dice cuántas palabras vigiló.
- Se compara palabra por palabra. Un nombre de dos palabras necesita la huella de la que lo
  distingue y la de la forma junta. Una palabra común del código daría falsos avisos: no va.

## Lo que se supone

Que quien tiene una lista propia la deja puesta en cada máquina donde corre el control. Si falta,
el control pasa vigilando cero palabras y lo dice en su salida: no se pierde ningún dato, pero un
nombre podría entrar sin aviso. Un PR desde un fork no recibe el secreto; lo vigila la corrida
sobre main.

> **Nota del 2026-12-27 (ADR 0260).** La «corrida sobre main» no vigilaba nada si el secreto no
> estaba puesto: salía en verde con cero palabras. Ahora, sin lista propia, el control avisa siempre,
> y en un push a main de un repo que no es fork falla y pide `MIXTO_BLOCKED_HASHES`. En un PR solo
> avisa, porque los de un fork no reciben el secreto. La lista del repo no cuenta como lista propia.

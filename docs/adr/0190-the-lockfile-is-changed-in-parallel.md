# 0190. `pnpm-lock.yaml` se cambia en paralelo y entra de a uno

Fecha: 2026-11-27. Estado: aceptada (el equipo, 27-nov-2026). No toca código del producto.

## Contexto

La regla era que solo una tarea a la vez cambiara `pnpm-lock.yaml`, como con las migraciones. Las
tareas de widgets de F2 (13, 14 y 15, y las que siguen) agregan cada una su paquete al repo, y cada
paquete nuevo escribe su importador en el lockfile. Con la regla vieja, esas tareas iban en fila
aunque no compartan ningún otro archivo, y el M1 quedaba sin trabajo.

Una migración y el lockfile no se parecen en lo que importa. Dos migraciones que se cruzan pueden
llevar el mismo número o depender de un orden, y por eso la segunda se vuelve a generar. El lockfile
no se escribe a mano: es lo que `pnpm install` deduce de todos los `package.json`. Si dos ramas lo
cambian, mezclar main y correr `pnpm install` da el mismo archivo que habría dado hacer las dos
tareas en fila.

## Decisión

- Varias tareas pueden cambiar `pnpm-lock.yaml` a la vez. Las migraciones siguen de a una.
- Antes de su control, cada tarea mezcla `origin/main` y corre `pnpm install`. Si la mezcla choca en
  el lockfile, el choque no se arregla a mano: se toma cualquiera de los dos lados y `pnpm install`
  lo vuelve a escribir.
- Entran a main de a una, como todas. Cuando una entra, la siguiente repite la mezcla y
  `pnpm install` antes de su control.

## Qué lo hace seguro

El control instala con `pnpm install --frozen-lockfile` sobre el árbol mezclado con main. Si el
lockfile no corresponde a los `package.json` de ese árbol, porque alguien se saltó `pnpm install`
después de mezclar, el primer paso sale rojo y no entra nada.

## Lo que se supone

Se supone que `pnpm install` sobre un lockfile existente solo resuelve lo que cambió y deja las
otras versiones como estaban. Si no fuera así, alguna dependencia subiría de versión sin que nadie
lo pidiera; el diff del lockfile en el PR lo deja a la vista y las pruebas corren con esas
versiones, así que no se pierde ni se corrompe nada.

# 0005. Versión de esquema en los documentos guardados

Fecha: 2026-11-17. Estado: aceptada. Ajustada en la revisión del 2026-11-17.

## Decisión

Todo documento que la app guarda en JSON (tema; después páginas, conjuntos de datos y modelo)
lleva `schemaVersion` en la raíz. Es una clave reservada: ningún esquema la declara. Los
documentos se definen en `@mixto/core` con `defineDocument` y se anotan en
`packages/core/src/registry.ts`.

Una versión publicada queda congelada: su esquema se guarda como JSON Schema en
`packages/core/schemas/<tipo>.v<N>.json`. Cambiar la forma exige una versión nueva con su
conversión desde la anterior. Una versión cuenta como publicada desde que entra a la rama
principal.

### Al leer

- Un documento de una versión anterior se convierte en memoria, paso a paso, hasta la actual.
  Cada paso se valida contra el esquema de la versión a la que llega.
- Un documento de una versión más nueva que la app se rechaza con el motivo `newer_version`.
  No se adivina ni se recorta. No es un documento dañado: se arregla actualizando la app, y
  quien lo lee no debe guardar encima.
- Un documento sin versión, o con una que no es un entero desde 1, se rechaza
  (`missing_version`). Uno que no calza con la versión que declara, también
  (`schema_mismatch`). Una clave desconocida no se descarta en silencio: se rechaza.
- Si el documento era válido y la conversión falla, el error es de la app (`internal`,
  motivo `upgrade_failed`), no del documento.

El motivo va en `details.reason` del error y se lee con `documentErrorReason`.

### La regla automática

Corre en "Pruebas" (`documents.contract.test.ts`) y exige, para cada documento registrado:

1. Esquemas llanos: sin validaciones hechas con funciones, sin reescribir el valor, sin
   expresiones regulares con banderas, sin valores por defecto y con objetos que rechazan las
   claves desconocidas. Nada de eso queda escrito en la copia congelada, así que podría
   cambiar sin que la regla lo note.
2. El esquema de cada versión es igual a su copia congelada.
3. Cada versión tiene al menos un ejemplo en `packages/core/fixtures/<tipo>/v<N>-<nombre>.json`.
4. Cada ejemplo de una versión anterior tiene su par en la versión siguiente, con el mismo
   nombre, y ese par es exactamente lo que entrega la conversión. El resultado de cada
   conversión queda escrito, se revisa al agregarlo y no puede cambiar después.
5. Todo ejemplo se abre en la versión actual; abrir y guardar un documento actual lo deja igual.
6. No sobran copias congeladas ni ejemplos, y todo `defineDocument` del repo está registrado.

`UPDATE_SCHEMAS=1 pnpm --filter @mixto/core test` escribe las copias y los pares que falten.
Nunca sobrescribe un archivo. La regla tiene su propia prueba con documentos inventados
(`documents.contract-rule.test.ts`).

## Por qué

Quien usa su instalación desde F1 no puede perder lo que guardó cuando cambia un esquema.

## Lo que esto implica

- Volver a una versión anterior de la app: los documentos guardados después de actualizar
  quedan en la versión nueva y la app anterior los rechaza. Volver atrás exige restaurar el
  respaldo (tareas 14 y 19). Con dos instancias, todas deben quedar en la misma versión antes
  de que alguien guarde.
- Reescribir los documentos viejos en la base es trabajo de F6 (tareas 4, 5 y 34).
- La regla compara contra lo que Zod escribe como JSON Schema. Si una versión nueva de Zod lo
  escribe distinto, las copias fallan sin que el esquema haya cambiado: se resuelve en el
  mismo cambio que sube Zod, mostrando que la diferencia es solo de escritura.

## Pendiente (propuestas)

- Que la revisión automática rechace un cambio que modifique o borre archivos ya publicados
  de `schemas` y `fixtures`. Hoy eso se ve en la revisión del cambio, no lo bloquea una regla.
- Que la base exija `schemaVersion` en las columnas que guardan documentos (hoy `theme.tokens`).

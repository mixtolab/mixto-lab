# 0109. La caché de resultados fecha al empezar, en un solo lugar

Fecha: 2026-11-22. Estado: aceptada, revisada (frontera F1-3). N3, con la decisión del equipo del
22-nov-2026: **fechar al empezar** (está escrita en el [ADR 0041](0041-cache-de-resultados.md),
"Decisión del equipo sobre el camino directo"). Viene de la revisión propia. No toca
rutas sensibles: `packages/platform/src/result-cache/` no está en la lista. Lo marcado como
propuesta no estaba pedido.

## Qué pasaba

El camino directo de la caché (`serve`) fechaba lo guardado con la hora en que terminaba de
calcular; `put` (la cola) lo fechaba con la hora en que empezó. Un cálculo detenido más que la
política dejaba lo que leyó al principio fechado como nuevo, y la caché lo entregaba pasada su
política, también encima de lo que otro había guardado después.

## Decisión

1. **Una sola regla de fechado para los dos caminos.** `store` (con `datingOf`) decide la fecha, si
   se guarda y cuánto vive la entrada; `put` y `computeAndStore` solo la llaman. La fecha es la de
   cuando empezó el cálculo (nunca desde el futuro); no se guarda lo que ya pasó su política ni el
   tope de vida de la instalación; la entrada vive en el adaptador lo que le queda desde ahora.
2. **"Empezar" es justo antes de llamar a `compute`.** La lectura de la fuente ocurre adentro de
   `compute`. Es conservador: a lo más deja sin guardar algo recién calculado, nunca entrega algo
   vencido. Así no hizo falta tocar la cola ni `query-run*.ts`, que son rutas sensibles.
3. **Lo `computed` se entrega aunque no se guarde**, con `storedAt` del inicio y un `expiresAt`
   que puede estar en el pasado. Nadie lo usa cuando lo calculó la propia petición.
4. **`keep` se pregunta solo si lo calculado aún vale, y se vuelve a medir después.** La pregunta
   puede tardar hasta `operationMs`; sin la segunda medición, lo que venció durante la pregunta se
   guardaba con un plazo que ya no le correspondía (propuesta mía, no estaba pedida).

## Qué se supone, y qué pasa si falla

- **Se supone que el reloj de la app no retrocede.** Si lo hiciera, la fecha de lo guardado sería
  la de ahora (nunca una fecha futura), y lo guardado vale a lo más lo que la política dice desde
  ahí. No se pierde ni se corrompe nada: a lo más se vuelve a calcular.
- **Se supone que la hora que toma quien calcula es anterior a lo que lee.** Si se tomara después
  de leer, lo guardado parecería más nuevo de lo que es. Está tomada antes de `compute`, y una
  prueba la fija (`storedAt` igual a t0 aunque el reloj avance durante el cálculo).
- ~~**Se acepta una consulta de más:** un cálculo largo que cruza su política ya no deja nada en la
  caché, y la siguiente petición calcula de nuevo en vez de recibir algo viejo.~~ **Corregido el
  23-nov-2026 ([ADR 0130](0130-los-que-esperan-reciben-el-calculo-que-esperaban.md)): no era
  una consulta de más, era una por cada petición que esperaba, en fila.** Lo que sigue valiendo es
  que la siguiente petición, la que llega después de que el cálculo terminó, calcula de nuevo. Los
  que ya esperaban reciben el cálculo que esperaban, por una entrega aparte que no es una entrada de
  la caché.

## Lo que no cambia

Un cálculo que termina dentro de su política se guarda y se sirve, ahora hasta `inicio + política`
(antes, hasta `fin + política`). Es lo que pide el plan: la caché de F1 no sirve nada más viejo que
su política.

## Para las tareas que siguen

- **La tarea 31 (servir lo vencido, ADR 0041 / plan de F1)** parte de que `ServedResult.storedAt`
  de un resultado `computed` es el inicio del cálculo y que ninguna entrada guardada supera su
  política: servir lo vencido tiene que ser una decisión explícita de quien llama, no algo que la
  caché haga sola.
- Quien agregue otro camino que guarde (un precalentado, por ejemplo) debe pasar por `store`, no
  llamar a `write` directo.
- `put` sigue pudiendo reemplazar una entrada más nueva por una más vieja de la misma llave (dos
  consultas largas iguales). Nunca pasa de su política; si alguna vez importa, se resuelve en
  `store` comparando fechas.

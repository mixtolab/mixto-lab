# 0073. El plazo del conductor asíncrono y el aviso de cambio con todo oculto

Fecha: 2026-11-20. Estado: aceptada, revisada.

Otro pendiente (dos hallazgos de Codex: otros cambios). Toca una ruta sensible
(`apps/web/src/server/query-run.ts`): lleva revisión propia.

## Qué estaba mal

1. En un conector con `async_jobs`, `estimate`, `start` y `check` corrían con la señal del trabajo
   pero sin plazo. El camino directo sí lo tiene (`withinTime`, ADR 0031). Un `check` que no
   responde dejaba la llamada esperando sin fin: el latido seguía renovando la toma, el lugar de la
   conexión no se soltaba y el plazo del trabajo no cortaba nada. Además, `stop` (detener el
   trabajo en la fuente) tampoco tenía plazo: un conector que se cuelga en `check` puede colgarse
   también ahí.
2. El aviso de cambio de esquema (ADR 0038) comparaba contra las columnas que guardó la versión
   publicada menos las ocultas por la política (ADR 0032). Si se ocultaban todas, la línea base
   quedaba vacía, y `observeResultSchema` leía esa lista vacía como "la versión no guardó columnas,
   no hay con qué comparar". Una columna nueva en la fuente, que nadie clasificó y por eso llega, no
   dejaba aviso.

## Decisión

**Plazo.** Las llamadas a la fuente del conductor (`asyncDriver`, `query-jobs.ts`) van por
`withinTime` con el tiempo que le queda al trabajo, y el error sigue diciendo el tiempo entero de
la consulta. Se deja de esperar al cumplirse el plazo o al cancelar, conteste o no el conector, y
la señal que recibe la llamada se activa en los dos casos. No se agregó nada a `query-run.ts` para
esto: el comprobante y `stop` viven en el conductor, así que el plazo va ahí.

- `check` vencido: se pide detener el trabajo en la fuente y la consulta falla con `timeout`.
  Cancelar un `check` colgado también corta: se detiene allá y queda cancelada.
- `start` vencido: si el conector entrega su comprobante después, nadie lo guardó y la sesión ya se
  cerró. Quien lo recibe tarde lo detiene con una sesión nueva (`stopSourceJob`).
- `estimate` vencido: no hay trabajo en la fuente que detener.
- `stop` tiene plazo propio, `STOP_GRACE_MS` (10 s; `stopGraceMs` en las dependencias, solo para
  que una prueba lo baje). **La espera por `stop` va antes de soltar el lugar**: en serverless lo
  que corre después de responder se corta, así que detener en segundo plano sería detener a medias.
  El costo es que, si la fuente no responde al detener, el lugar se suelta hasta 10 s después del
  plazo. Si no se logra detener, el trabajo sigue en la fuente hasta el plazo que se le dio al
  lanzarlo (`timeoutMs`), y el lugar se suelta igual: la consulta ya terminó para quien la pidió.

**Aviso.** `observeResultSchema` recibe lo que guardó la versión entera y la lista de columnas
ocultas aparte, y decide por sí mismo: sin columnas guardadas no compara; con columnas guardadas
compara siempre, contra lo guardado menos lo oculto, aunque eso sea una lista vacía. `noteResultSchema`
(`query-run.ts`) ya no filtra por su cuenta, así que ninguna llamada puede dejar la línea base
vacía por ocultar.

No cambia ninguna forma guardada ni su versión: la línea base no se guarda, se arma en cada
ejecución. Un dataset publicado antes de este arreglo con todo oculto no tiene aviso guardado (nunca
se comparó); la primera ejecución lo compara y avisa solo lo que de verdad cambió. Si tenía un aviso
viejo de cuando había columnas visibles, esa primera ejecución lo reemplaza por lo que pasa hoy,
como pasa al ocultar una sola columna.

## Lo que se supone y qué pasa si falla

- Un conector que no mira la señal sigue corriendo su llamada colgada en segundo plano después del
  plazo. No se pierde ni se corrompe nada: la consulta ya terminó, su lugar se soltó, y el resultado
  tardío se descarta.
- Una llamada que se corta (serverless) a mitad de `stop` deja el trabajo en la fuente hasta su
  propio plazo. Es lo mismo que pasaba antes de este arreglo.

## Para las tareas que siguen

- Un conector nuevo con `async_jobs` no necesita poner plazos propios para que la consulta termine,
  pero sí conviene que mire la señal: así deja de gastar apenas se cumple el plazo y no cuando
  termina por su cuenta. La guía del conector (tarea 20) puede decirlo.
- Quien llame a `observeResultSchema` pasa las columnas guardadas completas y las ocultas por
  separado; nunca la lista ya filtrada.
- Sin proceso residente, un `check` colgado retiene la llamada hasta el plazo del trabajo, que
  puede pasar el tiempo máximo de la función. Si la función se corta, la toma vence y la siguiente
  llamada retoma el trabajo (con comprobante no se da por interrumpido), que termina por su plazo.
  No se inventó un plazo por llamada: queda abierto en el PR.

## Cambios de la revisión

Revisión propia (2026-11-20), en otra sesión y desde cero. Sin hallazgos graves: la
revisión no cambió código. Los menores quedaron en el informe de la revisión, para un issue.

**Lo que la revisión midió y se sostiene**

- Las 8 pruebas del plazo fallan con el `query-jobs.ts` de main, y 3 de las 6 del aviso fallan con
  el `dataset-schema.ts` y el `query-run.ts` de main, como dice el PR. Ninguna aserción que ya
  existía cambió; `makeDeps` ahora envuelve el conector de memoria para todas las pruebas del
  archivo, y sin una falla pedida deja pasar cada llamada tal cual. Quitando a propósito una
  pieza del arreglo cada vez (detener el comprobante tardío de `start`, detener al vencer
  `check`, el plazo de `stop`), en los tres casos falla alguna prueba.
- **Dos instancias.** Con un `check` colgado, se venció la toma a mano y una segunda llamada tomó
  el mismo trabajo, antes y después del plazo, con la primera todavía viva. En los dos casos: una
  sola consulta lanzada en la fuente, una sola fila en el historial, ningún lugar tomado, y el
  trabajo cerrado con `timeout`. Quien llega segundo no vuelve a lanzar nada: sigue el mismo
  comprobante.
- **Sin proceso residente.** Con un plazo de 4 s y un `check` colgado, la llamada de tareas quedó
  retenida 4 s. Otro trabajo tomado en la misma llamada terminó en 31 ms, y quien pidió la
  consulta pudo mirar su estado en 2 ms: ninguna petición de una persona espera al conductor. Lo
  que espera es la respuesta de la llamada de tareas y la limpieza de lo vencido, que va después.
- **El aviso.** Con todo oculto y una columna nueva, queda `added` también por la cola. Con
  ocultas y sensibles mezcladas y la fuente igual, no queda nada. Al comparar, una columna oculta
  no está en la línea base ni en lo medido, así que la comparación no la nombra.
- **Quién lee el aviso.** Un aviso guardado no se recalcula al cambiar la política. Se midió:
  llega `salario`, queda `added`, después se la clasifica oculta, y el aviso la sigue nombrando,
  con su tipo, hasta la ejecución siguiente, que lo quita. Ya pasaba en main al ocultar una
  columna cualquiera. El aviso sale solo por `listDatasets` y `getDataset`, que piden
  `query.edit`, y por la auditoría, que pide `audit.view`. El ADR 0032 dice que quien edita
  consultas ve los nombres de todas las columnas, también los de una oculta: nadie sin ese
  permiso lo recibe.

**Precisiones a lo que dice este ADR**

- **"La espera por `stop` va antes de soltar el lugar".** Con un `check` y un `stop` colgados en
  la misma sesión, y el plazo de `stop` de verdad (10 s), se midió: plazo de 1 s, lugar suelto a
  los 11 s. El "antes de 5 s" del issue vale cuando `stop` contesta. En ese caso el trabajo de la
  fuente no se detuvo; lo corta el plazo que se le dio al lanzarlo.
- **"Cancelar un `check` colgado también corta: se detiene allá".** Vale si `stop` contesta por
  la sesión que tiene el `check` colgado. Con la sesión trabada entera se midió: la consulta queda
  cancelada y suelta su lugar, pero el trabajo sigue en la fuente hasta el plazo que se le dio al
  lanzarlo. En main ese caso no terminaba nunca. Un `stop` por una sesión nueva lo cubriría
  (`stopSourceJob` ya existe); queda para un issue, porque sube el peor caso hasta soltar el
  lugar. Estimado, sin medir: de 10 s a unos 22 s (10 para abrir, 10 para detener y 2 para
  cerrar).
- **"`start` vencido: quien lo recibe tarde lo detiene con una sesión nueva".** Eso corre después
  de cerrar la consulta, en segundo plano. Vale mientras el proceso siga vivo. Sin proceso
  residente lo que corre después de responder se corta, y ese trabajo sigue en la fuente hasta el
  plazo que se le dio al lanzarlo.
- **El plazo de `stop`.** Un `stop` sano que tarde más de 10 s ahora se deja de esperar a los 10 s
  (antes se esperaba entero). El conector de bodega se da 30 s por llamada. El pedido ya salió
  hacia la fuente, así que el efecto es chico.

**Lo que queda abierto, y por qué no es grave**

- **Sin proceso residente, un `check` colgado retiene la llamada de tareas** hasta el plazo del
  trabajo o hasta que la plataforma corte la función. Ya pasaba en main. No cuelga a ninguna
  persona, no pierde nada y no corre dos veces (medido arriba). Arreglarlo pide un plazo por
  llamada que hoy no existe en la configuración ni en el contrato del conector: es una decisión
  del equipo. Propuesta: un plazo por llamada a `check` que, al cumplirse sin proceso residente,
  suelte la llamada (`QuerySuspended`) para que la siguiente vuelva a preguntar; el plazo del
  trabajo sigue mandando.
- **`stop` por la misma sesión trabada**, como se dijo arriba.

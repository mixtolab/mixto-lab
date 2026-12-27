# 0012. Caché, archivos y tareas programadas

Fecha: 2026-11-17. Estado: aceptada. Tarea 12 de F0.

## Decisión

- **Todo en `@mixto/platform`.** Cada adaptador tiene su contrato (`Cache`, `FileStore`), sus
  implementaciones y una suite de conformidad en `@mixto/platform/testing`. Sumar un servicio
  nuevo (la caché en Redis de F1, otro almacén) es escribir la implementación y pasar esa
  suite. `createCacheFromConfig` y `createFileStoreFromConfig` son el único lugar que elige
  implementación según la configuración.
- **Caché: `get`, `set` con vencimiento en milisegundos, `delete` y `prune`.** Guarda valores
  JSON y devuelve copias. Dos implementaciones: memoria (una instancia, con tope de 10 000
  entradas) y Postgres (tabla `cache_entry`). En Postgres el valor va como texto JSON, tal cual
  se guardó, para que las dos devuelvan exactamente lo mismo. El vencimiento se compara con la
  hora de la base, no la de cada instancia.
- **`cache_entry` es de la instalación, sin `workspace_id`** (como `app_setting`). Quien guarda
  algo de un espacio pone el espacio en la clave. Es la tabla número 16 de F0 (propuesta).
- **Redis queda declarado y apagado.** `CACHE_DRIVER=redis` sigue en la configuración para que
  no cambie de forma, pero la app no arranca con él hasta que F1 traiga su adaptador.
- **Archivos: `put`, `get`, `delete` y `list` por carpeta, con el contenido completo en
  memoria.** Dos implementaciones: disco (escribe a un temporal y renombra, así nadie lee un
  archivo a medias) y almacenamiento con protocolo S3. Cuando una fase necesite archivos de
  cientos de megabytes (respaldos, exportaciones grandes) se suman métodos por partes con sus
  propias pruebas, sin cambiar estos.
- **Las claves de archivo forman un árbol con reglas que valen en cualquier lado:** minúsculas,
  dígitos, `_` y `-`; el último tramo lleva extensión y las carpetas no llevan puntos, así una
  clave nunca es a la vez archivo y carpeta; nada empieza con punto ni con `/`; hasta 512
  caracteres, 16 tramos y 128 por tramo. Así el disco no distingue claves que S3 sí
  distinguiría (mayúsculas) y ninguna clave sale de la carpeta raíz.
- **El protocolo S3 se habla con `fetch` y una firma propia** (`files/signature.ts`), sin el
  cliente de un proveedor. La instalación da la dirección (`S3_ENDPOINT`, ahora obligatoria
  con `FILES_DRIVER=s3`), la región, el contenedor, las llaves y el estilo de dirección
  (`S3_URL_STYLE`: `path` por defecto, o `virtual`). El producto no supone ningún proveedor.
  Si el contenedor configurado no existe, toda operación falla con ese motivo: no se confunde
  con un archivo que falta.
  Los nombres fijos de la firma (`AWS4-HMAC-SHA256`, `x-amz-*`) son parte del protocolo, que
  hablan muchos servicios.
- **Tareas programadas sin proceso residente.** El programador de la instalación llama a
  `POST /api/internal/tick` con `Authorization: Bearer <TICK_SECRET>`; el secreto se compara en
  tiempo constante. Cada llamada crea las tareas de la instalación que falten y corre las
  vencidas.
- **Una corrida por turno, aunque llamen varias instancias.** La llamada toma las tareas
  vencidas con `FOR UPDATE SKIP LOCKED` y, en la misma transacción, anota la corrida y mueve el
  próximo turno. Una tarea con una corrida abierta no se vuelve a tomar: con la fila ya tomada,
  la llamada mira de nuevo si hay una corrida abierta, y un índice único en la base impide que
  una tarea tenga dos a la vez. Otro índice único deja una sola fila por tipo de tarea de la
  instalación. No se pone al día: tras una hora sin llamadas, la tarea corre una vez.
- **Nunca una falla como éxito.** Un error, pasar el tiempo máximo (cinco minutos por defecto)
  o un proceso que se cayó dejan la corrida como `failed` con su motivo. El motivo pasa por la
  misma limpieza del registro: sin los valores de una consulta ni secretos en direcciones. Una
  instancia solo toma los tipos de tarea que conoce, para que durante una actualización una
  versión vieja no falle una tarea nueva.
- **Programación `every Nm` o `every Nh`**, con turnos en múltiplos exactos del intervalo. Las
  programaciones de calendario, con la zona horaria del espacio, llegan en F4 como otra forma
  del mismo texto. Una programación que no se entiende deja una corrida fallida y apaga la
  tarea.
- **Dos tareas de la instalación.** `heartbeat` (latido) cada minuto, que solo comprueba la
  base; su rastro son sus corridas. `housekeeping` (limpieza) cada hora, que borra sesiones
  vencidas, invitaciones no aceptadas vencidas hace más de 30 días, corridas exitosas de más
  de 7 días, fallidas de más de 30 y la caché vencida.

## Propuestas que no estaban pedidas

Valores por defecto tomados al construir, a decidir por el equipo: la tabla `cache_entry`; Redis
apagado hasta F1; las reglas de las claves de archivo; la firma propia en vez de un cliente;
`S3_ENDPOINT` obligatoria y `S3_URL_STYLE`; los plazos de la limpieza; el tope de cinco minutos
por corrida; que no se pongan al día las tareas atrasadas.

## Cómo se prueba

- Las suites de conformidad corren contra memoria y Postgres (caché) y contra disco, un
  servidor S3 de prueba que pagina de a dos y revisa la firma, y un servicio S3 real que la
  revisión automática levanta en el trabajo "Pruebas".
- La firma se prueba con el ejemplo publicado del protocolo y con una firma calculada aparte
  con `openssl`.
- Las tareas se prueban contra Postgres real con un reloj propio: diez minutos de llamadas cada
  15 segundos dejan diez corridas; diez instancias a la vez dejan una; fallas, tiempo máximo,
  procesos caídos y programaciones inválidas quedan como fallidas.

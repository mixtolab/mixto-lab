# 0014. Cifrado de secretos con rotación de llave

Fecha: 2026-11-17. Estado: aceptada. Tarea 11 de F0. Lo marcado como propuesta no estaba pedido.

Los números 0012 y 0013 quedan libres para las tareas que se construyen en paralelo.

## Decisión

- **Qué es.** Una caja (`createSecretBox` en `@mixto/core`, archivo `secrets.ts`) que sella un
  secreto y lo vuelve a abrir. En la base se guarda el texto sellado; quien lea la base o un
  respaldo no puede leer el secreto. La app usa una sola caja para lo guardado
  (`getSecretBox` en `apps/web/src/server/secrets.ts`).
- **Algoritmo.** AES-256-GCM, el que fija el plan, con un número al azar de 96 bits por cada
  sellado y una marca de autenticidad de 128 bits. Se usa el cifrado que trae el propio
  entorno (Web Crypto), sin librería externa.
- **Llave maestra en la configuración.** `MASTER_KEY` es obligatoria y tiene la forma
  `identificador:llave`, con una llave de 32 bytes al azar en base64 (`openssl rand -base64 32`).
  La app no arranca sin ella, ni con una llave de otro tamaño, ni con un relleno de ejemplo, ni
  si es igual a `AUTH_SECRET` o a `TICK_SECRET`. El aviso nombra la variable, nunca la llave.
- **El identificador viaja en el texto sellado.** Así se sabe con qué llave se selló cada cosa
  y pueden convivir la llave de hoy y las anteriores.
- **Formato.** `mxs1.<llave>.<número>.<datos>`, con el número y los datos en base64url. Es
  texto: cabe en cualquier columna. El formato queda fijo; una prueba abre un texto sellado
  guardado y falla si alguien lo cambia. Un formato nuevo llevaría otro prefijo y la app
  tendría que seguir abriendo este.
- **Un texto alterado se rechaza.** Cambiar un solo bit, recortarlo o alargarlo hace que no
  abra. Los errores dicen el motivo (`secretErrorReason`): `malformed`, `unknown_key` o
  `rejected`. Ningún error ni línea del registro lleva el secreto, el texto sellado o la llave.

- **Lo que se abre es exactamente lo que se selló.** Un secreto que empieza con la marca de
  orden de bytes vuelve con ella. Un texto con medio carácter suelto no se sella, porque no
  se puede guardar sin cambiarlo; un contexto así tampoco se acepta, porque dos contextos
  distintos terminarían siendo el mismo (revisión de la tarea).
- **La llave maestra se compara con los otros secretos sin importar cómo esté escrita** en
  base64: corriente o para direcciones, con o sin relleno (revisión de la tarea).

## Propuestas (no estaban pedidas)

- **Cada sellado va atado a un contexto.** Quien sella dice qué es y de quién (por ejemplo
  `workspace/<id>/connection/<id>/password`) y tiene que dar lo mismo al abrir. Sin esto,
  alguien que pueda escribir en la base podría copiar la contraseña sellada de una conexión
  ajena a una conexión suya, apuntada a un servidor suyo, y la app se la entregaría abierta.
  Con el contexto, el texto copiado no abre.
- **De la llave maestra se deriva una llave por uso** (HKDF-SHA256). La llave maestra nunca
  cifra directo, y lo sellado para un uso no abre en otro. Hoy la llave maestra tiene un uso:
  lo guardado en la base. Los datos de paso de la entrada con proveedor (ADR 0015) usan la
  misma caja con otra llave, que sale de `AUTH_SECRET`.
- **`MASTER_KEY_READ_ONLY`: llaves que solo abren.** Lista separada por comas, con la misma
  forma. Con ella se rota sin detener la app (ver abajo).
- **`MASTER_KEY` es obligatoria desde F0**, aunque todavía ninguna tabla guarda secretos. Así
  ninguna instalación llega a F1 sin llave, y el respaldo y la restauración (tareas 14 y 19)
  ya cuentan con ella.

## Cómo se rota

1. Generar una llave nueva con un identificador nuevo (por ejemplo `k2`).
2. Con una sola instancia: poner `MASTER_KEY=k2:...` y `MASTER_KEY_READ_ONLY=k1:...`, y
   reiniciar. Con varias instancias, primero agregar `k2` a `MASTER_KEY_READ_ONLY` en todas, y
   recién después pasarla a `MASTER_KEY`: así ninguna instancia se encuentra con algo sellado
   por una llave que no conoce.
3. Desde ese momento todo lo nuevo se sella con `k2` y lo anterior sigue abriendo.
4. Volver a sellar lo guardado: por cada valor, `box.isCurrent(valor)` dice si falta y
   `box.reseal(valor, contexto)` lo pasa a la llave de hoy. Volver a sellar no arregla un texto
   alterado ni lo cambia de contexto: si no abre, falla. Desde F1 (ADR 0024) los secretos de
   las conexiones los vuelve a sellar solo cada llamada al punto de entrada de tareas, de a
   200, y el registro anota `secrets.resealed`.
5. Cuando no quede nada con `k1`, sacarla de `MASTER_KEY_READ_ONLY`. Si quedó algo, el error
   al abrirlo dice qué llave falta.

## Lo que cuesta

- **Perder la llave es perder lo cifrado.** No hay forma de recuperarlo. La llave se guarda
  aparte del servidor y aparte del respaldo de la base (tarea 19, y S5 en la línea de seguridad).
- **El largo del secreto se nota.** El texto sellado mide lo que mide el secreto, más un
  tramo fijo. No se rellena.
- **Sellar y abrir son operaciones que esperan** (devuelven una promesa), porque así es el
  cifrado del entorno. A cambio el mismo código corre en cualquier entorno, sin depender de
  un módulo propio de Node.
- Con números al azar de 96 bits, una misma llave no debería sellar más de unos cuatro mil
  millones de valores. Para la configuración de una instalación sobra por mucho.

## Queda abierto

- **La pasada que vuelve a sellar todo** llega con la primera tabla que guarde secretos (F1,
  conexiones). La tarea de seguridad que rota sin detener la app y lo deja en la auditoría usa
  `isCurrent` y `reseal`.
- **Los despliegues** (tareas 14 y 15) tienen que generar `MASTER_KEY` en la instalación y
  decir dónde se guarda su copia.

## Para las tareas que siguen

Desde `@mixto/core`: `createSecretBox({ keyring, purpose })`, `secretKeyringFrom`,
`readSecretKeyring`, `secretErrorReason`, `isSealedSecret`. La caja ofrece `seal`, `open`,
`keyIdOf`, `isCurrent`, `reseal` y `currentKeyId`.

En la app: `getSecretBox()` de `apps/web/src/server/secrets.ts`. El contexto de cada secreto se
arma con datos que no cambian (identificadores, nunca nombres): si cambia, el secreto no abre.

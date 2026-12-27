# 0015. Entrada con un proveedor de identidad (OIDC)

Fecha: 2026-11-17. Estado: aceptada; un punto cambiado por el
[ADR 0058](0058-cabeceras-de-seguridad-y-politica-de-contenido.md): empezar la entrada es una ruta
que responde una página de la app, no una acción que redirige. Tarea 13 de F0. Lo marcado como
propuesta no estaba pedido.

## Decisión

- **Qué es.** Además de correo y contraseña, la persona puede entrar con el proveedor de
  identidad que la instalación configure. Se usa el estándar OIDC con el flujo de código: la
  app manda a la persona al proveedor, el proveedor la devuelve con un código y la app lo
  canjea, de servidor a servidor, por un token firmado que dice quién es.
- **Un proveedor, por configuración.** `OIDC_ISSUER`, `OIDC_CLIENT_ID` y `OIDC_CLIENT_SECRET`
  van los tres o ninguno. `OIDC_NAME` es el nombre del botón y `OIDC_SCOPES` lo que se pide
  (por defecto `openid email profile`). El emisor va por https; http solo se acepta para un
  proveedor en la propia máquina. Sin estas variables no hay botón y la ruta de vuelta
  responde 404. En el proveedor se registra `APP_URL` + `/api/auth/oidc/callback`.
- **Sirve cualquier proveedor que cumpla el estándar.** La app lee su descripción publicada
  (`/.well-known/openid-configuration`) y no nombra a ninguno. La descripción se guarda una
  hora; si la lectura falla, no se guarda y el intento siguiente vuelve a preguntar.
- **Librería del protocolo.** `openid-client`, fijada en la versión exacta 6.8.9. La
  comprobación del token no se escribe a mano. La librería de autenticación de la app (ADR
  0007) sigue a cargo de las sesiones; sus rutas siguen sin publicarse.
- **Lo que se comprueba en cada entrada.** PKCE (S256), `state` y `nonce` propios de cada
  flujo; la firma del token contra las llaves que publica el proveedor, aunque el token llegue
  directo de él; que el token sea de este emisor, para esta app, vigente y con el `nonce` del
  flujo; y que la respuesta venga del emisor esperado. Si algo no cuadra, no se entra.
- **Entrar no crea cuentas.** Solo entra quien ya tiene cuenta en la app (creada en el primer
  arranque o por invitación). Quien no la tiene ve un aviso y no queda nada guardado.
- **Enlace por correo verificado.** La primera vez, la cuenta se busca por el correo que
  entrega el proveedor, y solo si el proveedor lo declara verificado con un `true` de verdad
  (un texto `"true"` o un dato ausente no valen). Si el correo no viene en el token, se le pide
  al proveedor, que debe responder por la misma persona. Al enlazar, el correo queda también
  comprobado en la app.
- **Un correo que se confunde con otro no sirve para enlazar.** Al pasar a minúsculas, la K
  del signo kelvin queda igual a la k corriente: para el proveedor es otro correo, y aquí se
  compararía como el de otra persona. Un correo con una letra así se rechaza con su aviso
  (revisión de la tarea). Quien ya está enlazado entra igual, porque ya no se mira el correo.
- **Después del enlace manda la identidad, no el correo.** La identidad es el emisor más el
  `sub` (identificador de la persona en el proveedor). Se guarda en la tabla `account` que ya
  existía, con `provider_id = oidc:<emisor>`; no hay migración. Si la persona cambia de correo
  en el proveedor, sigue entrando a su misma cuenta.

## Propuestas (no estaban pedidas)

- **Pedir la contraseña una vez antes de enlazar, en dos casos.** (1) La app nunca comprobó el
  correo de la cuenta, que hoy es el caso de todas porque todavía no se envían correos. Sin
  esta prueba, alguien podría crear una cuenta con el correo de otra persona y una contraseña
  que solo él sabe, esperar a que la dueña del correo entre con el proveedor y quedar los dos
  dentro de la misma cuenta. (2) La cuenta ya tiene otra identidad de este proveedor: el mismo
  correo con otro `sub` puede ser otra persona que heredó la casilla. La contraseña se
  comprueba por la entrada de siempre y cuenta para el mismo límite de intentos. Una cuenta
  sin contraseña se enlaza directo si nadie pudo usarla todavía, y se rechaza si ya tiene otra
  identidad del proveedor.
- **No se guardan los tokens del proveedor.** Solo sirven para saber quién entra; después se
  descartan. La app no actúa en nombre de la persona en el proveedor, así que no hay nada que
  cifrar ni que se pueda filtrar.
- **El emisor va en el nombre con que se guarda la identidad.** Si la instalación cambia de
  proveedor, un `sub` del nuevo no se confunde con el mismo `sub` del anterior.
- **Los datos del flujo viajan en una cookie sellada, no en la base.** Dura diez minutos, es
  solo para el servidor y por https lleva el prefijo `__Host-`. Se sella con la caja del ADR
  0014 y una llave que sale de `AUTH_SECRET`: cambiar ese secreto invalida los flujos junto
  con las sesiones. Lo pendiente de confirmar con contraseña viaja igual, en otra cookie.
- **A la persona se le dice poco y al registro, el motivo.** Cuatro avisos en la pantalla de
  entrada (no se pudo, correo sin verificar, sin cuenta, cuenta con otra identidad). El motivo
  exacto queda en el registro (`auth.oidc.rejected`), sin el correo, el token ni el secreto.

## Lo que cuesta

- **Un proveedor que no declara el correo como verificado no sirve para enlazar.** Algunos no
  mandan ese dato. Es a propósito: sin él, cualquiera que controle un correo sin comprobar en
  el proveedor entraría a la cuenta de otro.
- **En F0 la primera entrada con proveedor casi siempre pide la contraseña**, porque la app
  todavía no comprueba correos. Es una sola vez por persona.
- **Si el proveedor no responde, no se puede entrar con él** (espera hasta 10 segundos). La
  entrada con contraseña sigue funcionando.
- **Una dependencia más.** Queda fijada en una versión exacta y se actualiza a mano.

## Queda abierto

- **Límite a la ruta de vuelta.** Con un flujo empezado, cada llamada hace una consulta al
  proveedor. Le corresponde un límite por origen en la línea base web (S2).
  Hecho con el ADR 0125: por cookie de flujo, por dirección y en total. El inicio del flujo
  tiene su tope por dirección desde el ADR 0133.
- **Aceptar una invitación entrando con el proveedor**, sin crear contraseña. Hoy la invitación
  crea la cuenta con contraseña y después se enlaza.
- **Pantallas de cuenta**: ver las identidades enlazadas y quitar una.
- **Proveedores que no declaran `email_verified`**: si aparece uno necesario, se decide caso
  a caso, por configuración y con su riesgo escrito.
- **Varios proveedores a la vez** y proveedor por espacio: hoy es uno por instalación.
- **Cerrar la sesión también en el proveedor.** Salir de la app no cierra la del proveedor.
- **Auditoría.** Entrar y enlazar quedan en el registro; cuando la auditoría (tarea 10) tenga
  acciones de autenticación, se anotan también ahí.

## Para las tareas que siguen

En `apps/web/src/server/auth`: `oidc.ts` (el flujo y la regla de enlace, `createOidc`),
`oidc-http.ts` (cookies y direcciones, `finishOidcCallback`), `flow-box.ts` (la caja de los
datos de paso) y `getOidc()` en `instance.ts`, que es nulo si no hay proveedor configurado.
Rutas nuevas: `/api/auth/oidc/callback` (la vuelta) y `/login/link` (confirmar con contraseña).

Para probar sin salir de la máquina: `testing/fake-oidc-provider.ts` levanta un proveedor
inventado que firma sus tokens y se deja torcer (otra llave, otro emisor, token vencido).

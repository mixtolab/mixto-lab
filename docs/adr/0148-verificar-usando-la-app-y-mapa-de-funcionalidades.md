# 0148. Verificar usando la app: instancia propia, pasos por rol y mapa de funcionalidades

Fecha: 2026-11-25. Estado: en main, sin revisar. No toca rutas sensibles ni código del
producto.

## Contexto

Un hilo que cambiaba una pantalla corría pruebas y recorridos escritos de antemano, pero no usaba
la app ni dejaba evidencia. Y cada hilo volvía a descubrir dónde vivía cada cosa. La idea de tener
en el repo una habilidad que maneje la app real y un mapa de funcionalidades con cuatro secciones
fijas viene de un complemento público para agentes; el texto y las piezas se escribieron de cero.

## Qué se decidió

1. **La habilidad** `.claude/skills/verificar-mixto/` con un solo comando, `verificar`. El código
   está en `apps/web/e2e/verificar/`: usa el Playwright y los paquetes de la app, sin dependencias
   nuevas.
2. **Instancia propia, ninguna de las de los recorridos.** «Reusar `serve.ts`» quedó en reusar sus
   piezas (`appEnvironment`, las migraciones, `dropReaderStoresIn`, `crearFuente`): `serve.ts` solo
   conoce los puertos y las bases fijos, y ocuparlos frenaría los recorridos de los demás hilos. No
   se cambió. La de verificación toma un puerto libre del sistema y una base con el nombre de la
   carpeta de la copia más un trozo de la ruta entera. Corre el `server.js` de la salida
   `standalone`, como los recorridos y como una instalación, y puede llegar a su Postgres
   (`CONNECTOR_INSTALLATION_ALLOW=database`, ADR 0121) para conectar la fuente inventada.
3. **Qué versión corre.** `/api/health` no dice versiones, a propósito. `construir` anota una huella
   de las fuentes (también lo no guardado en un commit; sin recorridos ni pruebas) junto al
   `BUILD_ID`, y se niega si las fuentes cambiaron mientras armaba. `diagnostico` compara commit,
   huella y `BUILD_ID` en disco y en el HTML de `/login`. El `BUILD_ID` solo no basta: la caché de
   turbo es compartida entre copias y puede devolver una build armada en otra carpeta. La base se
   comprueba por Postgres (hay sesiones en la base de la instancia justo después de que respondió) y
   por el proceso (conexión abierta al puerto de la copia), y no leyendo el entorno del servidor: en el
   servidor real, `ps -wwE` no muestra su `DATABASE_URL`.
4. **Qué se detiene.** Lo que se crea se anota antes en `~/.mixto/verificar/<copia>/estado.json`
   (con versión de esquema; otra versión se rechaza sin tocar nada, y no hay conversión porque la 1
   es la primera). Un proceso no se puede anotar antes de existir, así que `limpiar` no depende de su
   número: busca **la marca**, un archivo de la carpeta temporal de la instancia (distinta en cada
   arranque y anotada antes de lanzar) que el servidor hereda abierto para escribir desde que nace.
   Con `lsof` se encuentra quién la tiene así, aunque `arrancar` haya muerto justo después de
   lanzar y aunque la app no escuche todavía. Detiene esos y ningún otro; quien solo la lee no
   cuenta. Cada uno se señala por su número y su hora de inicio, y la marca se mira otra vez
   después de leer la hora. Se descartó poner la marca en los argumentos o en el entorno: la app
   cambia su título (`next-server`), lo que pisa los argumentos que muestra `ps`, y leer el entorno
   de otro proceso cambia entre sistemas. La base se borra sin `force`. Si existe la base o la
   cuenta y no hay estado que la explique, no se toca. Y antes de borrar nada, quien escuche en el
   puerto de la instancia desde la app de la copia (o desde una carpeta que no se pueda leer) sin
   tener la marca detiene la limpieza.
5. **De a una orden por copia.** `construir`, `arrancar`, `manejar`, `fuente` y `limpiar` toman
   el candado de servidor de los recorridos (`withServerLock`) y esperan 10 segundos como máximo.
   El borrado de lo que la app crea fuera de sus tablas espera además el candado de las limpiezas
   de los recorridos, que no tiene plazo: `limpiar` lo corta a los 120 segundos y se puede repetir.
   Toda orden comprueba antes que la dirección de Postgres tenga escrito el puerto de la copia.
   `diagnostico` y `base` no escriben y no toman turno.
6. **Manejar por tandas, sin proceso residente.** Cada orden abre un navegador, hace sus pasos y lo
   cierra; guarda la sesión y la dirección. Cuesta que un formulario se llena y se envía en la misma
   orden, y a cambio no queda nada más que limpiar. Se señala por rol y nombre, etiqueta o texto;
   los textos de la app, por su clave de idioma. Antes de cerrar, no puede quedar en camino ningún
   pedido que escriba (los que no son `GET`): la cuenta es propia porque `networkidle` de
   Playwright, una vez alcanzado en un documento, vuelve al instante. A las lecturas se les dan 4
   segundos: una precarga cortada puede no avisar nunca.
7. **La evidencia** va a `~/.mixto/evidencia/<rama>/<hora>-<letras>/`, una carpeta nueva por
   arranque; `limpiar` no la toca.
8. **La comprobación** `scripts/check-feature-map.mjs`: rojo por una pantalla sin mapa, por una
   pantalla nombrada que no existe, por un archivo sin sus cuatro secciones, y por no poder mirar.
   Una pantalla solo cuenta si se nombra en «Cómo se llega». Excepciones con razón en
   `sin-mapa.json`, hoy vacía. Corre por `node --test scripts/*.test.mjs`.
9. **Propuestas, que el plan no pedía:** la comprobación exige además que el índice y los archivos
   calcen y que cada clave citada sea un texto en `es` y en `en`; una prueba de la app lee todas las
   órdenes `V manejar` del mapa (pasos, datos y claves) y compara la tabla de pasos de la habilidad
   con la del ayudante; y el mapa suma dos funcionalidades a las que pedía el issue («el espacio y
   sus ajustes» y «la cuenta propia») para que ninguna pantalla quede como excepción.

## Qué se supone y qué pasa si falla

- El puerto libre sigue libre hasta que la app lo toma. Si otro lo toma antes, el servidor no
  arranca, `arrancar` lo dice y deshace lo suyo. `diagnostico` además exige que quien escucha sea el
  proceso arrancado.
- Dos procesos no tienen el mismo número, la misma hora de inicio al segundo y la misma marca.
- El proceso del servidor mantiene abierto lo que hereda mientras vive. Si lo cerrara, o si algo
  borrara la carpeta temporal con la app andando, `limpiar` no lo vería por la marca; si escucha,
  la guarda del puerto impide borrar su base y lo dice. En los dos casos los datos son inventados.
- Quien abra la marca para escribir pasaría por servidor. Nada la escribe ni la nombra fuera de
  `lanzarServidor`, y está en una carpeta temporal de nombre al azar.
- `ps` y `lsof` se comportan como en macOS y Linux. Si no están o no responden, la orden falla: no
  se toma como «no hay nada».
- El candado es de una sesión de Postgres. Si esa conexión se cae a mitad de una orden, otra podría
  entrar. Nada de esto toca datos de una instalación: son una base y archivos inventados.

## Para las tareas que siguen

- Un cambio que agrega o cambia un camino de una persona actualiza su archivo del mapa y maneja las
  órdenes que toque. La comprobación no ve si una receta funciona.
- La instancia es la de modo servidor, sin correo y sin proveedor de identidad. Verificar el modo
  serverless, el correo o la entrada con proveedor pediría variantes de `arrancar`.
- Las claves `@…` se leen del español: una verificación en inglés escribe los textos.
- Una pasada periódica podría manejar todas las recetas y corregir el mapa; hoy no hay ninguna.
- Si las órdenes de `construir` y la caché de turbo se vuelven lentas, la huella permite saltarse
  la build cuando no cambió nada.

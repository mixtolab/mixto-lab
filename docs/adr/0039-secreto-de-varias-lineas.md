# 0039. Secreto de varias líneas en el formulario de una conexión

Fecha: 2026-11-18. Estado: propuesta del constructor. Arreglo, nivel N4 (secretos).
Lo marcado como propuesta no estaba pedido.

Lo pedido: un secreto de varias líneas (una llave, el archivo de una cuenta de servicio) no se
muestra mientras se escribe ni después, y al editar una conexión el secreto guardado no vuelve al
navegador. Hasta ahora se escribía en un cuadro de texto a la vista (ADR 0027, "Lo que cuesta").
Afectaba a todos los conectores.

## Decisión

**De entrada no hay cuadro.** Un cuadro de texto no se tapa como una contraseña, y taparlo con
CSS (`-webkit-text-security`) deja el texto a la vista en un navegador que no lo entienda. El
campo (`components/connections/secret-area.tsx`) dice solo si hay algo escrito y cuántas líneas
tiene; el valor vive en la memoria del formulario, en ningún control de la página. Se llena de
dos maneras:

- **Cargar desde un archivo.** Un botón abre el selector; el archivo se lee y no se muestra. Uno
  más largo de lo que acepta el campo no se carga (si su peso ya lo dice, ni se lee). Leído el
  archivo, el control queda vacío.
- **Mostrar y escribir.** Un botón abre el cuadro a pedido y el mismo botón lo cierra
  (`aria-expanded`). Se cierra solo cuando el campo queda deshabilitado: al probar, al guardar o
  al pedir quitar lo guardado.

"Borrar lo escrito" vacía lo escrito sin verlo. La etiqueta del campo nombra lo que está a la
vista: el aviso (un `<output>`, que un lector de pantalla anuncia al cambiar) o el cuadro abierto.
Cada botón dice además, solo para un lector de pantalla, de qué campo es: un conector puede pedir
más de un secreto así. Textos por claves (es, en) y colores del tema.

**El secreto de una línea no cambia:** sigue como contraseña, sin botón para mostrarla. Ya
cumplía lo pedido al editar: ninguna ruta devuelve un secreto, el formulario parte con cada
secreto vacío (`initialValues`) y lo que vuelve al guardar trae solo los datos legibles. Las
pruebas nuevas lo comprueban también para el de varias líneas.

**El tope llega a la pantalla solo para no cargar un archivo de más.** Si el conector no declara
`maxLength` para un secreto de varias líneas, la definición del formulario lleva el que aplica el
servidor (`DEFAULT_SECRET_MAX_LENGTH`). Se usa solo con el archivo: el cuadro abierto no corta lo
escrito a mano, porque cortarlo en silencio guardaría una llave rota; si pasa el tope, lo rechaza
el servidor y el campo lo dice. El secreto de una línea queda como estaba.

**El recorrido usa un conector de mentira sin tocar el producto.** Ningún conector instalado tiene
un secreto de varias líneas. Los recorridos levantan una tercera instalación (puerto 3102) que,
antes de arrancar la app, carga `e2e/conectores-de-prueba.ts` con `--import`: deja armado el
registro de conectores del proceso con la fuente que filtra de `@mixto/connectors/testing`. La
app usa el registro que encuentra (`server/connectors.ts`), así que no lleva código de prueba ni
una variable para encenderlo. `serve.ts` arma ese archivo con esbuild, porque Node no carga
directo el TypeScript de los paquetes. Las otras dos instalaciones siguen con los conectores
instalados.

## Propuestas (no estaban pedidas)

- **Ningún control de un secreto lleva nombre (`name`).** Antes de que cargue el código de la
  página, el navegador enviaría el formulario él mismo, por GET, con cada campo que tenga nombre
  en la dirección: la contraseña quedaría en el historial del navegador y en los registros de
  acceso. Comprobado con un recorrido que bloquea el código de la app: con el código de antes, la
  dirección quedaba con `password=...&apiKey=...`. Ahora ningún secreto viaja así. Los datos
  legibles conservan su nombre (y sí viajan en la dirección en ese caso).

## Lo que cuesta

- Escribir una llave a mano pide abrir el cuadro, y abierto se ve. Es a pedido, como el botón de
  mostrar una contraseña.
- Un tercer servidor en cada corrida de los recorridos: unos segundos más.
- El recorrido cuenta con que el registro vive en `globalThis.__mixtoConnectorRegistry`. Si ese
  nombre cambia, el recorrido falla a la vista (no encuentra la fuente de prueba), no en silencio.

## Para las tareas que siguen

- Conectores con un archivo de credencial (bodega, API, archivo remoto, planilla en línea): un
  campo `secret` con `multiline: true` ya se dibuja así; no necesitan nada propio.
- Un recorrido que necesite otro conector de mentira lo suma a `conectores-de-prueba.ts` y corre
  contra `FLOWS_WITH_TEST_CONNECTORS`.

## Cómo se prueba

- `components/connections/connection-form.test.tsx` (5): el secreto de varias líneas no es un
  cuadro de texto, el de una línea sigue tapado, ningún secreto lleva nombre, al editar lo
  guardado no vuelve (aunque el servidor lo mandara) y los textos en los dos idiomas. Con el
  código de antes fallan 4 de las 5; la que pasa es la del secreto de una línea.
- `components/connections/secret-area.test.tsx` (6): con un valor escrito no aparece ninguna
  línea, solo cuántas son; vacío; el botón del archivo; cada botón dice su campo; deshabilitado;
  la cuenta de líneas. Y una en `server/connector-form.test.ts`: el tope del servidor solo para
  el secreto de varias líneas.
- `e2e/secreto-multilinea.spec.ts`: cargar la llave desde un archivo, abrirla y cerrarla a pedido,
  probar (la fuente de prueba intenta repetir sus secretos en el informe), crear, cambiar solo el
  nombre, cambiar un dato y escribir la llave a mano, recargar y quitar la guardada. En cada paso,
  ninguna línea de la llave está en la pantalla (texto, HTML ni valor de un control que no sea una
  contraseña), en la lista ni en el detalle de la API, ni en ninguna respuesta que recibió la
  página. Para que eso no pase en falso: con el cuadro abierto, la misma revisión sí encuentra la
  llave; las respuestas de probar, crear y las tres de guardar están y traen cuerpo; y el informe
  de la prueba trae la marca de lo tapado (la fuente sí intentó filtrar). Con el código de antes
  falla: la llave es un cuadro de texto a la vista.
- En el mismo archivo, con el código de la app bloqueado: Enter en el formulario lo envía por la
  dirección, y ni la contraseña ni la llave de API van en ella. Con el código de antes falla.

## Revisión

Revisión en frío del 2026-11-18, en otra sesión, con el modelo revisor del plan (N4). Se buscó
cada camino por el que un secreto llega a la pantalla, a la dirección, al historial, a una
respuesta o al registro, y se quitó cada defensa de a una para ver si alguna prueba fallaba.

**Arreglado, con la prueba escrita antes**

- **Un archivo cargado con el cuadro abierto quedaba a la vista.** "Mostrar y escribir" y
  después "Cargar desde un archivo" dejaba la llave del archivo en el cuadro. Ahora cargar un
  archivo cierra el cuadro.
- **Una llave escrita con `%` dejaba a la vista su línea corta.** Es del ocultador de
  `packages/connectors` (ADR 0024) y ya estaba antes de este cambio. Tapaba primero lo escrito
  tal cual y después buscaba lo escrito con `%`: de una llave repetida por la fuente con `%` en
  minúsculas o a medias, el primer paso tapaba las líneas largas una por una, el secreto entero
  ya no se reconocía y la línea corta (la última de una llave suele serlo) pasaba al informe, al
  error y al registro. Ahora todo se busca en el texto como llegó y se tapa de una vez.

**Defensas que ninguna prueba cuidaba**

El recorrido y las pruebas del formulario, tal como venían, pasaban igual con el campo sin estas
cinco cosas (comprobado quitándolas juntas, con los dos): cerrarse solo al probar, al guardar y
al pedir quitar lo guardado; cerrarse al cargar un archivo; el cuadro abierto sin nombre; sin
autocompletar y sin corrector del navegador; y el tope del archivo. Las pruebas del formulario
miran solo el HTML del servidor, donde el cuadro nunca está abierto, y el recorrido ocultaba el
cuadro a mano antes de cada paso. Ahora el recorrido prueba cada una, y falla si se quita.

**Lo que suma el recorrido**

- El informe de una prueba que la fuente rechaza, con su mensaje a la vista: repite los secretos
  enteros y cortados por la mitad, y quedan tapados.
- Un error de validación del servidor (una llave más larga que el tope): el campo lo dice, la
  respuesta no repite la llave y lo escrito se borra sin verlo.
- Volver atrás después de crear no trae lo escrito. Ningún secreto viaja en una dirección. La
  página no se queda con el archivo. Abrir y cerrar el cuadro con el teclado.
- "Ninguna respuesta que recibió la página" valía solo para las que llegan enteras, y las que
  pide la app al navegar sin recargar casi siempre se cortan. Ahora se exige que la pantalla de
  la conexión con sus datos del servidor haya llegado entera al menos una vez.

Las demás defensas ya fallaban al quitarlas, con el recorrido tal como venía: el campo como
cuadro a la vista, un nombre en un secreto, los secretos que quedan después de guardar, un
secreto en los datos que la página manda a la pantalla, en el detalle de la API, y el informe de
la prueba sin tapar. Un secreto guardado que vuelve al formulario lo atajan las pruebas del
formulario (esa no se corrió contra el recorrido).

**Comprobado, sin cambios**

- El acceso de prueba no abre nada en producción. `globalThis.__mixtoConnectorRegistry` ya estaba
  en main (el cambio solo le suma un comentario); ninguna ruta ni acción lo escribe ni registra
  conectores; la fuente de prueba no queda en lo que se construye; y dejar otro registro pide
  decidir con qué opciones arranca Node, o sea, ya ser dueño del proceso.
- El registro del servidor, con el nivel en `debug`: están las líneas en que la fuente de prueba
  intenta escribir sus secretos, y ningún secreto.
- Los otros formularios con contraseña usan acciones del servidor: antes de que cargue el código
  se envían por POST, no por la dirección. Mirado en el HTML del primer arranque con el código
  bloqueado; los de entrar, aceptar una invitación y cambiar la contraseña usan lo mismo (leído).
- Teléfono (360 px): los botones bajan de línea y el cuadro entra en el ancho.

**Queda abierto**

- Un secreto de una línea, mientras está escrito, queda en el atributo `value` del HTML: React lo
  copia ahí en todo control que maneja. No se ve en la pantalla ni viaja, pero lo lee quien
  guarde la página o una extensión que mande el HTML a otro lado. Evitarlo pide que el
  formulario común (ADR 0027) no maneje el valor de ese control. Ya era así antes de este cambio.
- Una línea de menos de 16 caracteres de una llave no se busca sola (ADR 0024). Si la fuente
  repite la llave con otros saltos de línea o partida, esa línea queda a la vista.

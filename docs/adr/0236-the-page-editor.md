# 0236. El editor de páginas: la galería, la página dibujada y su código

Fecha: 2026-12-26. Estado: propuesta, con la tarea 21 de F2.

## Qué faltaba

Las páginas se guardaban, publicaban y veían (ADR 0159 y 0166), pero crearlas y cambiarlas era solo
por la API.

## Qué se decidió

**Las pantallas usan las rutas que ya había.** Lista, página nueva, guardar, publicar, revisar y
versiones van por las mismas rutas que cualquier otro cliente. No hay un camino aparte para la app.

**Se abre en la página, no en el código.** Quien arma páginas no tiene por qué programar: a la
izquierda la galería y las versiones, a la derecha la página dibujada. El documento queda en la
pestaña «Código», para quien lo quiera. Los problemas que encuentre la revisión se ven también bajo
la página, y al tocar uno se abre el código en ese lugar.

**Agregar un widget guarda.** La vista previa dibuja lo guardado; para que el widget se vea aparecer
con sus datos, agregarlo guarda una versión nueva y la pantalla lo lleva a la vista. Guardar no
publica, y las versiones anteriores quedan. Guarda el documento entero, con lo que hubiera escrito a
mano sin guardar. Si guardar falla, el widget queda en el borrador y se dice arriba. La otra salida,
dibujar lo que aún no se guarda, pide una ruta que dé datos a un documento cualquiera: queda para
otra tarea.

**El documento es el texto que se edita.** La galería no tiene un modelo propio: agrega el widget al
JSON y la persona puede seguir cambiándolo. Qué pide cada tipo (ranuras, roles, tipos de columna,
tamaño, opciones obligatorias) sale de su definición (ADR 0157). Ninguna pantalla nombra un tipo.

**Qué vale lo dice el servidor.** El editor pide la revisión mientras se escribe (la misma de guardar
y publicar) y muestra cada problema con su frase. El navegador no revisa por su cuenta.

**La vista previa dibuja la versión guardada**, no lo que aún no se guarda. Sus datos se piden por
una ruta nueva, `POST /api/w/{slug}/pages/{pageId}/versions/{versionId}/data`, con el mismo cuerpo y
la misma respuesta que la de la página publicada. Pide `page.edit`, y el motor sigue exigiendo
`query.edit` sobre cada dataset que la versión publicada no declare: la vista previa no le muestra a
nadie un dato que no podía ver. Por eso no es un contrato nuevo: es el mismo protocolo sobre otra
versión de la misma página. Los vínculos entre widgets y datos salen siempre de la versión guardada
que el servidor lee, nunca del navegador.

**Va dentro de la pantalla, no en un marco.** La política de contenido prohíbe los marcos
(`frame-ancestors 'none'`, ADR 0058). La grilla de la vista previa mira el ancho de su contenedor
(`@container`) y no el de la ventana. La página publicada decide por la ventana (768 y 1024), pero
la galería le quita ancho a la vista previa: con los mismos cortes mostraría la disposición de
teléfono en un computador. Por eso la vista previa pasa a la de escritorio desde 640 y no muestra la
de tableta.

**Desde la vista previa, abrir otra página abre otra pestaña**: irse de la pantalla perdería lo
escrito. Los enlaces de la app preguntan antes de salir con cambios sin guardar.

**Sin librerías nuevas.** El editor usa el CodeMirror que ya usa el de consultas. Los colores del
JSON y el autocompletado son propios: el autocompletado sale del esquema del documento (ADR 0151),
del de las opciones de cada tipo y de los datasets publicados.

**Los datos que no caben lo dicen.** Cuando un resultado llega cortado por el tope de filas o de
tamaño, o sus cuentas no caben en la memoria dada, calcular sobre una parte daría números falsos. La
parte de ese widget lleva `cause: "too_much_data"` y la pantalla dice la causa y qué hacer, sin
ofrecer reintentar. Cambiar el tope de fondo queda para el cubo de datos.

**Un widget nuevo no deja huecos.** Cada fila de la grilla suma el ancho completo y sus piezas tienen
el mismo alto. El nuevo toma lo que sobra de la última fila; si esa fila está repartida en partes
iguales y de alto parecido, se reparte de nuevo con él (cuatro cifras, dos gráficos); si no, abre una
fila entera. Repartir cambia el ancho de los que ya estaban, solo en esa fila. Lo armado a mano con
anchos distintos no se toca.

**Lo escrito no depende de salir bien.** Cada editor abierto deja su borrador en el navegador, por
persona y página, con un identificador al azar y la versión sobre la que se escribió: cubre el botón
Atrás, una recarga, una sesión terminada o cualquier salida que no pregunta. Dos pestañas no se
pisan, y lo escrito mientras se guarda queda como borrador de la versión nueva. Un borrador solo se
borra cuando su texto ya está guardado, cuando otro editor se lo lleva o cuando la persona lo
descarta; los que no se ponen solos se ofrecen de a uno. Si otra pestaña borra el de un editor que
sigue abierto con cambios, este lo vuelve a escribir. Se supone que el navegador deja escribir;
si no, queda el aviso al salir, que es lo que había. No es una copia en el servidor: en otro equipo
no está.

**Publicar lo recién editado dice sobre qué versión va.** El botón de la cabecera manda el número de
la versión que se ve (`baseNumber`, opcional) y el servidor la rechaza con `stale_page` si otra
persona guardó después, igual que al guardar. Publicar una versión elegida de la lista va sin número:
ahí se pide justo esa.

**Un parámetro obligatorio pide su valor al agregar el widget**, y queda como valor de partida de la
variable de la página. Sin eso la revisión daba la página por publicable y el widget fallaba siempre.
Un período (`date`, `date_range`) parte solo con uno relativo, y es el único que comparten dos
parámetros de distinto nombre. Los números se leen como los escribe el formato del espacio (ADR
0229) y sin adivinar: «1.5» donde los miles van con punto se rechaza con un ejemplo, y una lista de
números se separa con punto y coma cuando la coma es la de los decimales.

## Lo que queda fuera

La pantalla de reglas de comparación con nombre, la galería de cada widget en cada estado y en los
dos modos de tema, y renombrar, mover, borrar o duplicar páginas.

# 0278. MongoDB: se carga al almacén, y a cada servidor se llega por la puerta a la red

Fecha: 2026-12-28. Tarea 5 de F1b. Estado: **propuesta**. No cambia el contrato de conectores, la app
ni la base. Lo marcado como propuesta no estaba pedido.

## Qué se pide

Leer una colección, cargarla al almacén y consultarla con SQL, por el mismo camino que un recurso de
una API (ADR 0091). Terminada cuando una colección con documentos anidados se carga, se consulta y
se refresca a mano.

## Decisiones

1. **La colección se nombra en las opciones; no hay catálogo.** La pantalla de cargas es la de los
   conectores que leen por opciones, y un catálogo pide las columnas de cada recurso, que en MongoDB
   no existen hasta leer los documentos. Si el nombre está mal, el error dice cuáles hay.
2. **Las columnas salen de mirar documentos.** Por defecto 10.000: la mitad desde el comienzo y la
   mitad desde los más recientes, porque los campos nuevos están ahí. De una vista o de una serie de
   tiempo, solo desde el comienzo: ordenarlas costaría leerlas enteras. Con 0 se miran todos y tarda
   cerca del doble. No se guarda ninguno en memoria.
   - **Un campo que no estaba en los que se miraron detiene la lectura y dice cuál es.** Perder una
     columna sin aviso es peor que una carga que falla, y la anterior queda entera. Quien prefiera
     otra cosa elige «Dejarlo fuera».
   - Un documento dentro de otro se vuelve columnas (`cliente.nombre`), hasta tres niveles por
     defecto. Las listas y lo más profundo quedan como JSON.
   - MongoDB sí dice el tipo de cada valor: un texto con forma de fecha se queda como texto, y la
     persona lo corrige en la vista previa. Un entero largo junto a uno con coma flotante pasa a
     decimal, para no perder cifras. Un valor que no cabe en su columna es un error que nombra la
     columna, nunca el valor. Vale también para un número que perdería cifras en una columna flotante,
     la haya elegido la persona o haya salido de mirar: el error dice que se elija decimal.
   - El tope de bytes se cuenta por pasada, y son dos (mirar y entregar): de la fuente se puede leer hasta
     el doble del tope. Lo entregado nunca lo pasa. Contarlas juntas rechazaría una colección que cabe.
3. **El controlador no busca servidores solo.** El controlador oficial sabe encontrar los servidores de
   un conjunto de réplicas y conectarse con los nombres que ellos anuncian. Esos nombres los dice la
   fuente: una fuente podría anunciar un servicio interno, y seguirla se saltaría la revisión de
   destinos. Aquí cada servidor, lo haya escrito la persona o lo anuncie otro, se pide a
   `context.network.endpoint`, y el controlador recibe una sola dirección ya revisada. Hay prueba: a
   un servidor anunciado que la puerta no permite no se le abre ninguna conexión.
   - Una lectura usa un servidor y no cambia. Si ese servidor deja de atender, la lectura falla y se
     vuelve a pedir: un cursor tampoco sobrevive a ese cambio.
   - El certificado se compara con el nombre escrito o anunciado, antes de mandar la credencial.
4. **Solo lectura por construcción.** Al servidor se le pide `find` con una condición en JSON. Las
   condiciones que corren código en el servidor (`$where`, `$function`, `$accumulator`) se rechazan.
   La prueba de conexión lee los permisos de la cuenta y avisa si puede escribir, o si el servidor
   tiene apagado el control de acceso.
5. **Cancelar mata la sesión en el servidor (`killSessions`).** Se midió con una lectura lenta: cerrar
   la conexión, o la cancelación propia del controlador, dejan al servidor trabajando. Matar la sesión lo
   detiene de inmediato y lo puede hacer una cuenta que solo lee. Además cada pedido lleva su plazo,
   por si el corte no llega.
6. **Controlador `mongodb` 7.10.1 (Apache-2.0).** La 8.0.0 tenía siete días al elegir. Sus paquetes
   optativos (Kerberos, compresión, cifrado de campos) no se instalan.
7. **El servidor de las pruebas es `mongo:8.0`**, la edición comunitaria, con licencia SSPL. Solo se usa
   para probar: no viaja con el producto. La compuerta lo exige desde este PR.

## Lo que se supone, y qué pasa si falla

- **Que `_id` crece con el tiempo**, como hace el identificador que MongoDB pone solo. Si no, los «más
  recientes» son otros documentos cualquiera, y un campo que no se vio detiene la lectura con su nombre.
- **Que nadie cambia la colección mientras se lee.** MongoDB no da una foto fija a un cursor común: un
  documento que cambia de lugar puede faltar o venir dos veces. Pasa lo mismo con cualquier lectura
  larga de MongoDB y se corrige al refrescar.
- **Que el servidor informa los permisos** (`connectionStatus`). Un servicio compatible que no los
  diga queda como «no se sabe si puede escribir», y se lee igual.

## Lo que no entra

- **Las direcciones `mongodb+srv://`, que es lo que entrega MongoDB Atlas al copiar.** Un nombre
  esconde la lista de servidores y para leerla la puerta a la red tendría que hacer otra clase de
  consulta de nombres. Es un cambio al contrato común, así que queda como propuesta aparte. Mientras,
  el error explica cómo pedir la dirección con la lista de servidores, que sí funciona.
- Entrar con certificado, con directorio de la empresa o con la identidad de una nube.
- Consultar MongoDB directo, sin cargar.
- Un nombre de columna de más de 63 bytes no cabe en el almacén y la carga falla. Se evita aplanando
  menos niveles.

## Comprobado

Contra MongoDB 8.0.40: la suite de conformidad (17 pasan, 11 no le tocan), los tipos, los campos
que aparecen después, los topes, la cancelación, los permisos y el cifrado; los datos de referencia
dan las respuestas anunciadas; y en la app, cargar, consultar y refrescar, con cinco fallas distintas
que dejan entera la carga anterior. A mano, un conjunto de réplicas de verdad con tres servidores. **Sin
probar:** MongoDB Atlas, un conjunto repartido (`mongos`), Amazon DocumentDB y Azure Cosmos DB.

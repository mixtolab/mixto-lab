# Decisiones técnicas

Cada decisión técnica va como un ADR corto en esta carpeta, con su número, fecha y estado. Los
nombres son `NNNN-tema.md`. Una decisión que cambia no se reescribe: se escribe otra y la
anterior pasa a "reemplazada por".

Los números no se reutilizan. Si falta alguno en la lista, es que otra tarea que se construía en
paralelo lo tenía reservado y todavía no entra a `main`.

Cada decisión cuenta el estado al día en que se escribió. Lo que figura como abierto puede haberse
cerrado después: manda el código.

| N.º  | Decisión                                                  | Fase y tarea        |
| ---- | --------------------------------------------------------- | ------------------- |
| 0001 | Base técnica                                              | F0 · 1              |
| 0002 | Licencia                                                  | F0 · 1              |
| 0003 | Configuración, errores y registro                         | F0 · 3              |
| 0004 | Base de configuración                                     | F0 · 4              |
| 0005 | Versión de esquema en todo documento guardado             | F0 · 18             |
| 0006 | Permisos                                                  | F0 · 7              |
| 0007 | Autenticación                                             | F0 · 5              |
| 0008 | Idiomas, tema y armazón                                   | F0 · 8              |
| 0009 | Primer arranque y registro cerrado                        | F0 · 6              |
| 0010 | Miembros e invitaciones                                   | F0 · 9              |
| 0011 | Auditoría                                                 | F0 · 10             |
| 0012 | Caché, archivos y tareas programadas                      | F0 · 12             |
| 0014 | Cifrado de secretos con rotación de llave                 | F0 · 11             |
| 0015 | Entrada con proveedor OIDC                                | F0 · 13             |
| 0016 | Despliegue en modo servidor y respaldo diario             | F0 · 14             |
| 0017 | Despliegue en modo serverless                             | F0 · 15             |
| 0018 | Recorridos de punta a punta                               | F0 · 16             |
| 0019 | Restauración y vuelta a la versión anterior               | F0 · 19             |
| 0020 | Recuperación de contraseña y envío de correo              | F0 · 20             |
| 0021 | Comando de recuperación por consola                       | F0 · 21             |
| 0022 | Contrato del conector                                     | F1 · 1              |
| 0023 | Suite de conformidad del conector                         | F1 · 2              |
| 0024 | Conexiones y sus secretos                                 | F1 · 3              |
| 0025 | Destinos de red de los conectores                         | F1 · 4              |
| 0026 | Conector de Postgres                                      | F1 · 5              |
| 0027 | Rutas y pantallas de conexiones                           | F1 · 6              |
| 0028 | Datasets y sus versiones                                  | F1 · 12             |
| 0029 | Editor de datasets y sus rutas                            | F1 · 13             |
| 0030 | Analizador de la consulta                                 | F1 · 8              |
| 0031 | Motor de consultas                                        | F1 · 9              |
| 0032 | Contrato de acceso a datos                                | F1 · 25             |
| 0033 | Almacén de materialización con rol aislado                | F1 · 16             |
| 0034 | Cancelación, cola y concurrencia por conexión             | F1 · 11             |
| 0035 | Conector de bodega con costo por lectura                  | F1 · 15             |
| 0036 | Conector de API                                           | F1 · 18             |
| 0037 | Catálogo de la conexión y explorador                      | F1 · 7              |
| 0038 | Esquema del resultado y aviso de cambio                   | F1 · 14             |
| 0039 | Secreto de varias líneas en el formulario                 | F1                  |
| 0040 | Referencia de archivos con pantalla de carga              | F1 · 17             |
| 0041 | Caché de resultados                                       | F1 · 10             |
| 0042 | Plazos de las pruebas                                     | Mantención          |
| 0043 | Invalidación, precalentado, retención y auditoría         | F1 · 19             |
| 0044 | Guía y plantilla para escribir un conector                | F1 · 20             |
| 0045 | Tope compartido de conexiones del almacén y pruebas       | Mantención          |
| 0046 | Dependencias de conectores en la imagen de servidor       | F1                  |
| 0047 | Lista de control de seguridad por fase (S3)               | F1                  |
| 0048 | Una migración que ya está en main no se edita             | Mantención          |
| 0049 | Cadena de dependencias en el control (S4)                 | F1                  |
| 0050 | Contraste del tema de fábrica                             | F1                  |
| 0051 | `esbuild` sin la falla bajo `drizzle-kit`                 | F1                  |
| 0052 | Limpieza de subidas: carrera, análisis y espera           | F1                  |
| 0053 | Limpieza de bases y roles de prueba huérfanos             | F1                  |
| 0054 | El turno de las migraciones                               | F1                  |
| 0055 | Lotes de archivos acotados por el valor convertido        | F1                  |
| 0056 | Quitar una conexión sin perder sus datos                  | F1                  |
| 0058 | Cabeceras de seguridad y política de contenido            | F1                  |
| 0059 | El plazo de cada lote en el conector de Postgres          | F1                  |
| 0060 | Pantalla de cuenta: contraseña y sesiones                 | F1                  |
| 0061 | Comparar las huellas de las migraciones aplicadas         | F1                  |
| 0062 | Generar migraciones sin pisar las de main                 | F1                  |
| 0064 | Archivos: cada conexión con sus propias tablas            | F1                  |
| 0065 | La app serverless compara la base al arrancar             | F1                  |
| 0066 | Segunda ronda del contrato del conector                   | F1 · 26             |
| 0067 | El turno del primer arranque                              | F1                  |
| 0069 | Baja con su fila y corte al cancelar (con otro cambio)    | F1                  |
| 0071 | Los recorridos no piden superusuario                      | F1                  |
| 0072 | El presupuesto del cuerpo y el 503 en el conector de API  | F1                  |
| 0073 | Plazo del conductor asíncrono y aviso de esquema          | F1                  |
| 0074 | Credenciales en texto libre en el registro                | F1                  |
| 0075 | El reclamo de la caché tiene dueño                        | F1                  |
| 0076 | El `override` vigilado en `pnpm-workspace.yaml`           | F1                  |
| 0077 | La auditoría se ordena por la hora de la base             | F1                  |
| 0078 | Versión del índice del catálogo y recorte                 | F1                  |
| 0079 | Al completar una subida, el comienzo tiene que ser texto  | F1                  |
| 0080 | `client_encoding` y `extra_float_digits` en el almacén    | F1                  |
| 0081 | La app descubre sola los conectores instalados            | F1                  |
| 0083 | Quien calcula no espera renovaciones que no responden     | F1                  |
| 0084 | Un instante se lleva a UTC antes de mirar el rango        | F1                  |
| 0085 | El tope de la cola se mide por el máximo a la vez         | F1                  |
| 0086 | Un tope de conexiones para toda la corrida de pruebas     | F1                  |
| 0087 | El caso de la imagen viaja con el conector                | F1                  |
| 0088 | El pool de la base corta lo que no responde               | F1                  |
| 0089 | El fin del día y el segundo intercalar llegan             | F1                  |
| 0090 | Historial de ejecuciones y estimación antes de ejecutar   | F1                  |
| 0091 | Conector de API consultable: cargar y refrescar           | F1                  |
| 0092 | Pruebas que no dependen de cuánto tarda la máquina        | F1                  |
| 0093 | La prueba de la imagen corre salvo lo que se sabe exento  | F1                  |
| 0094 | El código de un conector pasa siempre por su `src/`       | F1                  |
| 0095 | Conector de planilla en línea                             | F1                  |
| 0096 | Contraseñas comunes y costo del hash                      | F1                  |
| 0097 | La caché en Redis                                         | F1                  |
| 0098 | La compuerta suelta sola la admisión de quien se detiene  | F1                  |
| 0100 | El conector declara qué subidas son texto                 | F1                  |
| 0102 | El aviso de la espera y los casos que se arman            | F1                  |
| 0104 | La cola de lugares recibe su espera desde afuera          | F1                  |
| 0105 | El archivo de una tabla se anota con su carga             | F1                  |
| 0106 | El contrato revisa los límites antes del conector         | F1                  |
| 0107 | Las suites de un servicio real no se saltan calladas      | F1                  |
| 0108 | Archivo remoto leído como un archivo subido               | F1                  |
| 0109 | La caché de resultados fecha al empezar, en un solo lugar | F1                  |
| 0110 | Los recorridos borran los roles de lectura que crean      | F1                  |
| 0111 | Servir y refrescar lo vencido, y el catálogo en el editor | F1                  |
| 0112 | Vida máxima, tope por cuenta y la sesión anterior         | F1                  |
| 0113 | La rotación en la auditoría y un inventario de llaves     | F1                  |
| 0114 | Prueba de carga, cola y límite por persona                | F1                  |
| 0115 | Pruebas que no dependen de la máquina (2)                 | F1                  |
| 0116 | Una fila de limpieza por día y no precalentar sin valor   | F1                  |
| 0117 | Volver a identificarse antes de ver y cerrar sesiones     | F1                  |
| 0118 | El turno de la consulta larga en la cola de su conexión   | F1                  |
| 0119 | La compuerta de pruebas desde main                        | F1                  |
| 0120 | TLS en las conexiones de la instalación                   | F1                  |
| 0121 | Los servicios de la instalación, fuera de las conexiones  | F1                  |
| 0122 | Registro de seguridad: entradas, salidas, fallos, 403     | F1                  |
| 0123 | La consola del proceso pasa por el registro               | F1                  |
| 0124 | Cómo se mide cada criterio de aceptación de F1            | F1                  |
| 0125 | Límite de peticiones: OIDC y pruebas de conexión          | F1                  |
| 0126 | El logo de la app y los íconos de la pestaña              | F1                  |
| 0127 | La portada del espacio, según el permiso y lo ya hecho    | F1                  |
| 0128 | Las fechas de una planilla, por el formato de la celda    | F1                  |
| 0129 | El rastro de un paquete que no terminó                    | F1                  |
| 0130 | Los que esperan reciben el cálculo que esperaban          | F1                  |
| 0131 | Redis sin cifrar solo donde se declara                    | F1                  |
| 0132 | La portabilidad se mide por combinación                   | F1                  |
| 0133 | Alguien sin cuenta no frena las dos entradas              | F1                  |
| 0134 | El corte por plazo llega al servidor                      | F1                  |
| 0135 | El día de una suma de la limpieza no es uno ya cerrado    | F1                  |
| 0136 | Cada ruta de API pide su permiso                          | Pasada              |
| 0137 | Prueba visual de librerías de gráficos                    | F2 · 1              |
| 0139 | Comprobaciones de la pasada: no mirar no es verde         | Pasada              |
| 0140 | Comprobaciones de los documentos y los recorridos         | Pasada              |
| 0141 | Sistema de diseño, tema como diferencias y su carga       | F2 · 24             |
| 0142 | La capa de gráficos, única puerta a ECharts               | F2 · 2              |
| 0143 | El logo en negro o blanco, sin color de marca             | Arreglo             |
| 0144 | La letra de fábrica es Outfit, servida desde la app       | -                   |
| 0145 | La falla de fondo de un unavailable en el conector de API | Arreglo             |
| 0146 | Maqueta del aspecto: dos direcciones y su contraste       | D2                  |
| 0147 | Los dibujos SVG, en componentes de cliente                | F2                  |
| 0148 | Verificar usando la app y mapa de funcionalidades         | Pasada              |
| 0149 | El tema de fábrica toma los valores de Tinta              | Arreglo             |
| 0150 | Evidencia de uso en el PR y una regla por hallazgo        | Verificación        |
| 0151 | El documento de página, versión 1                         | F2 tarea 3          |
| 0152 | El generador de datos de referencia                       | F2 · 27             |
| 0153 | El plazo se comprueba con el reloj que lo cuenta          | Arreglo             |
| 0155 | Una sola barra entre la dirección y la ruta del servicio  | Arreglo             |
| 0156 | Una ruta no sube de carpeta, tampoco codificada           | Arreglo             |
| 0157 | El contrato de widget, su registro y su suite             | F2 · 4              |
| 0158 | En la cola llena, el plazo solo ataja un cuelgue          | Arreglo             |
| 0159 | Páginas guardadas: versiones, publicación y referencias   | F2 · 5              |
| 0160 | El motor de forma sobre resultados en caché               | F2 · 6              |
| 0161 | Componentes base en `@mixto/ui` y su catálogo vivo        | F2 · 25             |
| 0162 | La comparación de período y sus dos reglas de alineado    | F2 · 7              |
| 0163 | El documento rechaza las formas que el motor no aplica    | Arreglo             |
| 0164 | La función de formato única                               | F2 · 11             |
| 0165 | Las pruebas van sin caché de turbo                        | Arreglo             |
| 0166 | El visor de páginas y los widgets desde la instalación    | F2 · 9              |
| 0167 | Orígenes de un tope y prueba de las rutas sensibles       | Arreglo             |
| 0168 | Las pruebas que fallaban solas con la máquina cargada     | Arreglo             |
| 0169 | Las marcas de un eje de tiempo, en la zona del espacio    | Arreglo             |
| 0170 | El cuelgue se corta por aviso; la muerte se nombra        | Arreglo             |
| 0171 | Trenes de PR y mantenimiento congelado                    | Método              |
| 0172 | Los recorridos del visor no suponen dónde está la página  | Arreglo             |
| 0173 | Widgets de indicadores y molde para sumar un widget       | F2 · 12             |
| 0175 | Las formas corren en hilos aparte                         | Arreglo             |
| 0176 | La fecha que filtra el rango la dice el dataset           | Arreglo             |
| 0177 | Publicar corre el motor de forma sobre las columnas       | Arreglo             |
| 0178 | Las variables de la página: dirección y preferencia       | F2 · 10             |
| 0179 | El árbol C solo recibe las pruebas que main puede correr  | Arreglo             |
| 0180 | Crear el diario se decide por lo que quedó                | Arreglo             |
| 0181 | Las celdas de un lector no retienen su trozo              | Arreglo             |
| 0182 | El panel de estado ocupa la celda del widget              | Arreglo             |
| 0183 | La ruta de datos en lote                                  | F2 · 8              |
| 0184 | Lo que comparten los widgets, en `@mixto/widgets-kit`     | Arreglo             |
| 0185 | Las variables en la ruta de datos en lote                 | F2 · 8              |
| 0186 | El grosor de la chispa y las medidas de disposición       | Arreglo             |
| 0187 | Un solo lector de la hora de una zona, en core            | Arreglo             |
| 0188 | Las pruebas del hueco frenan la escritura de `pg_type`    | Arreglo             |
| 0189 | El motor de forma trabaja por columnas                    | Arreglo             |
| 0190 | `pnpm-lock.yaml` se cambia en paralelo y entra de a uno   | Orquestador         |
| 0191 | Los widgets de tablas: la tabla y la lista de ranking     | F2 · 13             |
| 0192 | Widgets de series: línea, barras y combinado              | F2 · 14             |
| 0193 | Widgets de composición y de relación                      | F2 · 15             |
| 0194 | Gráficos dentro de un widget                              | F2 14 y 15          |
| 0195 | Los eventos de un widget, los controles y la navegación   | F2 · 17             |
| 0197 | Los servidores de prueba del Mac son nativos              | -                   |
| 0198 | Rediseño de la página y sus widgets: una base nueva       | -                   |
| 0201 | El paso del reparto mira todo en una sola sentencia       | Arreglo             |
| 0202 | `activeWork()` del arnés de Postgres: solo el conector    | -                   |
| 0204 | Lo que dice la etiqueta de una marca                      | F2 · 15             |
| 0205 | El clic en un punto de un gráfico                         | F2 · 17             |
| 0206 | La compuerta guarda la salida de una prueba que cae       | Arreglo             |
| 0207 | Las pruebas gastan la CPU que necesita lo que prueban     | Parte               |
| 0208 | Contenido y estructura: el texto como bloques             | Tarea 18 F2         |
| 0209 | El indicador con viñeta y el número destacado con texto   | Tarea               |
| 0210 | El gráfico declarativo                                    | F2 · 16             |
| 0212 | Las imágenes de otro origen pasan por la app              | Arreglo             |
| 0213 | El tema de fábrica pasa a ser la base nueva               | -                   |
| 0214 | Las escalas de la base nueva                              | -                   |
| 0215 | La capa de gráficos sigue las reglas de la base           | -                   |
| 0216 | La lista de palabras prohibidas no viaja en el repo       | Publicar            |
| 0218 | Un texto nunca es la clave de un objeto común en gráficos | Arreglo             |
| 0219 | Venta en el exterior y más destinos de datos de prueba    | Parte F2 27         |
| 0221 | Archivos JSON como fuente                                 | F1b · 1             |
| 0222 | El sistema de diseño: valores de fábrica                  | Diseño              |
| 0223 | Cada columna dice su moneda o su unidad                   | El equipo, 26-dic   |
| 0224 | Marca decimal y orden de fechas de un archivo             | F1b                 |
| 0225 | Contrato del modelo de datos                              | F5a · 1             |
| 0226 | Las tablas grandes se resumen en la fuente                | F2 38               |
| 0227 | El esquema del modelo de datos en código                  | F5a · 1             |
| 0228 | Contrato del lenguaje de fórmulas                         | F3 · 23             |
| 0229 | El formato de números y fechas se elige, no se supone     | El equipo, 26-dic   |
| 0230 | El producto se llama Mixto Lab                            | Publicar            |
| 0231 | Lo que llega por la red se copia al llegar                | Arreglo             |
| 0232 | La zona horaria de un espacio va por su nombre            | Revisión            |
| 0233 | MySQL y compatibles: el conector y la solo lectura        | F1b · 2             |
| 0234 | Sin consultas con cuentas que llegan al servidor          | F1 · arreglo        |
| 0235 | Los recorridos toman puertos libres                       | Menores otro cambio |
| 0236 | El editor de páginas: documento, galería y vista previa   | Tarea 21 F2         |
| 0237 | El motor que calcula con el modelo de datos               | F5a · 2             |
| 0238 | Una carga antigua se sigue leyendo como se leyó           | Revisión            |
| 0239 | Guardar, publicar y verificar el modelo de datos          | F5a · 3             |
| 0240 | El armazón de las pantallas                               | El equipo, 26-dic   |
| 0241 | Buscar, filtrar y elegir en la tabla es de quien mira     | El equipo, 27-dic   |
| 0243 | La tabla resume lo que se ve y la página elige la celda   | El equipo, 27-dic   |
| 0244 | Crear o cambiar una conexión cuenta como probarla         | Arreglo             |
| 0245 | Sin borrar la sesión no hay salida                        | Arreglo             |
| 0246 | Los widgets preguntan al modelo                           | F5a · 6             |
| 0250 | El modelo de datos, versión 2: fórmulas y fecha de tasa   | F3 · 23             |
| 0251 | El motor calcula las medidas por fórmula                  | F3 · 23             |
| 0252 | Cambiar el nombre, duplicar y borrar una página           | F2 37               |
| 0253 | SQL Server: solo lectura por permisos y decimales exactos | F1b · 3             |
| 0254 | El acumulado dentro de una fórmula                        | F3 · 23             |
| 0255 | Comparar períodos en el modelo de datos                   | F5a · 4             |
| 0256 | El editor del modelo en pantalla                          | F5a · 5             |
| 0257 | Los cambios de una página: operaciones con su inversa     | F3 · 1              |
| 0258 | El contrato de herramienta de los agentes y su suite      | F2b · 1             |
| 0259 | Las llaves de los agentes: crear, vencer y revocar        | F2b · 2             |
| 0260 | El CI de GitHub, en verde y listo para un repo público    | -                   |
| 0261 | Los promedios y las razones se escriben cortos            | Formatos            |
| 0262 | La puerta de los agentes: un servidor MCP por HTTP        | F2b · 3             |
| 0263 | Los hilos de las pruebas parten ya compilados             | -                   |
| 0264 | Una cifra dice cuánto cambió, contra qué y cómo viene     | -                   |
| 0265 | Las cuentas sobre tablas grandes usan el índice de fecha  | F3 · 23             |
| 0266 | Las fórmulas en MySQL: una cuenta que no cabe falla       | F3 · 23             |
| 0267 | MariaDB resume las tablas grandes en la fuente            | F3 · 23             |
| 0268 | Las herramientas de descubrir                             | F2b · 5             |
| 0269 | Datasets guardados: una copia que cambia de una vez       | F4 · 3              |
| 0270 | Las fórmulas en MariaDB                                   | F3 · 23             |
| 0271 | Lo que un agente recibe de los datos                      | F2b · 6             |
| 0272 | Los modelos de datos leen las copias guardadas            | F5a · 7             |
| 0273 | Las clases de columna se marcan en la ficha del dataset   | F4 · 38             |
| 0274 | Una fórmula escrita en un widget                          | F3 · 23             |
| 0275 | Datasets que leen de otros datasets guardados             | F4 · 4              |
| 0276 | Un tema guardado recuerda su tema de fábrica              | -                   |
| 0277 | Ningún commit sale con un correo que no va                | Publicar            |
| 0278 | MongoDB se carga, y se llega por la puerta a la red       | F1b · 5             |
| 0279 | El catálogo de SQL Server pregunta por tabla              | F1b · 3             |
| 0280 | Un agente crea y cambia borradores de página              | F2b t7              |
| 0281 | El interruptor, los límites y la actividad de los agentes | F2b · 12            |
| 0282 | Sin orden pedido, un agente ve los grupos por clave       | -                   |
| 0283 | Comparar períodos dentro de una fórmula                   | F3 · 23             |
| 0284 | El editor de fórmulas                                     | F3 · 27             |
| 0285 | La cuenta de SQL Server tiene que ver sus permisos        | F1b · 3             |
| 0286 | Avisos de conexión sin cifrar y de que no se consulta     | F1b · 3             |
| 0287 | How many values each source accepts                       | F1b · 3             |
| 0288 | SQL Server summarizes in the source                       | F1b · 3             |
| 0289 | El modelo elige solo la tabla resumen                     | F5a · 7             |
| 0290 | Public text is written in English                         | Publicar            |
| 0291 | Formulas are computed in SQL Server                       | F1b · 3             |
| 0292 | Los controles y los filtros de la página, como la muestra | El equipo, 28-dic   |
| 0293 | The gateway asks which servers a name has                 | F1b · 5             |
| 0294 | An icon with `currentColor` is painted by the theme       | F1 · 6              |
| 0295 | An address field says what it accepts                     | Conectores          |
| 0296 | The published page looks like the approved sample         | El equipo, 28-dic   |
| 0297 | Comparing is one switch that names the year               | El equipo, 28-dic   |
| 0298 | Sharing a page copies its address                         | El equipo, 28-dic   |
| 0299 | Favorite pages are marks of each person                   | El equipo, 28-dic   |
| 0300 | The analyst on the screen: a first slice                  | El equipo, 28-dic   |
| 0301 | The tests run on several machines at once                 | El equipo, 29-dic   |
| 0302 | The content of a cell arrives                             | El equipo, 29-dic   |
| 0303 | A desktop app with everything inside                      | El equipo, 29-dic   |
| 0304 | A page with sample data                                   | El equipo, 29-dic   |
| 0305 | The whole app moves with one voice                        | El equipo, 29-dic   |

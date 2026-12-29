# 0253. SQL Server: solo lectura por permisos, y el controlador con un parche

Fecha: 2026-12-27. Tarea 3 de F1b. Estado: **propuesta**. Que el conector solo
trabaje con cuentas que no puedan escribir lo decidió la coordinación el 27-dic; el equipo no lo ha
aprobado.

## Qué se pide

Un conector de SQL Server y compatibles que pase la suite contra un servidor de verdad, y que diga
con claridad qué garantiza el solo lectura.

## Decisiones

1. **La garantía son los permisos de la cuenta.** SQL Server no tiene una sesión ni una transacción
   de solo lectura (sus notas de cumplimiento del estándar dicen que se hace con permisos). Por eso
   el conector no declara `read_only_session`, y **con una cuenta que pueda escribir no corre
   ninguna consulta** (propuesta): falla al abrir, con las órdenes para crear una cuenta que solo
   lea. La prueba de conexión sigue pasando con ella y avisa que puede escribir, como pide la
   suite. Se cambia quitando una línea de `session.ts`.
2. **Qué cuenta como poder escribir.** Todo permiso que no sea claramente de lectura, en el
   servidor y en cada base a la que la cuenta entra, también `master`, `msdb`, `model` y `tempdb`
   (desde un procedimiento en `msdb` se escribía en la base de la conexión): escribir o alterar una
   tabla, vista o columna, pedir números a una secuencia, sacar de una cola, ejecutar un
   procedimiento (puede escribir lo que la cuenta no puede), leer archivos del servidor, suplantar a
   otra cuenta, alterar un rol o tomar un esquema. Ejecutar una función de T-SQL no cuenta, porque
   no puede cambiar nada guardado; tampoco lo que el servidor da a todos (`public`) sobre lo que él
   mismo trae. **Ser dueña de algo también cuenta**, porque se puede borrar o cambiar sin que quede
   anotado como permiso: una tabla, vista, función o sinónimo; un tipo, un certificado, una clave,
   algo de mensajería o de búsqueda; un rol, un punto de entrada, una base o un esquema, aunque esté
   vacío. La excepción es un esquema de los que vienen con la base (los de los roles fijos y
   `guest`) mientras no tenga nada: no se puede borrar y es fácil marcarlo sin querer. Se probó que
   una cuenta dueña de un esquema cuyas tablas tienen otra dueña escribía en ellas.
   También la credencial de la base y los avisos de eventos (de la base y del servidor) que la
   cuenta creó cuando podía más: los encontró la tercera revisión. **Una prueba compara las listas
   del conector (`owned.ts`) con las vistas del servidor que anotan dueña**; las que se dejan fuera
   van ahí con su razón, así que una versión nueva del servidor la hace caer en vez de dejar pasar
   una cuenta. **Se supone** que la dueña se anota en una columna `principal_id` o con `owner` en el
   nombre. Ensamblados, bibliotecas y lenguajes externos, catálogos de texto completo y grupos de
   disponibilidad se preguntan pero no se probaron (el servidor de prueba no los deja armar); el
   punto de entrada se probó a mano, porque solo cabe uno de esa clase por servidor.
   **Una cuenta a la que se le esconde algo de esto tampoco se usa**
   ([ADR 0285](0285-la-cuenta-de-sql-server-tiene-que-ver-sus-permisos.md)).
   **El aviso dice qué se encontró, dónde y cómo se arregla.** Lo que es de la cuenta se pasa a otra
   dueña con las órdenes que trae (cada una probada: después la cuenta entra); lo que no admite
   cambiar de dueña, o un permiso de escribir, pide una cuenta nueva. Las cuentas hechas con
   `sp_adduser` o `sp_grantdbaccess` quedan dueñas de un esquema vacío y el aviso lo nombra.
3. **Redes que no dependen de la cuenta.** El dialecto declara `statementSeparator: optional` (dos
   sentencias no necesitan punto y coma), cada consulta corre en una transacción que se deshace, y
   el conector rechaza `openquery`, `openrowset`, `opendatasource` y las funciones que leen archivos
   de registro: abren otra conexión o leen el servidor desde un `select`.
4. **El controlador es `tedious` 20.6.0 (MIT) con un parche** (`patches/`). Entrega `decimal`,
   `numeric`, `money` y `smallmoney` como número de la máquina, que guarda unas 15 cifras: un monto
   grande llegaría cambiado, sin aviso. El parche los entrega como texto exacto. Si cambia la
   versión, `pnpm install` falla por el parche sin usar, y `tds.test.ts` falla si no está
   puesto; además el conector rechaza un número exacto que llegue como número.
5. **La red.** El conector no abre sockets: al controlador se le da cómo llegar, y cada servidor al
   que quiera entrar (también si un servicio lo redirige) pasa por `context.network.endpoint`.
6. **Todavía no resume en la base** (`grouping`): va en una tarea aparte, como en MySQL.
7. **El examen de la cuenta no recorre los objetos de la base.** Lee los permisos concedidos y los
   roles, y pregunta por los dueños en el catálogo, en sentencias separadas (juntas, el servidor
   recorría todo). Medido el 28-dic contra SQL Server 2022, examen completo de una cuenta que solo
   lee, con tablas de una columna: antes 0,12 s con 1 tabla, 0,28 s con 4.000, 0,66 s con 12.000 y
   1,5 s con 36.000, en cada consulta; ahora entre 0,06 y 0,08 s en las cuatro, y abrir la sesión
   unos 0,09 s. Lo que crecía eran dos preguntas: la de dueña y la de los permisos concedidos, que
   unía con los objetos. Solo una cuenta en un rol fijo que escribe recorre objeto por objeto. No se
   guarda el resultado: un permiso dado después se ve en la consulta siguiente. **El catálogo sí
   crece:** unos 8 s con 12.000 tablas de 50 columnas ([ADR 0279](0279-el-catalogo-de-sql-server-pregunta-por-tabla.md)).
8. **Servidores enlazados: no se consulta, salvo que quien administra la conexión lo permita**
   (decidido por Claude el 27-dic, con la coordinación). Un enlace puede llevar a la cuenta, con otra
   clave, a escribir en otro servidor, y la cuenta no ve el enlace por defecto, así que no hay cómo
   saberlo. Si el servidor tiene algún enlace con acceso a datos o a procedimientos, la opción
   «Usar aunque el servidor tenga enlaces a otros servidores», apagada al inicio, decide. La cambia
   quien ya puede administrar la conexión (`connection.manage`). Un servidor con réplica cuenta como
   enlazado.
9. **Un error pasajero no hace fallar la apertura.** Mientras alguien crea o borra cuentas y bases,
   el servidor puede elegir el examen como víctima de un interbloqueo (1205). Como el examen y el
   catálogo solo leen, se repiten hasta que contestan o se cumple el plazo.
10. **El idioma, el primer día de la semana y el orden de la fecha son los de la cuenta.** El
    controlador fijaba inglés, domingo y mes-día-año.
11. **El plazo y cancelar cortan al momento**, aunque quien lee no pida más filas. El plazo también lo cuenta el
    servidor cuando la consulta espera un candado; dé la hora quien la dé primero, sale como plazo vencido.

## El parche del controlador

- **Archivo:** `patches/tedious@20.6.0.patch`, declarado en `pnpm-workspace.yaml`. Vale solo para
  `tedious` **20.6.0**, fijada así en el `package.json` de `source-kit`.
- **Dónde vive:** `tedious` la declara solo `@mixto/source-kit`, que la entrega por
  `@mixto/source-kit/tds`, y el conector la pide ahí (**propuesta**). El parche vale para todo el
  repositorio: si solo el conector pidiera la librería, borrar su carpeta lo dejaría sin usar y
  `pnpm install` fallaría (ADR 0095). Se descartó `allowUnusedPatches`: dejaría caer en silencio los
  parches de seguridad de otras librerías (ADR 0218). La prueba del parche está en
  `packages/source-kit/src/tds.test.ts`.
- **Qué cambia:** un archivo, `lib/value-parser.js`: las tres funciones que leen `decimal`,
  `numeric`, `money` y `smallmoney` arman el texto exacto desde los bytes, con enteros sin límite.
  Lo mismo vale dentro de un `sql_variant`.
- **Cuándo se puede quitar:** cuando una versión de `tedious` entregue esos cuatro tipos como texto
  exacto, por defecto o con una opción. Hoy no la hay (lo piden en su repositorio, incidencias 163 y
  1675). Al subir de versión: quitar el parche y correr `tds.test.ts`; si pasa, se va; si no, se
  rehace para la versión nueva.
- **Si se olvida:** `pnpm install` falla porque el parche queda sin usar, y si no, falla
  `tds.test.ts`. En marcha, el conector rechaza un número exacto que no llegue como texto.

## Dependencias (revisión S4)

`tedious` 20.6.0 es MIT y trae 69 paquetes (unos 65 MB), con licencias MIT, BSD-3-Clause,
Apache-2.0, ISC y 0BSD. La mayoría es de la entrada con directorio en la nube (`@azure/identity`),
que el conector no usa. La auditoría quedó sin avisos altos.

## Lo que se supone, y qué pasa si falla

- **La revisión de permisos ve todo lo que escribe.** Si una forma de escribir se le escapa, queda el
  filtro de solo lectura del motor y la transacción que se deshace (que un `COMMIT` dentro de la
  consulta deja sin efecto). Las pruebas propias cubren las formas de arriba; no cubren una función
  o un ensamblado hecho en .NET con acceso al exterior, ni permisos heredados de un grupo de
  Windows, ni un permiso que alguien haya dado a todos (`public`) sobre un procedimiento del propio
  servidor (esos no se distinguen de los que trae).
- **Con la opción de los enlaces encendida**, quien la encendió responde de que ningún enlace deja
  escribir: el conector no lo puede comprobar.
- **El parche calza con la versión fija del controlador.** Si no, el armado falla: no entrega
  números cambiados.

## Probado contra un servidor

SQL Server 2022 (16.0.4335.5, edición de desarrollo), imagen
`mcr.microsoft.com/mssql/server:2022-CU28-GDR1-ubuntu-22.04`. El equipo aceptó su licencia para probar
el 27-dic. La suite de conformidad, las pruebas propias, el cifrado y la imagen del producto.

La base de la suite usa una intercalación UTF-8: en una con página de códigos, un texto escrito en
la consulta sin `N` pierde las letras que no caben, que es cómo lee el servidor y no cómo se escapa.
Los parámetros llegan enteros en cualquier base, y las pruebas propias lo comprueban.

La revisión en frío del 27-dic encontró los puntos 7 a 11 y la parte de las bases del sistema y los
roles del servidor del punto 2; cada uno tiene su prueba.

## Sin probar

- Servicios administrados en la nube, y la imagen en un Mac con chip de Apple (corre emulada).

## Límites conocidos

- Un texto comparado con una columna `varchar` se manda como `nvarchar`: el servidor convierte la
  columna y puede no usar su índice.
- Una cuenta que ve las tablas pero no puede leer ninguna, y una base sin tablas, dan el mismo error
  en la prueba: el servidor no muestra lo que la cuenta no puede tocar.
- Los números de un parámetro caben en `decimal(38,18)`: con más cifras o decimales se rechaza.

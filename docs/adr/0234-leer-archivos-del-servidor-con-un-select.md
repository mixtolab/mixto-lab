# 0234. Una cuenta que llega a los archivos del servidor no consulta

Fecha: 2026-12-27. Estado: construida y revisada. Arreglo de seguridad del conector de
Postgres (F1 tarea 5). Lo marcado como propuesta no lo aprobó el equipo.

## El problema

La sesión de solo lectura impide escribir en las tablas, no llegar al servidor. Comprobado contra
Postgres 16, dentro de `begin read only` y con el filtro de solo lectura del motor dejando pasar
el texto:

- Con una cuenta superusuaria, un `select` lee cualquier archivo (`pg_read_file`,
  `pg_read_binary_file`), lista carpetas (`pg_ls_dir`, `pg_stat_file`) y escribe archivos
  (`lo_export`). Con la extensión `dblink` abre otra conexión, y por ella ejecuta programas
  (`copy … to program`).
- El nombre de la función se esconde: `U&"pg\005Fread\005Ffile"`, o armado mientras corre
  (`query_to_xml('select pg_' || 'read_file(…)')`, `ts_stat`), también desde un parámetro.
- Una cuenta que no es superusuaria pero es miembro de una, sin heredar, sube de rol en la misma
  consulta (`set_config('role', …)`).
- Con una cuenta corriente, el servidor niega todo lo anterior, también a través de una vista. Lo
  único que queda abierto es `dblink`, si está instalado.

MySQL se cerró prohibiendo el nombre `LOAD_FILE` (ADR 0233). Aquí ese criterio solo no alcanza,
porque el nombre se puede esconder.

## Decisión

Dos capas. La primera es la que garantiza.

**1. En el conector: con una cuenta que llega al servidor no corre ninguna consulta**
(propuesta: la decidió el hilo coordinador, no el equipo). Es `server-access.ts`. Cuenta que, con su
rol o con cualquiera que pueda asumir (`SET`; antes de la 16, del que sea miembro):

- es superusuaria;
- puede usar `pg_read_server_files`, `pg_write_server_files` o `pg_execute_server_program`;
- puede ejecutar `pg_read_file`, `pg_read_binary_file`, `lo_import`, `lo_export`,
  `pg_file_write`, `pg_file_unlink` (los dos de `adminpack`, hasta la 16) o `dblink_connect_u`,
  porque alguien le dio ese permiso.

Se pregunta en cada transacción, en el mismo pedido que la abre, así que un permiso dado con la
sesión abierta cuenta desde la consulta siguiente. Vale para ejecutar y para estimar. La prueba de
la conexión falla en el paso de lectura. Si la respuesta no es un "no" claro, se rechaza.

No cuentan los roles de administración y de monitoreo que no llegan a los archivos (`createrole`,
`createdb`, `pg_monitor`, `pg_read_all_data`, `pg_signal_backend`), ni un rol dado sin permiso
para usarlo ni asumirlo. Así es la cuenta principal de un servicio gestionado (RDS, Cloud SQL),
que no es superusuaria. Se probó con una cuenta armada igual, **no con un servicio de verdad**. Si
alguno diera a su administradora uno de los permisos de arriba, se rechazaría: no se pierde nada,
se usa una cuenta de solo lectura.

**2. En el analizador: el filtro de solo lectura rechaza los nombres** (`SERVER_ACCESS_NAMES`),
en el texto entero y sin importar mayúsculas: las funciones que leen o listan archivos, `dblink`,
las que corren un texto como consulta (`query_to_xml` y parientes, `ts_stat`, `ts_rewrite`) y los
nombres escritos con códigos (`U&"…"`). Sirve para lo que una cuenta corriente sí puede: `dblink`
y, con `pg_monitor`, listar las carpetas de registros. Vale para toda fuente, porque son nombres
que no se usan para otra cosa. Cuesta que una columna o un texto que se llame exactamente así se
rechace.

## Qué ve la persona

Un error con **ayuda**: en palabras simples, qué pasa, y las órdenes para crear una cuenta de solo
lectura en esa base. Se ve al probar la conexión (nueva o guardada), en lugar del texto general
del error, y al ejecutar en el editor de datasets. Quien solo mira una página recibe, como antes,
que la cuenta no puede leer y que avise a quien administra.

Para eso `SourceError` gana un campo optativo, `help` (texto en cada idioma y órdenes para
copiar). Es un cambio al contrato del conector (ADR 0022), aprobado por el equipo el 27-dic-2026. Es
solo un agregado: ningún conector tiene que cambiar.

## Lo que deja de funcionar

Una conexión guardada con `postgres` u otra superusuaria deja de consultar hasta que se cambie la
cuenta. El catálogo se sigue viendo. No se toca nada guardado.

## Lo que sigue abierto

- **`dblink` con una cuenta corriente.** Si la extensión está instalada, el servidor la deja usar
  a cualquiera. El filtro rechaza el nombre, y una función de otra extensión que corra un texto
  (`crosstab`, `connectby`) lo puede esconder. No se rechazan porque sirven para tablas cruzadas.
  Se cierra quitando el permiso en la base.
- **Lo que creó quien administra.** Una función `security definer` de una superusuaria, o una
  tabla externa sobre un archivo (`file_fdw`), entregan lo que su autor puso ahí a quien tenga
  permiso de usarlas. Es un permiso dado a propósito.
- **Otras fuentes compatibles con Postgres** que no tengan `pg_has_role` harían fallar la
  consulta. No hay ningún conector así hoy.

## Cambios de la revisión

- **Una función propia con un nombre de la lista rechazaba a todas las cuentas.** Se buscaba por
  nombre en cualquier esquema: una `lo_export` de la aplicación en el esquema `public` dejaba la
  conexión sin consultar con cualquier cuenta. Ahora las funciones de la base se miran solo en
  `pg_catalog`, y `dblink_connect_u` se reconoce por su biblioteca.
- **Con el permiso sobre `pg_file_write` de `adminpack` la cuenta pasaba** y escribía archivos en
  la carpeta de datos, también dentro de `begin read only`. Se suman `pg_file_write` y
  `pg_file_unlink`. No se suma `pg_file_rename`: `adminpack` deja una de sus formas abierta a
  todos, y rechazaría a cualquiera.

## Para las tareas que siguen

- Un conector nuevo sobre un motor SQL: mira qué puede una cuenta administradora desde un
  `select`, y si el nombre se puede esconder, rechaza la cuenta y no solo el nombre.
- Las pruebas que consultan por el conector no usan la cuenta que administra el servidor de
  prueba: `createReaderAccount` (`@mixto/connector-postgres/testing`).
- Los recorridos piden un permiso más a su usuario (ADR 0071): dar `pg_read_server_files`.

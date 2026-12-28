# Conector de SQL Server

Lee tablas y vistas de SQL Server y compatibles. Decisiones en el
[ADR 0253](../../docs/adr/0253-sql-server-solo-lectura-y-decimales.md).

## La cuenta tiene que ser de solo lectura

SQL Server no tiene una sesión de solo lectura. Con una cuenta que pueda escribir no corre ninguna
consulta. También cuenta como poder escribir suplantar a otra cuenta, alterar un rol, tomar un
esquema o ser dueña de algo (una tabla, una función, un tipo, un certificado, un esquema aunque esté
vacío), en cualquier base, también las del sistema. Una cuenta que sirve (con una clave propia: el
servidor rechaza la de ejemplo):

```sql
create login mixto_reader with password = '<new-password>';
use [mi_base];
create user mixto_reader for login mixto_reader;
alter role db_datareader add member mixto_reader;
```

## Servidores enlazados

Si el servidor tiene enlaces a otros servidores, no se consulta: un enlace puede llevar a la cuenta,
con otra clave, a escribir allá, y la cuenta no los ve todos. Quien administra la conexión puede
encender «Usar aunque el servidor tenga enlaces a otros servidores» si sabe que ninguno deja
escribir.

## Probar

Contra un SQL Server de verdad, con una cuenta que pueda crear bases y entradas:

```sh
TEST_SQLSERVER_URL=sqlserver://sa:clave@localhost:1433 pnpm --filter @mixto/connector-sqlserver test
```

Una prueba crea un servidor enlazado mientras corre y lo borra al terminar.

Levantar la imagen `mcr.microsoft.com/mssql/server` pide aceptar la licencia de Microsoft
(`ACCEPT_EULA=Y`). La edición de desarrollo es gratis y solo sirve para probar y desarrollar.

## Límites

- Todavía no resume en la base una tabla que no cabe.
- Un texto escrito en la consulta sin `N` (`'…'`) lo lee el servidor con la página de códigos de la
  base: las letras que no caben se pierden. Con `N'…'` llegan enteras.
- A una instancia con nombre se entra por su puerto.
- El idioma, el primer día de la semana y el orden de la fecha de una consulta son los que la cuenta
  tiene en el servidor.
- No entra con cuentas de Windows ni del directorio en la nube: solo usuario y contraseña de SQL Server.

# 0285. La cuenta de SQL Server tiene que ver sus permisos para usarse

Fecha: 2026-12-28. Estado: aceptada por el equipo el 28-dic-2026. F1b tarea 3, pendientes. Completa el
punto 2 del [ADR 0253](0253-sql-server-solo-lectura-y-decimales.md).

## Contexto

Con una cuenta que puede escribir no corre ninguna consulta. Para saberlo, el conector lee los permisos y
las dueñas en el catálogo del servidor. Pero quien administra puede negarle a una cuenta ver eso, y
entonces el servidor contesta como si no hubiera nada. El examen no encontraba nada y daba por buena una
cuenta que escribía.

## Decisión

**Si no se puede comprobar que la cuenta solo lee, no se consulta con ella.** El examen pregunta, además
de por lo que escribe, si alcanza a verlo todo. No lo ve en tres casos:

1. **No ve su propia ficha, o la de uno de sus roles**, en la base o en el servidor. Las identidades de la
   sesión (`sys.user_token`, `sys.login_token`) se ven siempre; cuando se niega ver los permisos, la ficha
   desaparece con ellos.
2. **Se le negó ver una cosa** (`VIEW DEFINITION` o `CONTROL` sobre un esquema, una tabla, un tipo, un
   rol). Esa negación sí se ve; la cosa no, así que no se sabe si es suya.
3. **No ve las otras bases del servidor** (le falta `VIEW ANY DATABASE`). Puede entrar a una y escribir en
   ella sin que aparezca en la lista.

Si en lo que sí ve ya hay algo que escribe, el aviso dice eso. Si no, dice qué no alcanza a ver y cómo se
arregla.

**Se dice en los tres lugares donde se nota**, con las mismas órdenes:

- Al consultar, y al leer la lista de tablas. Esa pantalla mostraba solo un mensaje general; ahora muestra
  lo que diga el conector, sea cual sea, porque solo la ve quien administra la conexión.
- En la prueba de conexión: la revisión de escritura se salta y dice por qué, como ya hacen las planillas
  (ADR 0095). Si a la cuenta no se le deja ver ninguna tabla, lo dice en el paso de leer, en vez de «no
  puede leer ninguna».

## Lo medido

SQL Server 2019 (última imagen) y 2022 (CU28), con datos inventados. Se cruzaron trece maneras de escribir
con las maneras de negar, y en cada una la misma cuenta intentó escribir:

| Versión | Combinaciones que se pudieron armar | Escribían y se aceptaban, antes | Ahora |
| ------- | ----------------------------------- | ------------------------------- | ----- |
| 2019    | 238                                 | 32                              | 0     |
| 2022    | 266                                 | 46                              | 0     |

En una base de 4.000 tablas, el examen sigue tardando menos de 0,1 s.

## Qué cuentas dejan de aceptarse

Algunas solo leen, pero no hay cómo comprobarlo:

- Las que tienen negado ver definiciones o ver la seguridad. Con lo primero el catálogo ya les salía vacío.
- Las de un servidor donde se quitó a todos ver las otras bases. El aviso trae la orden que lo arregla
  (`grant view any database`), que no da acceso a ninguna base.
- Las que viven solo dentro de una base, sin entrada en el servidor. No ven las otras bases ni se les puede
  dar permiso, y se midió que entran a una abierta a invitados y escriben ahí. Hay que usar una cuenta con
  entrada en el servidor. No cambia nada en el servicio administrado de una sola base, que no tiene
  permisos de servidor.

**Qué ve quien ya tenía esa conexión en uso.** La conexión queda guardada, sin cambios, y la lista de tablas
ya leída sigue ahí. Cada consulta nueva falla: en una página, el widget dice que la cuenta de la conexión no
puede leer esos datos y que se lo pidan a quien la administra. Quien la administra ve el aviso completo en el
editor de datasets, al volver a leer la lista de tablas y en la prueba de la conexión.

**Cómo se arregla.** Quitar la negación, dar la orden del aviso o poner en la conexión una cuenta nueva que
solo lea. La consulta siguiente ya funciona: el examen se hace cada vez que se abre una sesión y no se guarda.

## Lo que se supone, y qué pasa si falla

- **Cuando el servidor esconde los permisos de alguien, esconde también su ficha.** Se cumplió en todas las
  combinaciones, en las dos versiones. Si una versión nueva escondiera solo los permisos, una cuenta que
  escribe volvería a pasar; las pruebas contra el servidor lo mostrarían al cambiar de imagen. Quedan las
  otras redes del ADR 0253: el filtro de solo lectura y la transacción que se deshace.

## Alternativas

- **Preguntar permiso por permiso con las funciones del servidor**, que contestan aunque las filas no se
  vean. Descartada: hay que nombrar cada cosa, y las cosas también se esconden.
- **Avisar y consultar igual.** Descartada: es dar por buena una cuenta sin saberlo.

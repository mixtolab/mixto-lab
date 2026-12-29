# 0286. La pantalla avisa cuando una conexión va sin cifrar y cuando no se va a consultar

Fecha: 2026-12-28. Estado: aprobada. El equipo aprobó el 28-dic-2026 los dos datos del contrato y, en una segunda
vez, lo que se agregó al construirlos: lo que la suite pide a todo conector, el caso de no poder comprobar la cuenta, el
aviso al probar y las dos revisiones de lo declarado. F1b tarea 3, pendientes. Completa el [ADR 0022](0022-contrato-del-conector.md).

## Contexto

- Con una cuenta de SQL Server que puede escribir no corre ninguna consulta (ADR 0253). La prueba de
  conexión salía en verde y solo recomendaba usar otra: la persona guardaba la conexión y todo fallaba después.
- «No cifrar» se podía elegir con una base en otra máquina sin que la pantalla dijera qué significa.

La pantalla no conoce a ningún conector, así que los dos avisos tienen que salir de lo que el conector declara.

## Decisión

**Dos datos opcionales en el manifiesto.** Un conector que no los declara sigue igual, así que la versión del
contrato no cambia.

1. `requiresReadOnlyCredential: true`: el conector no lee ni consulta con una credencial que puede escribir,
   ni con una que no pudo comprobar. Lo declara SQL Server. No va junto con `read_only_session`, que promete lo
   contrario: consultar sin escribir aunque la credencial pueda.
2. `unencrypted: true` en una opción de una lista: con ella nada va cifrado. La declaran PostgreSQL, MySQL, MariaDB,
   SQL Server y MongoDB en «No cifrar». Solo vale en los datos de la conexión.

**Qué se ve.**

- Si la prueba pasa pero con esa credencial no se va a consultar, el resultado lo dice arriba, en rojo, y abajo
  explica por qué: puede escribir, o no se pudo comprobar. La conexión queda anotada como que falló, también en la
  lista y en la auditoría: llegar a la fuente no basta. Lo decide el servidor, que conoce el manifiesto
  (`refusesQueries`), y lo manda en el informe como `queriesRefused`.
- Al elegir la opción sin cifrar aparece un aviso debajo. Se puede elegir igual.

**El aviso de cifrado no mira el servidor escrito.** Dice «si el servidor está en otra máquina». Una dirección
local puede ser un túnel hacia otra parte y un nombre puede ser esta misma máquina: adivinarlo callaría el aviso
justo cuando hace falta.

**La suite de conformidad comprueba lo declarado.** Con las cuentas de prueba que escriben, quien lo declara tiene
que rechazar la lectura por falta de permiso, y quien no lo declara tiene que poder leer. Así ningún conector
deja de consultar sin que la pantalla lo diga. Va dentro de `connection_test`.

## Lo que se supone, y qué pasa si falla

- **Que cada conector marca su opción sin cifrar.** Si uno no lo hace, falta el aviso y nada más: la conexión se
  comporta igual. Una prueba de la app busca, entre los conectores instalados, opciones cuyo nombre diga que no
  se cifra y exige que estén marcadas.

## Alternativas

- **Que falle la prueba entera.** Descartada: los pasos sí pasaron, y sin ellos no se sabe que la dirección y la
  contraseña están bien.
- **Que el conector escriba el aviso.** Descartada: cada uno diría lo mismo con otras palabras.

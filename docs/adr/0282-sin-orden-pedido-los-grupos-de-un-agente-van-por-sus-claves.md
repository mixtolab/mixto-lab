# 0282. Sin orden pedido, un agente ve los grupos por clave

Fecha: 2026-12-28. Estado: propuesta, sin revisar. Cambia un supuesto del
[ADR 0271](0271-lo-que-un-agente-recibe-de-los-datos.md).

## Contexto

Con «Solo cifras resumidas», un agente recibe grupos y cifras, nunca filas. Si no pedía orden, los grupos
salían como los entregaba la consulta del dataset. Si quien la escribió ordenó por un valor, ese orden se
veía: agrupando por zona sin pedir ninguna cifra del monto, las zonas salían ordenadas por su monto, y así se
sabía entre cuáles caía el único monto de una zona, que como cifra no se entrega. El ADR 0271 lo dejaba
aceptado, salvo un arreglo a medias: el grupo con una cifra en nulo iba al final.

## Decisión

- **Con un mínimo de filas (`ShapeMinimum`) y sin `sort`, el motor de forma ordena los grupos por sus claves,
  de menor a mayor**, igual que cuando desempata un orden pedido: el nulo al final y el texto con el idioma del
  espacio. Es lo mismo que pedir ese orden. El tope corta sobre ese orden.
- **La fuente hace lo mismo** cuando los grupos no caben (ADR 0226): no pide el orden de llegada y ordena por
  las claves que ordena igual que el motor. Desde la primera clave de texto, entrega todos los empatados y
  termina el motor. Si la primera clave es de texto y los grupos no caben, responde que no puede
  (`order_not_in_source`), como con un orden pedido por texto.
- **Se quita el arreglo a medias.** Ordenado por las claves, el grupo con una cifra en nulo ya no dice nada por
  su lugar, así que no hace falta llevarlo al final. La consulta de la fuente deja de marcarlo (`w`), y el motor
  de la fuente no acepta un mínimo con orden de llegada: sería un error de quien llama.
- Sin mínimo nada cambia: una página, o un agente que recibe filas, sigue viendo los grupos como los entrega la
  consulta.

## Lo que se supone, y qué pasa si falla

- **Las claves sí se pueden ver**: son las que salen en la respuesta. Ordenarlas no dice nada nuevo.
- **Un agente que quería el orden de la consulta** tiene que pedirlo con `sort`. Lo que pierde es justo lo que
  podía delatar el valor.
- **Agrupar por un texto, sin orden y con más grupos que los que caben**, deja de responderse en la fuente.
  Antes salían los primeros en llegar. Se responde pidiendo un orden por una cifra o filtrando. Falla cerrado.

## Pruebas

- Motor de forma: tres espacios iguales salvo por dónde cae el único valor de un grupo dan la misma respuesta, y
  el tope toma los de menor clave aunque las filas lleguen al revés.
- Postgres, con la consulta del dataset ordenada por el valor: tres gemelos dan lo mismo, con tope y sin él,
  agrupando por número y texto o solo por texto, resuma el motor o la fuente.
- MySQL y MariaDB: las formas al azar con mínimo siguen dando lo mismo que el motor, o dicen que no pueden.

## Alternativas descartadas

- **Dejarlo aceptado**, como decía el ADR 0271. Es una fuga que se cierra sin costo para quien pide bien.
- **Ordenar por un número que no dependa de los datos**, como un orden al azar fijo. Cambiaría entre
  instalaciones y no sirve a quien lee la respuesta.
- **Seguir llevando al final el grupo con una cifra en nulo, además de ordenar por las claves.** No esconde nada
  más y obliga a la fuente a repetir la marca.

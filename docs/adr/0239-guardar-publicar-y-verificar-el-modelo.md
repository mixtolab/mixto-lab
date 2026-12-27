# 0239. Guardar, publicar y verificar el modelo de datos

Fecha: 2026-12-27. Estado: propuesto. Construye F5a tarea 3 sobre el contrato del ADR 0225. Lo
marcado como **propuesta** no estaba pedido.

## Contexto

El plan pide métricas con nombre que se creen, se versionen, se verifiquen y puedan volver a una
versión anterior. El contrato del modelo ya dice que las medidas viven en el documento `data-model` y
que este tiene versiones publicadas que no cambian, como un dataset.

## Decisión

1. **Una métrica es una medida del modelo.** No hay tabla aparte: se versiona con el modelo. Se puede
   devolver el modelo entero (publicar una versión anterior, anotado como vuelta atrás) o una sola
   medida (se copia de una versión vieja al borrador). El historial de una medida son las versiones en
   que cambió lo que calcula.
2. **Borrador por persona y versiones que no cambian** (`data_model`, `data_model_version`,
   `data_model_draft`), igual que los datasets. El borrador tiene que ser un modelo bien armado; lo
   que no calza con los datasets publicados se avisa y solo impide guardar la versión. Un dataset
   que no es de este espacio no entra al borrador; uno que ya estaba y se borró después se queda y se
   avisa, para no dejar el borrador sin poder guardarse.
3. **Quién puede.** Ver y editar pide `query.edit` en cada dataset del modelo. Publicar y borrar piden
   además acceso completo a las conexiones de esos datasets, los de la versión nueva y los de la
   publicada. Cambiar qué dataset queda abierto para qué atributo (`openTables`) pide
   `data_access.manage` y queda en la auditoría; se comparan la tabla y su dataset, porque cambiar
   cualquiera de los dos abre otra cosa (una segunda tabla del mismo dataset, sin las relaciones
   que lo limitan, mostraría filas de más).
4. **Un dataset que filtra por quien pregunta** (`{{user.…}}`) no entra a un modelo. Se revisa al
   guardar y al publicar, leyendo su consulta publicada; si no se puede leer, se rechaza. Como el
   dataset puede publicarse de nuevo después, quien ejecute la pregunta tiene que revisarlo otra vez.
5. **Verificar** pide un permiso nuevo, `content.verify`, que tienen propietario y administrador
   (**propuesta**, la misma que el plan de F4 pone por defecto), y acceso completo: quien dice que la
   cifra está bien tiene que poder verla entera. Se verifica una medida de la versión publicada, y
   necesita descripción. Quien verifica manda la versión del modelo, las de los datasets y los
   ajustes del espacio que tiene a la vista: si algo cambió entretanto, se rechaza.
6. **La marca se cae sola.** Se guarda qué versión del modelo se miró, qué versión publicada tenía
   cada dataset y los ajustes del espacio que pueden cambiar la cifra: la zona horaria y el primer
   día de la semana (los reciben las consultas de los datasets) y, si la medida puede ser un monto,
   la moneda (es la del monto que no dice la suya). El idioma y los formatos solo cambian cómo se
   ordena y se muestra. Una marca sin esos ajustes anotados (anterior a la migración 0044) queda
   por revisar. Al leer se compara con lo de hoy: la medida, las tablas que alcanza por las
   relaciones, esas relaciones, el calendario, las tasas si no es un conteo (puede tomar la moneda
   de su columna sin que el modelo la diga), el tiempo y las tablas abiertas. Si algo cambió, queda «por revisar»; si se vuelve a la versión verificada, vale otra vez.
   Comparar documentos ya convertidos hace que un cambio de versión de esquema no la tumbe solo.

## Consecuencias

- La comparación es amplia a propósito: cambiar la etiqueta de una tabla alcanzada, o la zona del
  espacio aunque ninguna consulta la use, deja la marca por revisar. Es preferible a una marca
  puesta sobre algo que cambió.
- Las fórmulas entraron con la versión 2 del documento ([ADR 0250](0250-el-modelo-de-datos-version-2.md)).
  Lo guardado en la versión 1 se convierte al leer. Una medida por fórmula depende también de las medidas
  que usa: su marca cae y su historial suma una versión cuando cambia cualquiera de ellas.
- Falta la ruta que responde preguntas sobre el modelo publicado: es el paso siguiente, antes de que
  un widget lo use (tarea 6). El editor es la tarea 5.
- El dueño de cada cosa verificada y el estado «obsoleto» llegan con F4 tarea 21.

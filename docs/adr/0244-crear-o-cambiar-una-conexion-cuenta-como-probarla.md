# 0244. Crear o cambiar una conexión cuenta en el límite de pruebas

Fecha: 2026-12-27. Estado: construida y revisada. Arreglo (mantenimiento de F1;
ES-07 de la [lista de control](../seguridad/lista-de-control.md)). Toca rutas sensibles:
`apps/web/src/server/auth/rate-limit.ts`, `apps/web/src/server/connection-test-limit.ts` y
`apps/web/src/server/connections.ts`. Lo marcado como propuesta no lo aprobó el equipo.

## El problema

El [ADR 0125](0125-limite-de-peticiones-oidc-y-pruebas-de-conexion.md) puso tope a "Probar
conexión", pero la app abre la red hacia una fuente también por el catálogo, las cargas y las
consultas, con lo que esté guardado. Quien administra conexiones podía cambiar la clave de una
conexión guardada y abrir su catálogo tantas veces como quisiera, o crear una conexión por destino
y abrirla: adivinar una clave o sondear destinos sin ningún tope.

## Decisión

**El límite se cobra al escribir a dónde o con qué clave se conecta, no en cada camino que abre
la fuente** (propuesta: otro cambio hablaba de contar las aperturas). Para probar otra clave u otro
destino hay que escribirlos, y escribirlos es crear una conexión o cambiarla. Cada par nuevo de
destino y clave cuesta una unidad; abrir de nuevo el mismo no enseña nada más.

- **Cuenta crear** una conexión cuyo conector pide datos de configuración. Va a `ct:u:{persona}`,
  la misma llave de las pruebas (60 por hora de fábrica).
- **Cuenta cambiar** el destino, cualquier otro dato legible o una clave. Va a las tres llaves de
  una prueba guardada: `ct:u`, `ct:pc` (20) y `ct:c` (60).
- **No cuenta** cambiar el nombre, las credenciales de usuario, los límites o la caché, ni guardar
  el formulario sin escribir una clave.
- **Se decide por lo escrito, nunca comparando una clave con la guardada.** Si escribir la clave
  correcta no contara, con el cupo agotado se sabría cuál es porque esa escritura pasa y las demás
  no.
- **Se cuenta sin transacción abierta.** `updateConnection` mira la fila tomada; si hay que contar,
  no escribe nada, cuenta y vuelve a empezar. Lo que se escribe es lo que se contó aunque otra
  persona cambie la conexión entre medio.
- **El rechazo** es `rate_limited` (429) con `reason: "connection_change_limit"` y los minutos; no
  se guarda nada. La pantalla de la conexión tiene su texto (`connections.errors.changeLimited`).
  El registro de seguridad lo anota con `scope: "connection_write"`.

### Por qué no en cada apertura

Cobrar en el catálogo, la carga, la vista previa y la consulta obligaba a saber cuándo una clave
ya está "comprobada" (una columna y una migración), a cobrarle a quien solo mira una página, y a
cubrir también las tareas de fondo. Cada camino nuevo que abriera una fuente habría que
acordarse de cobrarlo. Cobrando al escribir hay dos lugares, y ambos piden la guarda en sus
dependencias: olvidarla no compila.

## Lo que se supone, y qué pasa si falla

- **Que la misma configuración lleva a la misma fuente.** Un nombre de servidor cuyo DNS cambia
  puede llevar la misma configuración guardada a otra dirección, y abrirla no cuenta. El puerto
  queda fijo y las redes privadas siguen bloqueadas (ADR 0026): sirve para preguntar por un puerto
  en muchas direcciones públicas, no para adivinar una clave en una fuente elegida.
- **Que la base responde.** Igual que en el ADR 0125: si no se puede contar, no se guarda.
- **Que un fallo después de contar deja la cuenta de más.** Un nombre repetido o un dato que la
  base rechaza gastan una unidad sin guardar nada: el lado seguro.

## Lo que cambia para quien usa la app

- Crear y cambiar conexiones gasta el mismo cupo que probarlas. Con los valores de fábrica, dar de
  alta una conexión probándola tres veces gasta cuatro de 60.
- Cambiar una opción que no es destino ni clave (por ejemplo, el separador de un archivo) también
  cuenta: la app no distingue qué dato de un conector apunta a dónde.

## Lo que no cubre

Las consultas y cargas sobre una conexión ya guardada siguen sin tope propio: no prueban nada
nuevo. El tope de consultas por persona es otra cosa.

Crear gasta solo el tope por persona (60 por hora de fábrica), no los de borradores (30 por
persona y 90 por espacio): es la vía más holgada para probar una clave, y tiene tope.

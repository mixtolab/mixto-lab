# Conector de MongoDB

Lee una colección como tabla. Se carga al almacén y se consulta con SQL. Decisiones en el
[ADR 0278](../../docs/adr/0278-mongodb-is-loaded-and-only-reached-through-the-gateway.md).

## La cuenta

Basta el rol `read` sobre la base:

```js
use ventas
db.createUser({ user: "mixto_reader", pwd: passwordPrompt(), roles: ["read"] })
```

Creada así, la «Base donde se creó el usuario» es `ventas`, no `admin`.

## La dirección

Los servidores se escriben separados por comas. Si el servicio entrega una dirección `mongodb+srv://`, se
escribe solo eso y el nombre del servidor, como en `mongodb+srv://grupo.ejemplo.test`
([ADR 0293](../../docs/adr/0293-the-network-gateway-asks-which-servers-are-behind-a-name.md)). El usuario, la
contraseña, la base y lo demás van en sus campos: con ellos dentro, la dirección se rechaza.

## Límites conocidos

- **Un conjunto de réplicas tiene que ser alcanzable por los nombres que anuncia.** Si se escribe una
  copia y al principal no se llega, el error dice cuál es. Se puede elegir leer de una copia.
- **Un campo que no estaba en los documentos que se miraron detiene la carga.** Súmalo mirando más
  documentos (0 los mira todos) o elige dejarlo fuera.
- **Claves que en realidad son datos** (`{"porCliente": {"cliente_1": …, "cliente_2": …}}`) hacen una columna
  por clave y pasan el tope de 500. Aplana menos niveles.
- **Un nombre de columna de más de 63 bytes** no cabe en el almacén. Aplana menos niveles.
- **La lectura no es una foto fija:** lo que cambia mientras se lee puede venir a medias. Se corrige al
  refrescar.
- Sin probar: MongoDB Atlas, un conjunto repartido (`mongos`) y los servicios compatibles de otros
  proveedores.

## Probar

Contra un MongoDB de verdad, con una cuenta que pueda crear bases y usuarios:

```sh
docker run -d -p 27017:27017 -e MONGO_INITDB_ROOT_USERNAME=raiz -e MONGO_INITDB_ROOT_PASSWORD=clave mongo:8.0
TEST_MONGODB_URL=mongodb://raiz:clave@localhost:27017 pnpm --filter @mixto/connector-mongodb test
```

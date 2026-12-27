# 0003. Configuración, errores, identificadores y registro

Fecha: 2026-11-17. Estado: aceptada.

## Decisión

- La configuración vive en variables de entorno y se valida con Zod al arrancar
  (`@mixto/core` `loadConfig`). Si algo falla, el proceso termina con código 1 y el error
  nombra cada variable con problema, incluidas las que dependen de otras (por ejemplo
  `FILES_DIR` cuando `FILES_DRIVER=disk`). Una variable vacía cuenta como ausente.
- Reglas de combinación que la app hace cumplir: en modo serverless no hay caché en memoria
  ni archivos en disco; con más de una instancia no hay caché en memoria.
- Errores: `AppError` con un código estable (`forbidden`, `not_found`, ...) y su estado HTTP.
  Hacia afuera solo sale la forma pública; un error interno nunca filtra su causa.
- Identificadores UUID v7, ordenables por tiempo, con contador para el mismo milisegundo.
- Registro en JSON, una línea por evento, con identificador por petición y ocultando
  cualquier campo cuyo nombre sugiere un secreto.
- Los mensajes para quien opera la instalación (registro, errores de arranque) van en inglés,
  que es lo que espera cualquier herramienta de operación. Los textos que ve una persona en la
  interfaz pasan por las claves de idioma.

## Ajustes de la revisión (2026-11-17)

- `APP_URL` tiene que ser http o https y `REDIS_URL`, si se usa, redis o rediss.
- `TICK_SECRET` tiene que ser distinto de `AUTH_SECRET`: el secreto de las tareas viaja en cada
  llamada del programador externo, y no debe servir para firmar sesiones.
- Escribir en el registro nunca lanza un error. Lo que no se puede escribir se reemplaza por
  una marca: referencias circulares, objetos demasiado anidados y valores que fallan al
  convertirse. Antes, un objeto muy anidado pasaba sin revisar, con sus secretos.
- El registro oculta también la contraseña dentro de una dirección
  (`esquema://usuario:contraseña@servidor`) y los secretos en sus parámetros, estén en un campo,
  en el mensaje o en un error.
- De un error se escribe nombre, mensaje, traza, código, detalles y causa. Hacia afuera sigue
  saliendo solo la forma pública.
- Un campo no puede pisar la hora, el nivel ni el mensaje de la línea.
- El generador de identificadores tiene su propio reloj y contador. `uuidv7()` no recibe la
  hora; las pruebas crean su generador con `createUuidv7Generator`, sin alterar el de la app.

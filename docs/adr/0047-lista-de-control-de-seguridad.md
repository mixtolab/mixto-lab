# 0047. Lista de control de seguridad por fase (S3)

Fecha: 2026-11-19. Estado: aceptada, revisada (frontera F1-1). Arreglo (línea S3 del
registro interno, detectada como pendiente en el registro interno). Lo marcado
como propuesta no estaba pedido.

## Qué pasaba

El plan de seguridad (el registro interno, línea S3) y la plantilla de cierre de frontera
(el registro interno) exigen recorrer una lista de control de seguridad al
cerrar la última frontera de cada fase, basada en un estándar público de verificación de
aplicaciones web (OWASP ASVS nivel 2) y adaptada a Mixto Lab. Al revisar F0 y F1
(el registro interno), esa lista no existía todavía, de modo que las comprobaciones
de seguridad al cierre dependían solo de memoria y de pruebas dispersas.

## Decisión

1. **Estándar base: OWASP ASVS 5.0.0, nivel 2 (propuesta de versión vigente):**
   - Se fija **OWASP ASVS 5.0.0** (mayo de 2025, 17 capítulos) en lugar de la versión anterior
     4.0.3 porque es la edición vigente del estándar y separa mejor autenticación (`V6`), sesiones
     (`V7`), tokens firmados (`V9`), OAuth/OIDC (`V10`), criptografía (`V11`), archivos (`V5`) y
     configuración/dependencias (`V13`, `V15`).
   - El nivel 2 es acumulativo e incluye los requisitos del nivel 1.
   - Se descartan de forma explícita los requisitos de tecnologías que Mixto Lab no usa (LDAP, XPath,
     LaTeX, JNDI, GraphQL, WebRTC, SMS/telefonía) para mantener la lista operable en cada cierre.
2. **Lista viva en `docs/seguridad/lista-de-control.md` (con formato propuesto):**
   - Agrupa **72 requisitos** redactados en lenguaje llano en diez temas fijos: sesión y acceso
     (`SA`), permisos (`PE`), entrada y SQL (`ES`), secretos y cifrado (`SC`), salida de datos y
     registro (`SR`), archivos (`AR`), red saliente (`RS`), cabeceras y navegador (`CN`),
     dependencias (`DE`) y errores (`ER`).
   - **Propuesta:** cada requisito lleva un código corto propio de Mixto Lab (`SA-01` a `ER-03`), sus
     identificadores oficiales de OWASP ASVS 5.0.0 (`V<cap>.<sec>.<req>`) con nivel (`L1`/`L2`) y
     la fase desde la que aplica (`F0` a `F7`). El código corto facilita referenciar hallazgos en
     issues, PRs y recorridos sucesivos sin copiar párrafos enteros.
   - Abre con un procedimiento en cinco pasos para recorrerla al cerrar la última frontera de cada
     fase, con tres resultados cerrados (`Cumple`, `No cumple`, `No aplica todavía`) y criterio de
     bloqueo: todo hallazgo **grave** (salta un permiso, cruza datos, deja salir un secreto o
     pierde datos) bloquea el cierre de la fase hasta quedar arreglado y probado en `main`.
3. **Informes de recorrido en `docs/seguridad/recorrido-<fase>.md` (propuesta de convención):**
   - Cada cierre de fase deja su propio informe con fecha, commit de `main` revisado, evidencia
     verificable (`archivo:línea` o prueba) en cada `Cumple`, escenario e issue (o entrada en
     «Queda abierto») en cada `No cumple`, y fase de entrada en cada `No aplica todavía`.
   - El primer informe (el registro interno) cubre F0 y el estado actual de F1 en
     `main` (`1075e5e`): 32 `Cumple`, 24 `No cumple` (2 graves que ya tienen issue abierto en
     F1-1b: otros cambios; 7 no graves con issue abierto; 15 no graves consolidados en 13 puntos
     nuevos de «Queda abierto») y 16 `No aplica todavía`.

   **Nota del 27-dic-2026:** esas cifras son las de ese primer informe. Los dos hallazgos graves ya están
   arreglados.

## Lo que cuesta

- Mantener la correspondencia con OWASP ASVS 5.0.0 requiere revisar si cada fase nueva introduce
  superficies que obliguen a añadir filas o adelantar la fase de aplicación de un requisito.
- Las citas `archivo:línea` de un informe de recorrido son una foto del commit revisado; el
  recorrido de la fase siguiente las vuelve a verificar sobre el `main` vigente en ese momento.

## Para las tareas que siguen

**Nota del 27-dic-2026:** lo que sigue se escribió al aceptar la lista. Los dos hallazgos graves de F1 que nombra
ya están arreglados, y la decisión sobre redes privadas está tomada: vienen abiertas, y los
servicios de la propia instalación quedan bloqueados.

- **Cierre de F1:** volver a pasar `docs/seguridad/lista-de-control.md` al cerrar la última
  frontera de F1. F1 no se cierra mientras los dos hallazgos graves ya abiertos (`PE-06` / otro cambio y
  `AR-01` / otro cambio) sigan sin arreglo en `main`, y conviene revisar el estado de los issues
  vinculados.
- **Decisión pendiente para el equipo (`RS-02`):** existe una contradicción entre
  el registro interno («redes privadas como destino vienen apagados») y el valor por defecto
  actual `CONNECTOR_PRIVATE_NETWORKS=allow` en `packages/core/src/config.ts` (ADR 0025). Queda
  abierta para definir si cambia el valor por defecto o si se ajusta el plan de seguridad.
- **Puntos nuevos del recorrido:** los 13 puntos sin issue abierto del
  registro interno pasan a «Queda abierto» en el PR para convertirse
  en issues y priorizarse en fronteras siguientes.
- **Fases F2 en adelante:** antes de recorrer la lista al cerrar cada fase, revisar junto con S1
  (modelo de amenazas) si la fase exige agregar requisitos nuevos y guardar el resultado en
  `docs/seguridad/recorrido-<fase>.md`.

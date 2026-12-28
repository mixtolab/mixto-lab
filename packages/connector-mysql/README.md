# Conector de MySQL y compatibles

Las decisiones están en `docs/adr/0233-mysql-y-compatibles.md`.

## Límites conocidos al resumir tablas grandes

- **Un `ORDER BY` dentro de una vista no se ve.** MySQL no siempre conserva el orden de una consulta
  al resumirla, y MariaDB nunca. Cuando el `ORDER BY` está escrito en la consulta del dataset, Mixto Lab lo reconoce y
  el widget lo dice. Si está dentro de una vista, sobre todo una que une tablas, puede mostrar otras
  primeras filas u otro orden de grupos sin avisar. **Cómo evitarlo:** quita el `ORDER BY` de la
  vista y ordena en el gráfico.
- **Columnas `FLOAT` y `DOUBLE`:** se listan y agrupan, pero no se suman, promedian, comparan ni se
  saca su menor o mayor sobre tablas grandes. Con columnas `DECIMAL` sí.
- **MariaDB, sin orden pedido, entrega los grupos en el orden que quiere.** Si ni la consulta ni el
  gráfico piden un orden y hay un límite, los primeros grupos pueden ser otros que con una tabla chica.
  **Cómo evitarlo:** ordena en el gráfico.
- **MariaDB con permisos por fila y un `ORDER BY` en la consulta** trae a la aplicación todas las filas
  para filtrarlas ahí, porque filtrarlas en la base pierde el orden. Con tablas grandes tarda, y puede
  pasar el plazo. **Cómo evitarlo:** quita el `ORDER BY` de la consulta y ordena en el gráfico.

## Límites conocidos de las fórmulas en la fuente

- **Una cuenta que no cabe falla.** MySQL guarda hasta 35 cifras enteras y 30 decimales; en MariaDB se prometen 27 y 30. Una
  fórmula que los pasa da el error general de la fuente, en vez de una cifra recortada (ADR 0266 y 0270).
- **Una fórmula con muchas cuentas una dentro de otra no se calcula en la fuente.** Las dos admiten 63 `SELECT`
  anidados. Una suma larga no los gasta; más de unos ocho productos uno dentro de otro, sí.
- **`UPPER`, `LOWER` y las fechas de un momento en otra zona** no se calculan en la fuente.
- **MariaDB con el parche al día.** Hay versiones que calculan mal lo que usa una fórmula. El conector revisa el servidor
  antes de la primera, y en esas la fórmula falla con el motivo. Funcionan 10.11.10, 11.4.4 y las más nuevas de esas dos líneas; las demás probadas están en el ADR 0270.

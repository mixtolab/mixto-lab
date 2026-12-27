# 0254. El acumulado dentro de una fórmula

Fecha: 2026-12-27. Estado: construido, sin revisar. F3 tarea 23. Aplica `RUNNING` del
[ADR 0228](0228-contrato-del-lenguaje-de-formulas.md) (puntos 6 y 7) en el motor del
[ADR 0251](0251-el-motor-calcula-las-medidas-por-formula.md), con la regla del acumulado de los gráficos
([ADR 0160](0160-motor-de-forma.md)). Lo marcado como **propuesta** no estaba pedido.

## Decisiones

- **Suma las filas de la respuesta como quedaron**: ordenadas, cortadas a los N primeros y con la fila del resto al
  final. Por eso se calcula en el servidor y de último. Con dos cortes no vuelve a empezar en cada tienda: sigue.
- **Un vacío no suma.** Antes del primer valor el acumulado es vacío; después, una fila sin dato muestra lo que iba.
- **Lo que va adentro puede ser una cuenta**: `RUNNING([venta] / [boletas])` suma esas razones, y `RUNNING(RUNNING([venta]))`
  suma el acumulado. `RUNNING([venta]) / TOTAL([venta])` es la curva que termina en uno.
- **Sin moneda pedida va por moneda.** Donde una moneda no tuvo filas, su acumulado sigue.
- **No se ordena por él** ni por una medida que lo use: depende del orden. Se rechaza al leer la pregunta
  (`sort_by_running`), como `sort_by_cumulative` en un gráfico.
- **Fotos.** No acumula existencias de fechas distintas (`not_additive_over_time`). Entre tiendas de una misma foto, sí.
- **La suma es exacta**, y la de aproximados va compensada. Sumar cocientes con divisores distintos agranda la fracción en
  cada fila: desde un divisor de 200 cifras se redondea, con 40 decimales más que los que se escriben. **Propuesta.**

## Pruebas

En `model-engine.test.ts`, contra Postgres: ocho preguntas con ocho fórmulas, cada acumulado contra sus sumandos en la
misma respuesta; monedas, vacíos y fotos. En `running.test.ts`, cinco mil cocientes sin pasar el tope de cifras.

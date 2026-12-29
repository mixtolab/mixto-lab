# 0150. Evidencia de uso en el PR y una regla automática por hallazgo

Fecha: 2026-11-25. Estado: aceptada. Paso 2 del carril de verificación (sigue al ADR 0148). Solo
cambia plantillas.

## Contexto

Con el ADR 0148 hay una forma de usar la app como una persona y dejar evidencia. Pero nada pide
usarla, y los constructores siguen cerrando un cambio visible con pruebas y recorridos. Esas pruebas
solo dicen que pasa lo que alguien previó.

Las revisiones, por su lado, encuentran fallas que vuelven: la misma clase aparece en otra tarea
porque nada la ataja sola. La pasada de F1 a F2 juntó esas clases (K1 a K15) y las automatizó de a
una, pero cada revisión nueva todavía entrega sus hallazgos sin decir cómo atajarlos la próxima vez.

## Qué se decidió

1. **Evidencia de uso.** Si el cambio se ve o se usa en la app (una pantalla, un formulario, un flujo,
   un mensaje), el constructor lo verifica con `verificar-mixto` y pega en el PR una sección
   «Evidencia». Ahí va qué hizo como persona, qué entradas de la funcionalidad probó y cuáles no, y lo
   que deja la habilidad. Si el cambio no se ve en la app, lo dice en una línea. Un recorrido en verde
   no la reemplaza.
2. **Una regla por hallazgo.** Cada grave y cada menor de una revisión, propia o de frontera, dice qué
   regla automática lo habría atajado: una prueba, una comprobación de `scripts/`, una regla de lint o
   de la compuerta. También dice el archivo donde viviría. Si la regla ya existía y no lo atajó, dice
   por qué.
   - **En una revisión propia:** en un grave, la regla va en el PR de arreglo cuando es de los archivos
     de la tarea. Si es de otra herramienta, va a la lista de menores con su clase.
   - **En una revisión de frontera:** la regla va escrita en el informe y la suma quien arregla.
3. **Las revisiones miran la evidencia.** Si el PR afirma un uso que no se reproduce, es grave, porque
   afirma una corrida que no se reproduce. Si la evidencia falta en un cambio visible, es menor.

## Lo que no se decidió

- La evidencia no la exige una comprobación automática todavía. Decidir solo desde el diff si un
  cambio «se ve en la app» es frágil. Por ahora la miran el orquestador y las revisiones. Si en la
  práctica se omite, se automatiza con lo que digan los casos reales.
- Los pasos 3 y 4 del carril quedan para después:
  - el paso 3 prueba a ciegas que las plantillas se siguen;
  - el paso 4 es una pasada nocturna y fusionar sin el orquestador.

## Si falla

Si la habilidad no puede levantar la app (memoria de Docker, el turno), el constructor lo dice en el
PR y no inventa evidencia. Así se pierde tiempo, no datos.

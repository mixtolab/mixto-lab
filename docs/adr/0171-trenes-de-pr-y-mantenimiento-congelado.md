# 0171. Trenes de PR en el control local y mantenimiento congelado

Estado: aceptado (el equipo, 26-nov-2026).

## Contexto

El 26-nov-2026 el equipo pidió replantear el paso a paso: F2 iba en 10 tareas de 35 después de una semana. Se midió, ese día:

- **Una sola corrida pesada a la vez.** Hubo 19 controles locales, de 17 a 23 minutos cada uno (unas 6,5 horas de turno). Los hilos esperaban el mismo turno: llegaron unos 245 avisos de «sigue esperando» al orquestador.
- **Rojos ajenos al PR.** De los 19 controles, 6 dieron rojo y 5 de ellos no por el PR. Fueron pruebas viejas que dependen del reloj y procesos terminados por una señal sin dueño. Otro cambio gastó cuatro controles sin entrar.
- **Más issues que cierres.** Cada día se abrían de 23 a 55 issues y se cerraban de 10 a 26; había 160 abiertos, 108 de mantenimiento. De lo que entraba a main, de 2 a 6 PR por día eran tareas del plan.
- **El método escrito no se cumplía.** El orquestador respondía cada aviso de espera y le contaba al equipo cada uno. Abría una revisión propia para arreglos que no tocan una ruta sensible, y un issue de menores por PR en vez de uno por frontera.

## Decisión

El equipo aprobó estos cambios. GitHub Actions no vuelve (el equipo, 26-nov-2026): el control sigue en el portátil, de a uno, y por eso lo que se gana tiene que salir de correr menos controles y de que den menos rojos ajenos.

1. **El turno por orden de llegada.** Hoy el turno de `lockf` no respeta la llegada: un control que suelta el turno puede volver a tomarlo antes que uno que esperaba (otro cambio esperó unas 2 horas). Desde el 26-nov-2026 los controles y los recorridos de los hilos toman el turno con `~/.mixto/turno.sh`. Cada uno saca un número y espera a que nadie vivo tenga uno menor. Después toma el `lockf` de siempre, que sigue siendo lo que asegura que corra uno solo: si la fila fallara, cambiaría el orden, nunca correrían dos a la vez. Un número cuyo dueño murió se borra solo, porque guarda el pid y la hora en que arrancó el proceso. Si cortan el turno, se corta todo lo que arrancó el comando: `lockf` solo no reenvía la señal y dejaba al comando huérfano con sus puertos. Se probó con cinco en fila (uno matado con `kill -9` mientras esperaba), con un corte al dueño y con el código de salida del comando.
2. **El control corre fuera de la sesión del orquestador.** El 26-nov-2026 Orca se reinició y cortó a mitad el primer tren, que corría como tarea de fondo de Claude Code: es la causa probada de al menos uno de los cortes de otro cambio. Desde entonces el orquestador lanza cada control con `~/.mixto/aparte.sh <nombre> ~/.mixto/ci-local.sh <PR...>`. Con doble fork y una sesión nueva, el control queda colgado de `launchd`: no es hijo, ni del grupo, ni de la terminal de quien lo lanzó. La salida queda en `~/.mixto/aparte/<nombre>.log` con la línea `salida <código> <hora>`, y `kill -TERM -- -<grupo>` lo corta entero. Se probó que sobrevive a que muera quien lo lanzó, que un corte no deja huérfanos y que el código de salida llega tal cual.
3. **Trenes.** `~/.mixto/ci-local.sh <PR1> <PR2> ...` junta de 2 a 4 PR sobre main, uno tras otro y en el orden dado, cada uno con su commit de fusión. Prueba el resultado una sola vez, con las declaraciones de todos. `~/.mixto/fusionar.sh` con los mismos números sube el último commit, que trae a todos. Antes comprueba la cadena: cada fusión tiene como primer padre la anterior (la primera, el main de ahora) y como segundo la punta de ahora de su PR. Si el tren da rojo, se separa y cada PR vuelve a su control. Un tren no cambia qué se prueba: cada PR entra probado sobre el main con que entra.
4. **Junta sola de lo que solo crece.** La bitácora, el índice de ADR y las notas al final de un ADR se juntan solos, en el control y en `al-dia.sh`, con la regla de `juntar-agregados.py`: lo de main y lo anterior primero, y solo si nadie cambió ni borró una línea que ya estaba. Cualquier otro choque para el control.
5. **Revisión según el riesgo, como ya decía «Quién revisa y cuándo».** Revisión propia solo para lo N4, los contratos y las rutas sensibles. Los menores de cada revisión van a un solo issue por frontera (el de F2-3 es otro cambio), no a uno por PR.
6. **Mantenimiento congelado.** Un issue de mantenimiento que no es un grave de la fase espera a la frontera o a la pasada de mantenimiento. Los hilos que se liberan van a tareas del plan, y a los graves de la fase que las frenan.

## Qué pasa si falla

- **Un tren en rojo** cuesta lo mismo que un control rojo, y después hay que separarlo. Con los rojos ajenos todavía vivos, un tren tiene más probabilidad de dar rojo que un PR solo. Por eso los trenes empiezan cuando entren otros cambios.
- **La junta sola** nunca pierde una línea: si alguien cambió o borró una línea que ya estaba, para y lo dice.
- **Congelar el mantenimiento** deja vivos defectos menores más tiempo. Ninguno pierde datos ni abre un acceso: esos son graves y no se congelan.

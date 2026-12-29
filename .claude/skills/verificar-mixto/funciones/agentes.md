# Agentes

Quien administra decide si los agentes de afuera pueden entrar al espacio, cuánto pueden pedir y ve
qué hizo cada uno. No muestra lo que un agente mandó ni los valores que leyó.

## Qué incluye

- `interruptor`: dejar entrar o no a los agentes. Nace apagado.
- `tope`: las llamadas por día de cada autorización.
- `frenado`: lo que se frenó en las últimas 24 horas.
- `actividad`: cada llamada, con su resultado, y los filtros por autorización y resultado.

## Cómo se llega

- Ajustes, sección `@settings.agents.title`: `pantalla:/w/[slug]/settings/agents`.

## Cómo se maneja

Antes: Ana dentro del espacio, con el permiso de configurar agentes (la propietaria lo tiene). Todavía
no hay pantalla para crear la llave de un agente (tarea 13 de F2b): las llamadas de la actividad
vienen de un agente de prueba.

- **Ver que nace apagado.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + ver "texto=@settings.agents.stateOff" + leer`
- **Encender con un tope.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + marcar etiqueta=@settings.agents.enabled + llenar etiqueta=@settings.agents.callsPerDay valor=3 + clic rol=button nombre=@forms.save + ver "texto=@forms.saved" + leer`
- **Filtrar la actividad.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + elegir etiqueta=@settings.agents.activity.filterOutcome opcion=@settings.agents.outcomes.ok + clic rol=button nombre=@settings.agents.activity.apply + leer`

## Trampas

- Un tope vacío no es cero: vale el de fábrica, que dice el texto de ayuda del campo.
- Apagar corta la llamada siguiente aunque la llave siga vigente; la lista de llaves está en la
  tarea 13, no aquí.

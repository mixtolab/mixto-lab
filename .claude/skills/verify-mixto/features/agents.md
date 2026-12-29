# Agents

Whoever administers decides whether outside agents can get into the workspace, how much they can ask
for and sees what each one did. It does not show what an agent sent or the values it read.

## What it covers

- `switch`: let agents in or not. It starts off.
- `limit`: the calls per day of each authorization.
- `throttled`: what was throttled in the last 24 hours.
- `activity`: each call, with its outcome, and the filters by authorization and outcome.

## How to get there

- Settings, section `@settings.agents.title`: `screen:/w/[slug]/settings/agents`.

## How to drive it

First: Ana inside the workspace, with the permission to configure agents (the owner has it). There is
no screen yet to create an agent's key (task 13 of F2b): the calls in the activity come from a test
agent.

- **See that it starts off.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + ver "texto=@settings.agents.stateOff" + leer`
- **Turn on with a limit.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + marcar etiqueta=@settings.agents.enabled + llenar etiqueta=@settings.agents.callsPerDay valor=3 + clic rol=button nombre=@forms.save + ver "texto=@forms.saved" + leer`
- **Filter the activity.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + elegir etiqueta=@settings.agents.activity.filterOutcome opcion=@settings.agents.outcomes.ok + clic rol=button nombre=@settings.agents.activity.apply + leer`

## Pitfalls

- An empty limit is not zero: the factory one applies, which the field's help text states.
- Turning it off cuts the next call even if the key is still valid; the list of keys is in task 13,
  not here.

# Agents

Whoever administers decides whether outside agents can get into the workspace, how much they can ask
for, creates and revokes the keys they enter with, and sees what each one did. It does not show what an agent sent or the values it read.

## What it covers

- `switch`: let agents in or not. It starts off.
- `limit`: the calls per day of each authorization.
- `connect`: create a key, seen only once, and what to paste into the agent.
- `keys`: the keys of everyone in the workspace, and revoking one.
- `throttled`: what was throttled in the last 24 hours.
- `activity`: each call, with its outcome, and the filters by authorization and outcome.

## How to get there

- Settings, section `@settings.agents.title`: `screen:/w/[slug]/settings/agents`.

## How to drive it

First: Ana inside the workspace, with the permission to configure agents (the owner has it).

- **See that it starts off.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + ver "texto=@settings.agents.stateOff" + leer`
- **Turn on with a limit.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + marcar etiqueta=@settings.agents.enabled + llenar etiqueta=@settings.agents.callsPerDay valor=3 + clic rol=button nombre=@forms.save + ver "texto=@forms.saved" + leer`
- **Create a key.** The configuration it leaves in `{{config}}` is what a person pastes into their agent. `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + llenar etiqueta=@account.sessions.identifyPassword valor=clave-larga-inventada-1 + clic rol=button nombre=@account.sessions.identifySubmit + llenar etiqueta=@settings.agents.keys.name "valor=Asistente de Ana" + clic rol=button nombre=@settings.agents.keys.create + ver etiqueta=@settings.agents.keys.key + guardar etiqueta=@settings.agents.keys.guide.config como=config`
- **Connect with it.** With an MCP client outside the app: give it that configuration, ask it to describe the workspace and look at the activity.
- **Revoke it.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + clic rol=button "nombre=@settings.agents.keys.revokeLabel{name=Asistente de Ana}" + clic rol=button "nombre=@settings.agents.keys.revokeConfirmLabel{name=Asistente de Ana}" + ver texto=@settings.agents.keys.empty`
- **Filter the activity.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + elegir etiqueta=@settings.agents.activity.filterOutcome opcion=@settings.agents.outcomes.ok + clic rol=button nombre=@settings.agents.activity.apply + leer`

## Pitfalls

- An empty limit is not zero: the factory one applies, which the field's help text states.
- Turning it off cuts the next call even if the key is still valid.
- Confirming who one is lasts 10 minutes. Within them the password is not asked for again, and a step
  that fills it in fails.
- The key is gone after `recargar`, or in the next batch: save the configuration in the same batch.
- The screenshots of the moment it is created carry the whole key. Revoke it, or clean up the
  instance, before showing them.

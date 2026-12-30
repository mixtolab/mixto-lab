# Agents

Whoever administers decides whether outside agents can get into the workspace, sees how far each one may
go and what it did, connects them with a key and revokes it. It does not show what an agent sent or the
values it read. The analyst of the pages, which uses a model with the workspace's own key, has its tab.

## What it covers

- `answer`: how many agents can get in, how many drafts they started and which key ends soonest.
- `switch`: let agents in or not. It starts off and acts when it is touched.
- `limits`: the calls per day of each agent and the days the activity is kept, changed in their sentence.
- `reach`: the track of each agent, with what it may do and what it did in the last 30 days.
- `detail`: the calls of one agent, all or only those of a part of its track, and what was held back.
- `connect`: create a key, seen only once, what to paste into the agent and the notice that it got in.
- `revoke`: leave an agent out, and look at what the revoked, expired and deleted keys did.
- `analyst`: the model, the key and the daily limit of the analyst of the pages.

## How to get there

- Settings, section `@settings.agents.title`: `screen:/w/[slug]/settings/agents`.
- Settings, section `@settings.analyst.title`: `screen:/w/[slug]/settings/analyst`.

## How to drive it

First: Ana inside the workspace, with the permission to configure agents (the owner has it).

- **See the first time.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + ver "texto=@settings.agents.headlineNone" + leer`
- **Create a key.** The configuration it leaves in `{{config}}` is what a person pastes into their agent. `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents?connect=1 + llenar etiqueta=@account.sessions.identifyPassword valor=clave-larga-inventada-1 + clic rol=button nombre=@account.sessions.identifySubmit + llenar etiqueta=@settings.agents.keys.name "valor=Asistente de Ana" + clic rol=button nombre=@settings.agents.keys.create + ver "texto=@settings.agents.keys.seenOnce" + guardar etiqueta=@settings.agents.keys.config como=config`
- **Turn on.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + marcar etiqueta=@settings.agents.enabled + ver "texto=@settings.agents.noteDrafts" + leer`
- **Connect with it.** With an MCP client outside the app: give it that configuration, ask it to describe the workspace and look at its row. The notice that it got in is only seen if the page where the key was created is still open.
- **See what it did.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + clic rol=link "nombre=Asistente de Ana" + leer`
- **Revoke it.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/agents + clic rol=link "nombre=Asistente de Ana" + clic rol=button "nombre=@settings.agents.keys.revokeLabel{name=Asistente de Ana}" + clic rol=button "nombre=@settings.agents.keys.revokeConfirmLabel{name=Asistente de Ana}" + ver texto=@settings.agents.table.empty`
- **See the analyst.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/analyst + ver "texto=@settings.analyst.stateOff" + leer`

## Pitfalls

- An empty limit is not zero: the factory one applies, which is said next to the field.
- A limit is saved with Enter or on leaving the field, without a button.
- Turning it off cuts the next call even if the key is still valid.
- The detail goes on the side only with about 1,300 px of window or more. With less, it opens under the
  row of the agent chosen, and until one is chosen there is nothing to revoke.
- Confirming who one is lasts 10 minutes. Within them the password is not asked for again, and a step
  that fills it in fails.
- The key is gone after `recargar`, or in the next batch: save the configuration in the same batch.
- The screenshots of the moment it is created carry the whole key. Revoke it, or clean up the
  instance, before showing them.

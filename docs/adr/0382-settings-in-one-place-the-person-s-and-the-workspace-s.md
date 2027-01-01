# 0382. Settings in one place: the person's and the workspace's

Phase and task: The team, 1-Jan

Date: 2027-01-01. Status: accepted. Asked by the team: there were settings under the person's name and
settings under «Settings», and the second ones had no order.

## Context

What can be changed was in three places:

- **The menu of the name:** the color mode, the language and a link to the account.
- **`/account`:** outside the frame of the app. Name (which could not be changed), email, the language
  again, password and sessions, all open one under the other.
- **Settings:** six tabs in a row that on a phone did not fit, and that only people with some
  administration permission saw. «Appearance» was there, for the whole workspace, and «Appearance» was
  also in the menu of the name, for the person: same word, two different things.

On a phone, Settings was behind «More», a place with a single thing inside.

## Decision

- **One place, Settings, with two groups.** The first has the person's name and is for everybody: Your
  account, Language and appearance, Sessions. The second has the workspace's name: General, People,
  Theme, Agents, Analyst, Audit log. Each group carries the mark the shell already uses for it, round
  for the person and square for the workspace: whose each thing is does not have to be explained.
- **Each permission still protects its own.** The second group shows only the sections the role opens,
  and each page asks again for its permission, as before. Having Settings in the menu no longer says
  anything of a role: everybody has an account.
- **The list says today's value** where it helps to decide whether to go in: how many people, how many
  agents, whether the analyst is on. It is counted only for the sections the person opens.
- **Sessions does not say how many.** ADR 0117 asks to identify again before telling anything about the
  sessions, and their number is part of that.
- **On a phone `/w/[slug]/settings` is the list** and each section has its way back; the bar at the
  bottom goes straight there, and «More» disappears. On anything wider it opens the account with the
  list beside it. Both come in the same response: what changes is the style sheet, so nothing jumps.
- **The menu of the name keeps the account and signing out.** Mode and language are changed rarely,
  and were in two places.
- **One line for each thing, and what changes it opens under it.** A closed line says what there is; the
  form appears in its place when asked for, with the focus in its first field, and gives it back on
  closing. So it is with the name, the password and each person of the workspace, and with what an
  agent did, which used to open on the side: with the list of sections there, the side did not fit.
- **A new password is typed once, and can be seen.** Typing it twice hides the mistake instead of
  showing it.
- **The name can be changed.** It is one for all the workspaces, where others read it: it is left in the
  audit of each one (`account.name_changed`), with how it was. It opens nothing, so it does not ask to
  identify again.
- **What is for those who develop goes last in Theme, folded:** the components, the sample charts and
  all the values. They keep the whole width and have their own way back.
- **No address breaks.** The ids of the sections do not change, only what is read: «People» is still
  `/settings/members` and «Theme», `/settings/appearance`. `/account` leads to the account in the
  workspace one comes from, and a provider that did not confirm who the person is, to Sessions.
  Whoever is in no workspace has no Settings, and keeps the three sections on `/account`.

This replaces what ADR 0296 said of the fourth place of the phone's bar, and what ADR 0060 said of
where the account lives.

## What was discarded

- **Two places with better names.** Whoever looks for something would still have to know beforehand
  whose it is, which is what was not understood.
- **Moving the addresses to the new names.** It breaks saved links and written guides to gain nothing
  the person sees.
- **Leaving mode and language also in the menu.** It is the repetition that was being removed.

## Consequences

- Changing the mode takes one more step than before, and it is no longer done over the screen one is
  looking at. Whoever follows their computer still sees it change at once.
- How one signs in (providers) has its place ready: another section of the workspace, for whoever owns
  it, and another line in «How you sign in» of each account.

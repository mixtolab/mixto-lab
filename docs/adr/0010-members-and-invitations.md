# 0010. Members, invitations and space settings

Date: 2026-11-17. Status: accepted. Task 9 of F0.

## Decision

- **Settings in tabs, each with its permission.** General asks for `workspace.configure`,
  Members asks for `member.manage` and Appearance asks for `appearance.edit`. The list lives in
  `apps/web/src/lib/nav.ts` and the frame shows only the tabs the role allows. Going
  directly to a tab without permission shows a notice, not an error.
- **The server decides, not the screen.** Each action reads the session and the actor again, and
  asks `can` or `decideMemberChange` (task 7). The screen uses the same functions
  only to not show buttons that are of no use.
- **Inviting is giving a link that serves once.** The token is 32 random bytes; only its SHA-256
  hash is saved in the database, so whoever reads the database cannot use the links. The link
  expires in 7 days. A new invitation to the same email replaces the previous one, and a
  pending one can be annulled.
- **Accepting locks the invitation.** `acceptInvitation` takes the row with `FOR UPDATE`: the same
  link used from two tabs at once creates a single membership. Without an account with that email,
  the person creates theirs on accepting. With an account, they have to sign in with it first; nobody else
  can accept for them.
- **Removing someone closes their sessions.** `removeMember` deletes the membership and closes all the
  sessions of that person in the same transaction. If closing the sessions fails, the person
  is still a member.
- **Member changes with a lock.** Changing a role or removing someone locks the space's
  members before counting owners, so two changes at once do not leave the space without an
  owner. The database checks it again (migration `0004`).
- **Whoever asks is read again with the lock in place.** Changing a role or removing someone decides
  with the role the person has at that moment, not the one the request brought. If an instant
  before they had their role lowered or were removed, the change no longer passes.
- **Each change returns how it was and how it ended up**, so that task 10 notes it in the
  audit without reading again.
- **Appearance, for now, only shows the theme.** The color editor arrives with D2. The
  samples come from the saved theme's data.

## Proposals (not asked for in the plan)

- The invitation email is left for when email sending is configured. For now the
  screen shows the link only once, to copy it and send it by another means.
- Removing someone from a space closes all their sessions, also those they use in other
  spaces. It is the safest while the session is not tied to a space; they sign in again with
  their password.
- Whoever enters a space that does not exist or of which they are not a member is answered 404, without
  saying which of the two happened.
- Whoever is already a member cannot be invited again: the role change is done in the list.

## Proposal of the review (2026-11-17)

- **An invitation holds while whoever made it can still invite with that role.** If that
  person is removed from the space or has their role lowered, their pending invitations stop serving and
  leave the list. Without this, an administrator could leave an invitation made to another email of
  theirs and get back in after being removed. It is checked on opening the link, on accepting
  and on listing; nothing needs to be deleted. Cost: if whoever invited leaves the space, those who had
  not yet accepted have to be invited again.

# 0010. Members, invitations and space settings

Phase and task: F0 · 9

Date: 2026-11-17. Status: accepted. Task 9 of F0.

## Decision

- **Settings in tabs, each with its permission.** General requires `workspace.configure`, Members
  requires `member.manage` and Appearance requires `appearance.edit`. The list lives in
  `apps/web/src/lib/nav.ts` and the frame shows only the tabs the role allows. Going directly to a tab
  without permission shows a notice, not an error.
- **The server decides, not the screen.** Each action reads the session and the actor again, and asks
  `can` or `decideMemberChange` (task 7). The screen uses the same functions only to hide buttons that
  would be useless.
- **An invitation is a single-use link.** The token is 32 random bytes; only its SHA-256 hash is saved
  in the database, so someone who reads the database cannot use the links. The link expires in 7 days. A
  new invitation to the same email replaces the previous one, and a pending one can be canceled.
- **Accepting locks the invitation.** `acceptInvitation` takes the row with `FOR UPDATE`: the same link
  used from two tabs at once creates a single membership. If there is no account with that email, the
  person creates one when accepting. If there is, they have to sign in with it first; nobody else can
  accept for them.
- **Removing someone closes their sessions.** `removeMember` deletes the membership and closes all of
  that person's sessions in the same transaction. If closing the sessions fails, the person remains a
  member.
- **Member changes take a lock.** Changing a role or removing someone locks the space's members before
  counting owners, so two changes at once cannot leave the space without an owner. The database checks
  it again (migration `0004`).
- **The requester is read again once the lock is held.** Role changes and removals are decided with the
  role the requester has at that moment, not the one the request arrived with. If their role was lowered
  or they were removed an instant earlier, the change no longer goes through.
- **Each change returns the before and after**, so that task 10 can record it in the audit without
  reading again.
- **Appearance, for now, only shows the theme.** The color editor arrives with D2. The
  samples come from the saved theme's data.

## Proposals (not asked for in the plan)

- The invitation email waits until email sending is configured. For now the screen shows the link only
  once, to be copied and sent some other way.
- Removing someone from a space closes all their sessions, including those they use in other spaces. It
  is the safest option while the session is not tied to a space; they sign in again with their password.
- Anyone who opens a space that does not exist, or that they are not a member of, gets a 404, without
  being told which of the two it was.
- Existing members cannot be invited again: the role is changed in the list.

## Proposal of the review (2026-11-17)

- **An invitation stays valid as long as its author can still invite with that role.** If that person is
  removed from the space or has their role lowered, their pending invitations stop working and drop off
  the list. Without this, an administrator could leave an invitation addressed to another email of their
  own and get back in after being removed. It is checked when the link is opened, on acceptance and when
  listing; nothing needs to be deleted. Cost: if the inviter leaves the space, people who had not yet
  accepted have to be invited again.

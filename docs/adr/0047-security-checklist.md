# 0047. Security control list per phase (S3)

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (F1-1 boundary). Fix (line S3 of the internal log, detected
as pending in the internal log). Anything marked as a proposal was not requested.

## What was happening

The security plan (the internal log, line S3) and the boundary close template (the internal log) require
going through a security control list when closing the last boundary of each phase, based on a public
standard of verification of web applications (OWASP ASVS level 2) and adapted to Mixto Lab. When F0 and
F1 were reviewed (the internal log), that list did not yet exist, so the security checks at close
depended only on memory and on scattered tests.

## Decision

1. **Base standard: OWASP ASVS 5.0.0, level 2 (proposal of the version in force):**
   - **OWASP ASVS 5.0.0** (May 2025, 17 chapters) is pinned instead of the previous version 4.0.3
     because it is the current edition of the standard and better separates authentication (`V6`),
     sessions (`V7`), signed tokens (`V9`), OAuth/OIDC (`V10`), cryptography (`V11`), files (`V5`) and
     configuration/dependencies (`V13`, `V15`).
   - Level 2 is cumulative and includes level 1's requirements.
   - Requirements of technologies Mixto Lab does not use are explicitly discarded (LDAP, XPath,
     LaTeX, JNDI, GraphQL, WebRTC, SMS/telephony) to keep the list operable at each close.
2. **A living checklist in `docs/security/checklist.md` (with a proposed format):**
   - It groups **72 requirements** written in plain language into ten fixed topics: session and access
     (`SA`), permissions (`PE`), input and SQL (`ES`), secrets and encryption (`SC`), data output and
     logging (`SR`), files (`AR`), outgoing network (`RS`), headers and browser (`CN`),
     dependencies (`DE`) and errors (`ER`).
   - **Proposal:** each requirement carries a short code of Mixto Lab's own (`SA-01` to `ER-03`), its
     official OWASP ASVS 5.0.0 identifiers (`V<cap>.<sec>.<req>`) with level (`L1`/`L2`) and
     the phase from which it applies (`F0` to `F7`). The short code makes it easy to reference findings in
     issues, PRs and successive walks without copying whole paragraphs.
   - It opens with a five-step procedure for going through it when closing the last boundary of each
     phase, with three closed results (`Cumple`, `No cumple`, `No aplica todavía`) and a blocking
     criterion: every **serious** finding (skips a permission, crosses data, lets a secret out or loses
     data) blocks the phase's close until it is fixed and tested in `main`.
3. **Walkthrough reports in `docs/security/recorrido-<fase>.md` (proposed convention):**
   - Each phase close leaves its own report with date, the reviewed commit of `main`, verifiable
     evidence (`archivo:línea` or test) in each `Cumple`, scenario and issue (or entry in
     "What remains open") in each `No cumple`, and phase of entry in each `No aplica todavía`.
   - The first report (the internal log) covers F0 and the current state of F1 in
     `main` (`1075e5e`): 32 `Cumple`, 24 `No cumple` (2 serious ones that already have an open issue in
     F1-1b: other changes; 7 non-serious with an open issue; 15 non-serious consolidated into 13 new
     points of "What remains open") and 16 `No aplica todavía`.

   **Note of 27-Dec-2026:** those figures are those of that first report. The two serious findings are already
   fixed.

## What it costs

- Keeping the correspondence with OWASP ASVS 5.0.0 requires reviewing whether each new phase introduces
  surfaces that force adding rows or bringing forward the phase of application of a requirement.
- The `archivo:línea` citations of a walkthrough report are a snapshot of the reviewed commit; the
  following phase's walk verifies them again on the `main` in force at that moment.

## For the tasks that follow

**Note of 27-Dec-2026:** what follows was written when the list was accepted. The two serious findings
of F1 it names are already fixed, and the decision on private networks is taken: they are allowed by
default, while the installation's own services stay blocked.

- **F1 close:** run `docs/security/checklist.md` again when closing the last boundary of F1. F1 is not
  closed while the two serious findings already open (`PE-06` / another change and `AR-01` / another
  change) are still unfixed in `main`, and it is worth checking the state of the linked issues.
- **Decision pending for the team (`RS-02`):** there is a contradiction between
  the internal log ("private networks as destination come turned off") and the current default
  value `CONNECTOR_PRIVATE_NETWORKS=allow` in `packages/core/src/config.ts` (ADR 0025). It remains
  open to define whether the default value changes or whether the security plan is adjusted.
- **New points from the walkthrough:** the 13 points without an open issue of the internal log move to
  "What remains open" in the PR to become issues and be prioritized at following boundaries.
- **Phases F2 onwards:** before going through the list when closing each phase, review together with S1
  (threat model) whether the phase requires adding new requirements and save the result in
  `docs/security/recorrido-<fase>.md`.

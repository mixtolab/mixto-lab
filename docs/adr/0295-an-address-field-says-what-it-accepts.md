# 0295. An address field says what it accepts

Phase and task: Connectors

Date: 2026-12-28. Status: **approved**: the optional piece of data in the connector contract, its three
forms, and that what is already stored is read as before. What is marked as a proposal was not part of
that approval.

## Context

A connector declares its fields and the platform builds the form and the validation from them. A `text`
field did not say whether it was an address, so the platform could only check its length and its control
characters. The connector found out later, when opening the connection, that the text was not a server.

A person usually has the complete address at hand, with the user and the password inside, and those two
have their own fields. Looking for passwords inside any text does not work: there is always another way
of writing them, and texts that are fine get rejected.

## Decision

1. **A `text` field gains `format`, optional.** There are three forms:
   - `server`: the name of one server, or its IP;
   - `servers`: one or more, separated by commas, each with its port if it needs one;
   - `web_address`: `https://` or `http://`, a server, its port and a path. No user, password, parameters
     or fragment. An `@` in the path is written `%40`: with it, some passwords read as a path.

   A connector that does not declare it stays as it is, and the contract version stays at 3. A default
   or an example without the declared form is an error of the manifest.
2. **It is checked on what a person types**: when creating a connection, changing it or testing a draft
   (`assertTypedValues`). The error names the field and the problem, never the value.
3. **What is stored is read without that check** (`readStoredConfig`), so a connector can start declaring
   a form when there are connections already saved. If a stored value does not have the form:
   - the detail of the connection does not show it, and the audit log does not copy it;
   - errors and the log treat it as a secret;
   - saving the settings asks for that field again. It is not dropped in silence: an optional address left
     out would send the connection to the default one. Changing only the name through the API asks for
     nothing.
4. **The options of a resource do not take `format`**: where to connect goes in the connection.
5. **The network gateway asks the DNS only for what can be a server** (the `server` form). Anything else is
   rejected first. Proposal.
6. **The conformance suite checks it**: the test data has the declared form, no address field takes a
   complete address with its password, and a field that receives a web address says so. Proposal.

The other way out was a function of each connector that checks its data before saving. It would serve for
other rules too, but each connector would write its own, and nobody would notice a missing one.

## What is assumed, and what happens if it fails

- **That every address field declares its form.** If one does not, it accepts any text, as before. The
  suite catches the web addresses; a field for a server is seen by whoever reviews the connector.
- **That nobody needs parameters in a web address.** If somebody does, they cannot type it, and the error
  says why. A stored one keeps working until its settings are changed.

## What it does not cover

- A password typed in a field that is not an address (a user, a database): any text can be right there.
- A secret that is part of the path of a web address.
- A stored value of a connector that is no longer installed: without its fields, there is no form to
  compare with.

# 0402. The website is built from this repository

Date: 2027-01-01. Status: accepted.

## Context

`mixtolab.com` needed a page that says what Mixto Lab is and a privacy policy on the same domain:
Google asks for both before anyone can sign in with its button in the Mac app
([ADR 0383](0383-google-apple-and-another-provider-set-up-from-the-app.md)). The first version was written and
published from one computer, with copies of the light of the sign-in, the fonts, the logo and the
pictures.

A policy is a promise about the code. Kept apart from it, nobody who changes the code sees it.

## Decision

- **The site lives in `apps/site`.** It writes plain files: no server, no library in the page, no
  cookies. Without JavaScript it is whole; the light and the film are added on top.
- **It is not part of the product.** Nobody imports it, the app does not serve it, and its folder can
  name platforms: the policy has to say who serves the site.
- **It keeps no copy of what the repo already has.** The logo and the icons come from `docs/brand`, the
  pictures from `docs/images` and the fonts from the app, on building it.
- **The light is a package, `@mixto/arch-light`.** The app and the site draw it with the same code. It
  was inside the app, which nobody may import. It knows nothing of React nor of words.
- **The policy is tested against the code.** A test fails if signing in with Google asks for more than
  the basic data of the account, or if the Mac app looks for versions anywhere else. Whoever changes
  that corrects the policy in the same pull request.
- **The site asks nobody else for anything, and its host is told so twice.** The security policy only
  allows what is its own, and `no-transform` keeps the host from adding its visit counter.
- **It is published by hand** (`apps/site/README.md`), and `check:published` compares what is being
  served with what the code writes.

## Options that were left out

- **A repository of its own.** The policy would be far from the code it talks about, and the light and
  the brand would be copies again.
- **A route of the app.** Each installation would carry the website of the project, and the site would
  need a server.
- **A generator of sites.** There are two pages in two languages. The templates are functions, and a
  language with a text missing does not compile.
- **Publishing on each merge.** It needs a key of the host kept in GitHub. The site changes little; it is
  worth it when that stops being true.

## Consequences

Merging a change of the site does not publish it. Until someone does, `check:published` fails.

The host writes the headers of the page for an address that does not exist, so `no-transform` does not
reach it. The counter is added there and the security policy blocks it. To keep it from being added at
all, it has to be turned off in the account of the host.

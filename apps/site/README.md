# mixtolab.com

What Mixto Lab is, its download and its privacy policy, in English and Spanish. It is not part of the
product ([ADR 0402](../../docs/adr/0402-the-website-is-built-from-this-repository.md)).

```sh
pnpm --filter @mixto/site build   # writes the site in apps/site/dist
python3 -m http.server -d apps/site/dist 8000
pnpm --filter @mixto/site test
```

- **Words:** `src/words/en.ts` and `src/words/es.ts`. Both carry the same pieces.
- **Pages:** `src/pages.ts`, and how they look in `src/site.css`.
- **What moves:** `src/light.ts`. The light is `@mixto/arch-light`, the one of the sign-in of the app.
- **Pictures:** the ones in `public/images` are cuts of those in `docs/images`, which show made-up data.

## The privacy policy

It says what the product does, so it changes with it. If a change makes the product send something new,
or keep something new of a person, correct the policy in both languages, with its date, in the same pull
request, and publish it before the version that brings the change.

## Publishing

Merging does not publish. The site is the `mixtolab` project of Cloudflare Pages:

1. Build it, and compress what is inside `dist`, not the folder.
2. In the project, **Create deployment**, **Production**, and upload the file.
3. Look at what is being served:

   ```sh
   pnpm --filter @mixto/site check:published
   ```

   Open it in a browser too: [the host can add things on its own](../../docs/lessons/open-what-was-published-as-a-browser-does.md).

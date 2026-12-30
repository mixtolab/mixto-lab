# 0208. Content and structure: text as blocks, the section and the tabs

Phase and task: Task 18 F2

Date: 2026-11-29. Status: proposed, pending its own review (sensitive path: what the
browser draws of what another person wrote). F2 task 18 (N3). It depends on 4
(0157), 9 (0166) and 25 (0161).

## What was missing

The F2 catalog asks, in Content, for text with format and dynamic values and the image; in
Structure, the section and the tabs (also fixed on scrolling). The page document (0151)
already had the containers (`layout.parent`) and the contract (0157) the areas, but there was no
widget that used them. 0151 already said that the text "has to be structured (or a subset
of Markdown), and dynamic values, references with `kind` and not templates".

## Decision

### 1. Three new packages; the image does not come in

| Package                   | Type      | What it does                                                                   |
| ------------------------- | --------- | ------------------------------------------------------------------------------ |
| `packages/widget-text`    | `text`    | Paragraphs, headings and lists, with bold, italics and values of the first row |
| `packages/widget-section` | `section` | Groups widgets under the title of its cell; one fixed area, `body`             |
| `packages/widget-tabs`    | `tabs`    | One area per tab (`options.tabs[].id`); ARIA keyboard; fixed if asked          |

**The image does not come into this task.** The content policy leaves `img-src 'self' data:` (0058) and
it is not opened (decision of the orchestrator of 27-Nov-2026, 0191 point 7). The approved path is another change:
the app brings the image through its server and serves it from `'self'`, without the browser calling the
outside origin. Another change said "it goes before task 18"; it is already done
([ADR 0212](0212-images-from-another-origin-go-through-the-app.md)). An image whose address
is written by the author in the options has the same problem as one that comes in the data (the
browser would tell a third party of each visit), so there is no shortcut with an address
written by hand either. It stays as a question to the orchestrator (see "What remains").

### 2. The text is saved as blocks, not as HTML or Markdown

```
blocks: [                                   1 to 200
  { kind: "paragraph", content: Line }
  { kind: "heading",   content: Line }
  { kind: "list", ordered: false, items: [Line, …] }   1 to 100 items
]
Line = [Run, …]                             1 to 100
Run = { kind: "text", text, bold: false, italic: false }    text of 1 to 2,000
    | { kind: "value", field: { kind: "field", field } }    optionFieldRef()
```

- **The easy way** was to save Markdown and pass it through a library with an HTML cleanup.
  It is not enough: security would depend on the configuration of two outside libraries (and on their
  versions), and an error in either lets code run in whoever looks. **The correct way** is
  that there be nothing to interpret: each chunk is a React text node, which always escapes it.
  There is no `dangerouslySetInnerHTML`, no attribute comes out of the options and no
  address is written. A `<script>`, an `onerror=`, a `[x](javascript:…)` or a `${…}` are seen as they are.
- The schemas are strict: a block or chunk of another class (`html`, `markdown`, `link`,
  `image`) or an extra key (`href`, `onclick`, `style`) do not pass the page validation. If
  they reached the browser anyway (an old document, a change by hand in the database), the
  browser reading (`options.ts`, without Zod) discards them chunk by chunk without interpreting them.
- The headings of the text are `h3`: the `h2` is the cell title (0166).
- **The values** are references to a field (`optionFieldRef`), which the document already checks against
  the main shape (`unknown_field`). They are read from the **first row**, like the indicators (0173),
  and written with the single format function with the language, currency and zone **of the workspace**
  (0164). A field that is not in the `values` slot does not travel (the shape delivers only the columns
  of its slots, `shape.ts`), and the value says it is missing with the text of `format.reasons`. Without
  data, the same.
- **Links inside the text: not in version 1.** The catalog does not ask for them for text, and an
  address does not yet have an approved form in the contract (0157, "For the tasks that follow":
  the first task that uses it approves it, with its case and its measure). Adding them later is
  version 2 of the type, with its conversion.

### 3. The section and the tabs

- They are containers of the contract: the section with one fixed area (`body`), the tabs with areas
  taken from an option (`{ kind: "option", option: "tabs", key: "id" }`), with the `id` of each
  one of the core name pattern (`WIDGET_OPTION_PATTERNS.name`). The viewer already draws the children
  of each area with its 12-column grid (0166); the widget only puts them in their place.
- **It does not change the schema of the page document**: everything fits in `layout.parent` and in the areas
  that already existed. There is no new version or conversion.
- **Keyboard.** The tabs use `Tabs` of `@mixto/ui` (task 25): a single tab in the Tab
  order, the arrows go round, Home and End go to the ends, and with Tab one reaches the open
  panel. Only the open panel is mounted: the widgets of the others do not download their code or draw
  anything until they are opened.
- **Fixed on scrolling** (`sticky`, no by default): `Tabs` adds the `sticky` option, which leaves the
  bar at the top (`sticky top-0`, layer `layer-sticky` and background `bg-card` of the theme) while its cell is seen.
- **The open tab in the address.** The `change` event of the tabs writes a text or
  choice variable with the `id` of the open one (like a control, 0195). If there is one, the open one
  comes out of the variable: it travels in the address, a link opens on that tab and the back button
  goes back to the previous one. Without a variable, the open one belongs only to whoever looks. A value that is not a
  tab opens the first.
- **Phone.** The bar scrolls sideways if the tabs do not fit (`overflow-x-auto`); the
  page does not. Nothing depends on hovering.

### 4. A common rule that reads the syntax tree, not the text

That no widget draw raw HTML, run a text as code or build an address is looked at by
`widgets-kit/src/rules.test.ts` with `widgets-kit/test/code-shapes.ts`. The first version of this
rule was regular expressions over the text, with the comments also removed with
expressions: the review measured that 14 of 18 forms passed without a warning (`Function(` without
`new`, `setTimeout(variable)`, `createElement("script")`, a `"/*"` in a text that hid what
followed). Adding forms to the expression was a patch. The rule now reads each file with the
TypeScript compiler the repo already uses (the `typescript` 7 API, only the tree: without types and
without following imports) and recognizes each form for what it is. That API is the one `typescript` 7
publishes as `unstable`: if it changes on raising the version, the test does not compile or fails on reading, it does not
stay silent.

**What it sees:**

- A name that has no use in a widget, wherever it is (property, key of an object, text,
  or text built with `+`): `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `createContextualFragment`, `DOMParser`, `parseFromString`,
  `setHTMLUnsafe`, `parseHTMLUnsafe`, `srcdoc`/`srcDoc`, `eval`, `Function`, `execScript`,
  `cssText`, `insertRule`, `adoptedStyleSheets` and `CSSStyleSheet`. That is how `ref.current.innerHTML`,
  `ref.current["inner" + "HTML"]`, `Reflect.set(el, "innerHTML", …)`, `Object.assign(el, { innerHTML })`,
  `globalThis["ev" + "al"]` and `Function(` with or without `new` fail.
- `document.write` and `writeln`; a name built on `globalThis`, `window`, `self`, `document`,
  `top`, `parent` or `frames` (`window[x]`).
- `setTimeout` and `setInterval` whose first argument is not a function written there (arrow or
  `function`): a text or a variable fail.
- `import()` of something that is not a written path.
- `createElement` and `createElementNS` of `script`, `iframe`, `frame`, `object`, `embed`, `base`,
  `link`, `meta`, `style` or of a built name; those same elements written in JSX.
- `setAttribute`, `setAttributeNS` and `toggleAttribute` of an `on*`, of `style`, of an address,
  of a name of the list or of a built name; `setAttributeNode`.
- Style through CSSOM: any `.style` or `["style"]`, and the `style` attribute in JSX.
- An address (`href`, `src`, `srcSet`, `action`, `formAction`, `poster`, `data`, `codebase`,
  `xlinkHref`): assigned to a property (`s.src = url`) or, in JSX, built outside a written text
  (`href={base + x}`). The only built address that passes is the one that comes out of `safeLink` (in the table,
  only `http` and `https`), called there or kept in a constant of the same file.
- An `on*` handler written as text in JSX.
- Attributes spread in JSX (`{...x}`) from something that is not seen in the file: `{...rest}` and
  `{...props}` fail. An object written there passes, or a constant of the file that is one, also
  inside a `? :`, and its keys are checked as attributes.
- Comments do not count: the tree does not have them. The same tree removes the comments for the
  other rules of the file (colors, texts, measures), so a `"/*"` or an `"a//b"` in a text
  no longer hides a line from any.

**What it does not see** (and that is why it is a warning in the repo, not the guarantee):

- A name built at run time with something that is not a fixed text: `[...].join("")`,
  `String.fromCharCode`, a name that comes from the data or the options.
- A global object kept in another variable (`const w = window; w[x]`) or reached otherwise
  (`el.ownerDocument.defaultView`).
- The scope of names: constants are looked up by name in the file, so a
  variable that covers another of the same name can fool it; and any function called
  `safeLink` is taken for that of the table.
- A dynamic tag (`const Tag = …; <Tag>`): it sees its values only if they go through `createElement`.
- Code that is not of a widget: `@mixto/ui`, `@mixto/charts`, `apps/web` and the libraries.

**The underlying defense belongs to the browser: Trusted Types** (`require-trusted-types-for 'script'`,
an extension of 0058), which closes `innerHTML`, `srcdoc`, `script.src`, `eval` and `setTimeout` with
text in all code, libraries included. It is another pending item, apart from this task; the first thing it
has to measure is how much Next, React and browsers support it today.

## What is tested

- `widget-text/src/component.test.tsx`: twelve attempts to put code in (tags, event
  attributes, `javascript:` and `data:` in HTML and in Markdown, Markdown with HTML, templates, already
  escaped text), in paragraphs with and without bold and italics, in headings and in lists. The drawn HTML can
  only have the text tags (`div p h3 ul ol li span strong em`) with `class` and
  `data-mx-text-value`, and the text arrives whole, escaped. Also a value of the data with HTML,
  a field with HTML in its name and blocks of classes that do not exist with dangerous attributes.
- `widgets-kit/src/rules.test.ts`, the common rule of point 4, over all `widget-*/src` and the
  common piece, with their subfolders: the 18 forms of the review's probe and another 20 of
  the same family fail; what widgets write today without danger passes. For the text, the section
  and the tabs it also asks that there be no address, not even written by hand. It replaces
  `widget-text/src/sin-direcciones.test.ts`, which did not go down into subfolders or see a `{...rest}`.
- `widget-text/src/options.test.ts`: the schema rejects `html`, `markdown`, `link`, `image`, extra
  keys and a value that is not a reference; the browser reading gives the same as the schema.
- The contract suite of the three; the tabs in es and in en, with their variable, `sticky` and a
  name with HTML; the section with and without children.
- Walk `apps/web/e2e/contenido.spec.ts` and `contenido-telefono.spec.ts`: a reader opens the
  published page; no attack runs (no dialog, no mark on `window`, no violation of the
  content policy) and there are no active tags in the cell; the value comes from the source; the
  section draws its child; the tabs are handled with arrows, End, Tab and click; the open one stays
  in the address, a link opens on it and back goes back.

## What remains

- **The image** (another change before). Question to the orchestrator: whether this same task builds it afterwards, or whether the image moves to a task of its own that depends on another change; and whether another change also covers the
  address written by the author in the options, not only the one that comes in the data.
- **Links in the text**: version 2 of the type when the contract has the form of an address.
- **A value whose field is not in the slot** is seen as "missing" instead of being warned of on saving.
  The editor (F3) or saving (task 5) with the registry can warn of it; the contract does not relate
  an options reference with a slot.
- **The look** (frame of the section, tab bar, nested titles all `h2`) belongs to the
  redesign: it was not polished.

## Against the base of the redesign (ADR 0198)

Since 29-Nov-2026 what is visible is done with the base of `docs/brand/rediseno/` (rule of the team). The
three widgets use only theme classes; the base is not yet in the theme (other open changes),
so what it asks and is missing was not written by hand. Screenshots: `docs/brand/widgets/contenido/`
(`CAPTURAS_DEL_VISOR=<carpeta>` with the walk), compared with `capturas/sistema-claro.png`.

- **It resembles:** the text at 14/20 weight 400 (`text-body`), bold and italics without a color of their own, the
  value in ink and not in a series color; the tabs as text with a 2 px line under the
  open one and a thin line under all, the open one in a stronger weight and the others in ink 2.
- **It does not resemble, and the missing piece:**
  - Piece title 15/22 weight 600: the theme has 14/20 and 16/24; the text heading uses
    `text-body-large font-strong` (16/24, 600). The step 15/22 is missing.
  - Section title 18/26 weight 650: the theme has 18/28 and weights 300 to 600. The title of the
    section is that of the viewer cell (`text-body-large`, 600). The step and the weight 650 are missing.
  - Tabs: the base separates them by 24 px, without padding at the sides, and the line of the open one goes in ink;
    `Tabs` of `@mixto/ui` uses `gap-1 px-3` and the line in `primary`. It is the tabs piece of the
    controls of the base, which changes all the tabs of the app at once; it was not touched here.
    The base asks for spaces that are multiples of 4 and the theme unit is 5 px.
  - "No frame inside the frame": the children of a section or of a tab go in their own box
    with a border inside the container's box, and a child of one row is left with empty height below.
    The box and the height of the cell belong to the viewer (another change: the cell as a sheet and without a fixed row height).
  - Background, sheet, corners, type and edge: those of today's theme (Tinta) remain until another change.

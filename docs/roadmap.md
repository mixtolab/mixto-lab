# Roadmap

What Mixto Lab does today, what comes next and what comes later. Checked against the code on December 30, 2026.

There are no dates: this is the order, and it can change. Each thing to fix or to build in detail is an
[issue](https://github.com/mixtolab/mixto-lab/issues), and the reasoning behind what was decided is in the
[decision records](adr/README.md). Whoever finishes something of this page updates it in the same pull request.

## Now

| What                                                                                                                                                                                     | Where                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Changing a filter in under 300 ms. With a saved copy it takes 162 ms, and with a million rows 828; with only the cache, 355 ([measured](adr/0315-a-saved-copy-calculates-the-shapes.md)) | [#27](https://github.com/mixtolab/mixto-lab/issues/27) |

## Next, in this order

Each one is a [milestone](https://github.com/mixtolab/mixto-lab/milestones), with its issues. An issue without a milestone is not in this
order: it is in the lists by area or under the project itself, further down.

1. **Pages that always load.** The large datasets of a page already wait their turn instead of leaving a figure out, and with a saved
   copy their rows no longer enter the app. What is missing is using less memory for each one without a copy
   ([#15](https://github.com/mixtolab/mixto-lab/issues/15)).
2. **Connect your own agent.** The key of an agent is already created from the screen. What is missing is that the agent can ask
   what a person is looking at on a page ([#28](https://github.com/mixtolab/mixto-lab/issues/28)).
3. **A visual editor of pages.** Today a page is built from a gallery, where charts are chosen by seeing them drawn with your own data, its pieces are moved and resized on it, several of them (table, line and
   bar charts, donut, treemap, bridge, heatmap, goal gauge, 100% bars, scatter, highlighted number and findings among them) are configured by clicking on them, and the rest is changed in its document.
   What is missing is configuring the other pieces the same way ([#133](https://github.com/mixtolab/mixto-lab/issues/133)). A new page can already
   start from a dataset, with a proposal. The data is always beside the page: a chart is made by touching it, and a measure can be written there,
   for that page or for every one.
4. **[A builder inside the app](https://github.com/mixtolab/mixto-lab/milestone/5).** Start with a
   [plan](https://github.com/mixtolab/mixto-lab/issues/74) and
   [pages](https://github.com/mixtolab/mixto-lab/issues/75) over published datasets.
   Add [relations and measures](https://github.com/mixtolab/mixto-lab/issues/77), then
   [SQL datasets](https://github.com/mixtolab/mixto-lab/issues/76).
   [Try the whole chain of drafts](https://github.com/mixtolab/mixto-lab/issues/78) and see the result before publishing in one review.
   See the [accepted design](builder.md). Of the plan, one step of the conversation with the model is there, with nothing on screen
   that uses it yet ([ADR 0381](adr/0381-one-step-of-the-builder-hands-over-whole-calls-or-none.md)).
5. **Refreshing on its own.** Saved datasets are refreshed by hand ([#59](https://github.com/mixtolab/mixto-lab/issues/59)). Schedules come first, and alerts and sending pages by email rest on them.

## Versions and 1.0.0

A milestone is a goal and a version is a delivery of the app, so they do not go one to one. When a milestone is done, its description says
in which version it shipped. How the number of a version goes up is in [publishing a version](deployment/desktop.md#publishing-a-version).

1.0.0 is the first version that is not a trial. It needs these milestones done: pages that always load, connect your own agent, a visual
editor of pages, and refreshing on its own. The builder inside the app can come after
([ADR 0363](adr/0363-what-1-0-0-needs.md)).

## By area

### Connecting data

- **Works:** PostgreSQL, MySQL, MariaDB, SQL Server, MongoDB, BigQuery, online spreadsheets, JSON web services, and CSV, Excel or JSON files, uploaded
  or read from a link. Catalog, limits for each connection, long queries in the background, and cancelling them.
- **Missing:** signing in to pick a spreadsheet ([#9](https://github.com/mixtolab/mixto-lab/issues/9)), Redshift, and sources inside a
  private network.
- **To fix:** forms that say which setting is wrong ([#6](https://github.com/mixtolab/mixto-lab/issues/6)), and
  [#5](https://github.com/mixtolab/mixto-lab/issues/5), [#8](https://github.com/mixtolab/mixto-lab/issues/8),
  [#10](https://github.com/mixtolab/mixto-lab/issues/10), [#11](https://github.com/mixtolab/mixto-lab/issues/11),
  [#12](https://github.com/mixtolab/mixto-lab/issues/12) and [#13](https://github.com/mixtolab/mixto-lab/issues/13).

### Datasets

- **Works:** SQL with parameters, versions, cache, saved copies that change all at once, datasets that read from others, and
  sensitive or hidden columns. A table opens with its rows, and it is brought by seeing them, without writing SQL.
- **Missing:** scheduled refresh, bringing only what is new, and building a query without writing SQL.
- **To fix:** the cache ([#14](https://github.com/mixtolab/mixto-lab/issues/14)).

### The data model

- **Works:** a map of the model with its figures, relations between tables, measures with a name, also of one page alone, formulas, comparing periods, verified measures, versions, and summary tables that
  the model picks by itself, checked against their detail on each refresh.
- **Missing:** the parts that can only be edited outside the screen ([#32](https://github.com/mixtolab/mixto-lab/issues/32)), a glossary, and
  seeing what uses each measure.
- **To fix:** clearer errors in the formula editor ([#34](https://github.com/mixtolab/mixto-lab/issues/34)).

### Pages

- **Works:** figures, goals, tables, rankings and charts, what was out of the ordinary in words, filters that move the whole page, going to another page with the context, sections and tabs, phones,
  light and dark, favorites, sharing the address, and versions that are published and restored, with a list of what publishing would change.
- **Missing:** a pivot table and other widgets ([#22](https://github.com/mixtolab/mixto-lab/issues/22)); going from a total to its
  detail ([#25](https://github.com/mixtolab/mixto-lab/issues/25)); saved views, full screen, maps and timelines
  ([#26](https://github.com/mixtolab/mixto-lab/issues/26)); exporting to CSV, Excel and image
  ([#23](https://github.com/mixtolab/mixto-lab/issues/23)); and everything that can be done with the keyboard
  ([#24](https://github.com/mixtolab/mixto-lab/issues/24)).
- **To fix:** page documents
  ([#17](https://github.com/mixtolab/mixto-lab/issues/17)) and small defects of the screens
  ([#19](https://github.com/mixtolab/mixto-lab/issues/19) and [#35](https://github.com/mixtolab/mixto-lab/issues/35)).
- **Later:** your own colors, logo and type, edited from the app; and exploring the data without being an editor.

### Agents and the analyst

- **Works:** 16 tools for an outside agent to read data and build page drafts, with the permissions of a person, limits, a switch and a log of
  each call. Whoever manages the workspace sees in Settings → Agents which agents can get in, how far and what each one did, and connects or revokes them there. The analyst answers about the page in view with the provider you choose, and leaves out any figure that is not in it.
  It has only been tried with a simulated model.
- **Missing:** signing in from the agent instead of pasting a key, keys for whoever does not manage the workspace, trying the analyst with a real provider, and knowing how old the data
  is ([#28](https://github.com/mixtolab/mixto-lab/issues/28)).
- **To fix:** [#31](https://github.com/mixtolab/mixto-lab/issues/31) and
  [#42](https://github.com/mixtolab/mixto-lab/issues/42).
- **Later:** the analyst queries the model on its own, answers with charts and keeps its conversations.

### Permissions and operation

- **Works:** a role for each person, sign-in with an identity provider, an audit log, and encrypted secrets. Whoever builds pages can use the
  data without changing it, ask for what is missing, and see how much each page is used.
- **Missing:** rules that decide which rows each person sees, edited from the screen. Today they are applied, but they are not written there.
- **Later:** roles of your own, alerts, sending pages, spending limits, and moving the configuration to another installation.

### Installing it

- **Works:** a server with one command, HTTPS and a daily backup; serverless; and a preview of a desktop app to download, signed for any Mac with an Apple chip, which
  updates itself.
- **Missing:** the desktop app for Windows and Linux, and opening a server from it, which is what phones need.
- **Later:** published versions of the server, a second factor, SAML, and separate environments to try and to publish.

### Writing and sharing outside

Not started: tables that are edited from a page, buttons that do something in another system, public links, pages inside another site,
comments and translated content.

## The project itself

Unstable tests ([#36](https://github.com/mixtolab/mixto-lab/issues/36)), tests that are missing
([#37](https://github.com/mixtolab/mixto-lab/issues/37)), and the tools of whoever contributes
([#38](https://github.com/mixtolab/mixto-lab/issues/38) and [#7](https://github.com/mixtolab/mixto-lab/issues/7)). The names of many tests are still in Spanish.

## What it will not do

- **Write in your sources.** Mixto Lab only reads them.
- **Send us anything.** Each installation is of whoever installs it, and we do not host one.
- **Notebooks of Python or R,** or data that change every second.

Security flaws are not listed here. They are reported [privately](../SECURITY.md) and told along with their fix.

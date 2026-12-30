# Technical decisions

Each technical decision goes as a short ADR in this folder, with its number, date and status. The
names are `NNNN-topic.md`. A decision that changes is not rewritten: another one is written and the
previous one becomes "replaced by".

Numbers are not reused. If one is missing from the list, another task that was being built in
parallel had it reserved and has not reached `main` yet.

Each decision tells the state on the day it was written. What appears as open may have been
closed afterwards: the code rules.

| No.  | Decision                                                        | Phase and task        |
| ---- | --------------------------------------------------------------- | --------------------- |
| 0001 | Technical base                                                  | F0 · 1                |
| 0002 | License                                                         | F0 · 1                |
| 0003 | Configuration, errors and logging                               | F0 · 3                |
| 0004 | Configuration database                                          | F0 · 4                |
| 0005 | Schema version in every saved document                          | F0 · 18               |
| 0006 | Permissions                                                     | F0 · 7                |
| 0007 | Authentication                                                  | F0 · 5                |
| 0008 | Languages, theme and app frame                                  | F0 · 8                |
| 0009 | First startup and closed sign-up                                | F0 · 6                |
| 0010 | Members and invitations                                         | F0 · 9                |
| 0011 | Audit                                                           | F0 · 10               |
| 0012 | Cache, files and scheduled tasks                                | F0 · 12               |
| 0014 | Secret encryption with key rotation                             | F0 · 11               |
| 0015 | Sign-in with an OIDC provider                                   | F0 · 13               |
| 0016 | Server mode deployment and daily backup                         | F0 · 14               |
| 0017 | Serverless mode deployment                                      | F0 · 15               |
| 0018 | End-to-end walks                                                | F0 · 16               |
| 0019 | Restore and rollback to the previous version                    | F0 · 19               |
| 0020 | Password recovery and sending email                             | F0 · 20               |
| 0021 | Recovery command from the console                               | F0 · 21               |
| 0022 | Connector contract                                              | F1 · 1                |
| 0023 | Connector conformance suite                                     | F1 · 2                |
| 0024 | Connections and their secrets                                   | F1 · 3                |
| 0025 | Network destinations of the connectors                          | F1 · 4                |
| 0026 | Postgres connector                                              | F1 · 5                |
| 0027 | Connection routes and screens                                   | F1 · 6                |
| 0028 | Datasets and their versions                                     | F1 · 12               |
| 0029 | Dataset editor and its routes                                   | F1 · 13               |
| 0030 | Query parser                                                    | F1 · 8                |
| 0031 | Query engine                                                    | F1 · 9                |
| 0032 | Data access contract                                            | F1 · 25               |
| 0033 | Materialization store with an isolated role                     | F1 · 16               |
| 0034 | Cancellation, queue and concurrency per connection              | F1 · 11               |
| 0035 | Warehouse connector with cost per read                          | F1 · 15               |
| 0036 | API connector                                                   | F1 · 18               |
| 0037 | Connection catalog and explorer                                 | F1 · 7                |
| 0038 | Result schema and change warning                                | F1 · 14               |
| 0039 | Multi-line secret in the form                                   | F1                    |
| 0040 | File reference with an upload screen                            | F1 · 17               |
| 0041 | Result cache                                                    | F1 · 10               |
| 0042 | Test deadlines                                                  | Maintenance           |
| 0043 | Invalidation, pre-warming, retention and audit                  | F1 · 19               |
| 0044 | Guide and template for writing a connector                      | F1 · 20               |
| 0045 | Shared cap of store connections and tests                       | Maintenance           |
| 0046 | Connector dependencies in the server image                      | F1                    |
| 0047 | Security checklist per phase (S3)                               | F1                    |
| 0048 | A migration already in main is not edited                       | Maintenance           |
| 0049 | Dependency chain in the check (S4)                              | F1                    |
| 0050 | Contrast of the factory theme                                   | F1                    |
| 0051 | `esbuild` without the flaw under `drizzle-kit`                  | F1                    |
| 0052 | Upload cleanup: race, analysis and wait                         | F1                    |
| 0053 | Cleanup of orphaned test databases and roles                    | F1                    |
| 0054 | The turn of the migrations                                      | F1                    |
| 0055 | File batches bounded by the converted value                     | F1                    |
| 0056 | Removing a connection without losing its data                   | F1                    |
| 0058 | Security headers and content policy                             | F1                    |
| 0059 | The deadline of each batch in the Postgres connector            | F1                    |
| 0060 | Account screen: password and sessions                           | F1                    |
| 0061 | Comparing the fingerprints of the applied migrations            | F1                    |
| 0062 | Generating migrations without stepping on those of main         | F1                    |
| 0064 | Files: each connection with its own tables                      | F1                    |
| 0065 | The serverless app compares the database on startup             | F1                    |
| 0066 | Second round of the connector contract                          | F1 · 26               |
| 0067 | The turn of the first startup                                   | F1                    |
| 0069 | Removal with its row and cut on cancel (with another change)    | F1                    |
| 0071 | The walks do not ask for a superuser                            | F1                    |
| 0072 | The body budget and the 503 in the API connector                | F1                    |
| 0073 | Deadline of the asynchronous driver and schema warning          | F1                    |
| 0074 | Credentials in free text in the log                             | F1                    |
| 0075 | The cache claim has an owner                                    | F1                    |
| 0076 | The watched `override` in `pnpm-workspace.yaml`                 | F1                    |
| 0077 | The audit is ordered by the database time                       | F1                    |
| 0078 | Version of the catalog index and trimming                       | F1                    |
| 0079 | When an upload completes, its start has to be text              | F1                    |
| 0080 | `client_encoding` and `extra_float_digits` in the store         | F1                    |
| 0081 | The app discovers the installed connectors by itself            | F1                    |
| 0083 | Whoever computes does not wait for renewals that do not respond | F1                    |
| 0084 | An instant is converted to UTC before checking the range        | F1                    |
| 0085 | The queue's cap is measured by the peak concurrency             | F1                    |
| 0086 | A connection cap for the whole test run                         | F1                    |
| 0087 | The image case travels with the connector                       | F1                    |
| 0088 | The database pool cuts off whatever does not respond            | F1                    |
| 0089 | End of day and leap seconds arrive                              | F1                    |
| 0090 | Run history and estimate before running                         | F1                    |
| 0091 | Queryable API connector: load and refresh                       | F1                    |
| 0092 | Tests that do not depend on how fast the machine is             | F1                    |
| 0093 | The image test runs unless known to be exempt                   | F1                    |
| 0094 | Connector code is always loaded from its `src/`                 | F1                    |
| 0095 | Online spreadsheet connector                                    | F1                    |
| 0096 | Common passwords and hash cost                                  | F1                    |
| 0097 | The cache in Redis                                              | F1                    |
| 0098 | The gate releases a stalled process's admission by itself       | F1                    |
| 0100 | The connector declares which uploads are text                   | F1                    |
| 0102 | The waiting notice and test cases verified as set up            | F1                    |
| 0104 | The slot queue receives its wait from outside                   | F1                    |
| 0105 | A table's file is recorded with its load                        | F1                    |
| 0106 | The contract checks the limits before the connector             | F1                    |
| 0107 | Real-service suites are not skipped silently                    | F1                    |
| 0108 | A remote file, read like an uploaded one                        | F1                    |
| 0109 | The result cache timestamps at the start, in one place          | F1                    |
| 0110 | The walkthroughs drop the read roles they create                | F1                    |
| 0111 | Stale-while-revalidate, and the catalog in the editor           | F1                    |
| 0112 | Maximum lifetime, per-account cap and the previous session      | F1                    |
| 0113 | Key rotation in the audit log, and a key inventory              | F1                    |
| 0114 | Load test, queue and limit per person                           | F1                    |
| 0115 | Tests that do not depend on machine speed (2)                   | F1                    |
| 0116 | One cleanup row per day, no prewarming without a value          | F1                    |
| 0117 | Reauthenticating before viewing and closing sessions            | F1                    |
| 0118 | A long query takes its turn in its connection's queue           | F1                    |
| 0119 | The test gate from main                                         | F1                    |
| 0120 | TLS on the installation's connections                           | F1                    |
| 0121 | Installation services are off limits to connections             | F1                    |
| 0122 | Security log: sign-ins, sign-outs, failures, 403s               | F1                    |
| 0123 | The process console goes through the log                        | F1                    |
| 0124 | How each F1 acceptance criterion is measured                    | F1                    |
| 0125 | Rate limit: OIDC and connection tests                           | F1                    |
| 0126 | The app logo and the tab icons                                  | F1                    |
| 0127 | The space home page, by permission and progress                 | F1                    |
| 0128 | Spreadsheet dates, by cell format                               | F1                    |
| 0129 | The trace of a package that did not finish                      | F1                    |
| 0130 | Those who wait receive the calculation they waited for          | F1                    |
| 0131 | Unencrypted Redis only where declared                           | F1                    |
| 0132 | Portability is measured by combination                          | F1                    |
| 0133 | Someone without an account does not block the two sign-ins      | F1                    |
| 0134 | The cut by deadline reaches the server                          | F1                    |
| 0135 | The day of a cleanup sum is not one already closed              | F1                    |
| 0136 | Each API route asks for its permission                          | Pass                  |
| 0137 | Visual test of chart libraries                                  | F2 · 1                |
| 0139 | Checks of the pass: not looking is not green                    | Pass                  |
| 0140 | Checks of the documents and the walks                           | Pass                  |
| 0141 | Design system, theme as differences and its loading             | F2 · 24               |
| 0142 | The chart layer, the only door to ECharts                       | F2 · 2                |
| 0143 | The logo in black or white, without brand color                 | Fix                   |
| 0144 | The factory font is Outfit, served from the app                 | -                     |
| 0145 | The root failure of an unavailable in the API connector         | Fix                   |
| 0146 | Mockup of the look: two directions and their contrast           | D2                    |
| 0147 | SVG drawings, in client components                              | F2                    |
| 0148 | Verifying by using the app and a feature map                    | Pass                  |
| 0149 | The factory theme takes the values of Tinta                     | Fix                   |
| 0150 | Evidence of use in the PR and one rule per finding              | Verification          |
| 0151 | The page document, version 1                                    | F2 task 3             |
| 0152 | The reference data generator                                    | F2 · 27               |
| 0153 | The deadline is checked with the clock that counts it           | Fix                   |
| 0155 | A single slash between the address and the service path         | Fix                   |
| 0156 | A path does not go up a folder, not even encoded                | Fix                   |
| 0157 | The widget contract, its registry and its suite                 | F2 · 4                |
| 0158 | In a full queue, the deadline only catches a hang               | Fix                   |
| 0159 | Saved pages: versions, publishing and references                | F2 · 5                |
| 0160 | The shape engine over cached results                            | F2 · 6                |
| 0161 | Base components in `@mixto/ui` and their live catalog           | F2 · 25               |
| 0162 | Period comparison and its two alignment rules                   | F2 · 7                |
| 0163 | The document rejects the shapes the engine does not apply       | Fix                   |
| 0164 | The single format function                                      | F2 · 11               |
| 0165 | Tests run without the turbo cache                               | Fix                   |
| 0166 | The page viewer and widgets from the installation               | F2 · 9                |
| 0167 | Origins of a cap and test of the sensitive paths                | Fix                   |
| 0168 | The tests that failed by themselves on a loaded machine         | Fix                   |
| 0169 | The marks of a time axis, in the workspace's zone               | Fix                   |
| 0170 | A hang is cut by a signal; a death is named                     | Fix                   |
| 0171 | PR trains and frozen maintenance                                | Method                |
| 0172 | The viewer walks do not assume where the page is                | Fix                   |
| 0173 | Indicator widgets and a mold for adding a widget                | F2 · 12               |
| 0175 | Shapes run in separate threads                                  | Fix                   |
| 0176 | The dataset says which date the range filters                   | Fix                   |
| 0177 | Publishing runs the shape engine over the columns               | Fix                   |
| 0178 | Page variables: address and preference                          | F2 · 10               |
| 0179 | Tree C only receives the tests main can run                     | Fix                   |
| 0180 | Creating the journal is decided by what was left                | Fix                   |
| 0181 | A reader's cells do not hold on to their chunk                  | Fix                   |
| 0182 | The state panel takes the widget's cell                         | Fix                   |
| 0183 | The batch data route                                            | F2 · 8                |
| 0184 | What the widgets share, in `@mixto/widgets-kit`                 | Fix                   |
| 0185 | Variables in the batch data route                               | F2 · 8                |
| 0186 | Sparkline thickness and layout measures                         | Fix                   |
| 0187 | A single reader of a zone's time, in core                       | Fix                   |
| 0188 | The gap tests hold back the writing of `pg_type`                | Fix                   |
| 0189 | The shape engine works by columns                               | Fix                   |
| 0190 | `pnpm-lock.yaml` changes in parallel, goes in one by one        | Orchestrator          |
| 0191 | The table widgets: the table and the ranking list               | F2 · 13               |
| 0192 | Series widgets: line, bars and combo                            | F2 · 14               |
| 0193 | Composition and relationship widgets                            | F2 · 15               |
| 0194 | Charts inside a widget                                          | F2 14 and 15          |
| 0195 | A widget's events, controls and navigation                      | F2 · 17               |
| 0197 | The Mac's test servers are native                               | -                     |
| 0198 | Redesign of the page and its widgets: a new base                | -                     |
| 0201 | The distribution step looks at everything in one statement      | Fix                   |
| 0202 | `activeWork()` of the Postgres harness: only the connector      | -                     |
| 0204 | What the label of a mark says                                   | F2 · 15               |
| 0205 | The click on a point of a chart                                 | F2 · 17               |
| 0206 | The gate keeps the output of a test that fails                  | Fix                   |
| 0207 | Tests spend the CPU that what they test needs                   | Part                  |
| 0208 | Content and structure: text as blocks                           | Task 18 F2            |
| 0209 | The bullet indicator and the highlighted number with text       | Task                  |
| 0210 | The declarative chart                                           | F2 · 16               |
| 0212 | Images from another origin go through the app                   | Fix                   |
| 0213 | The factory theme becomes the new base                          | -                     |
| 0214 | The scales of the new base                                      | -                     |
| 0215 | The chart layer follows the rules of the base                   | -                     |
| 0216 | The forbidden word list does not travel in the repo             | Publishing            |
| 0218 | A text is never the key of a plain object in charts             | Fix                   |
| 0219 | Sales abroad and more destinations for test data                | Part of F2 27         |
| 0221 | JSON files as a source                                          | F1b · 1               |
| 0222 | The design system: factory values                               | Design                |
| 0223 | Each column says its currency or its unit                       | The team, 26-Dec      |
| 0224 | Decimal mark and date order of a file                           | F1b                   |
| 0225 | Data model contract                                             | F5a · 1               |
| 0226 | Large tables are summarized at the source                       | F2 38                 |
| 0227 | The data model schema in code                                   | F5a · 1               |
| 0228 | Formula language contract                                       | F3 · 23               |
| 0229 | The format of numbers and dates is chosen, not assumed          | The team, 26-Dec      |
| 0230 | The product is called Mixto Lab                                 | Publishing            |
| 0231 | What arrives over the network is copied on arrival              | Fix                   |
| 0232 | A workspace's time zone goes by its name                        | Review                |
| 0233 | MySQL and compatible: the connector and read only               | F1b · 2               |
| 0234 | No queries with accounts that reach the server                  | F1 · arreglo          |
| 0235 | The walks take free ports                                       | Minor, another change |
| 0236 | The page editor: document, gallery and preview                  | Task 21 F2            |
| 0237 | The engine that computes with the data model                    | F5a · 2               |
| 0238 | An old load is still read as it was read                        | Review                |
| 0239 | Saving, publishing and verifying the data model                 | F5a · 3               |
| 0240 | The frame of the screens                                        | The team, 26-Dec      |
| 0241 | Searching, filtering and picking in a table is the viewer's     | The team, 27-Dec      |
| 0243 | The table summarizes what is seen; the page picks the cell      | The team, 27-Dec      |
| 0244 | Creating or changing a connection counts as testing it          | Fix                   |
| 0245 | Without deleting the session there is no sign-out               | Fix                   |
| 0246 | Widgets ask the model                                           | F5a · 6               |
| 0250 | The data model, version 2: formulas and rate date               | F3 · 23               |
| 0251 | The engine computes the formula measures                        | F3 · 23               |
| 0252 | Renaming, duplicating and deleting a page                       | F2 37                 |
| 0253 | SQL Server: read only by permissions and exact decimals         | F1b · 3               |
| 0254 | The running total inside a formula                              | F3 · 23               |
| 0255 | Comparing periods in the data model                             | F5a · 4               |
| 0256 | The model editor on screen                                      | F5a · 5               |
| 0257 | Changes to a page: operations with their inverse                | F3 · 1                |
| 0258 | The agents' tool contract and its suite                         | F2b · 1               |
| 0259 | The agents' keys: create, expire and revoke                     | F2b · 2               |
| 0260 | The GitHub CI, green and ready for a public repo                | -                     |
| 0261 | Averages and ratios are written short                           | Formats               |
| 0262 | The agents' door: an MCP server over HTTP                       | F2b · 3               |
| 0263 | The test threads start already compiled                         | -                     |
| 0264 | A figure says how much it changed, against what and how         | -                     |
| 0265 | Calculations over large tables use the date index               | F3 · 23               |
| 0266 | Formulas in MySQL: a calculation that does not fit fails        | F3 · 23               |
| 0267 | MariaDB summarizes large tables at the source                   | F3 · 23               |
| 0268 | The discovery tools                                             | F2b · 5               |
| 0269 | Saved datasets: a copy that changes all at once                 | F4 · 3                |
| 0270 | Formulas in MariaDB                                             | F3 · 23               |
| 0271 | What an agent receives from the data                            | F2b · 6               |
| 0272 | Data models read the saved copies                               | F5a · 7               |
| 0273 | Column classes are marked in the dataset page                   | F4 · 38               |
| 0274 | A formula written in a widget                                   | F3 · 23               |
| 0275 | Datasets that read from other saved datasets                    | F4 · 4                |
| 0276 | A saved theme remembers its factory theme                       | -                     |
| 0277 | No commit goes out with the wrong email                         | Publishing            |
| 0278 | MongoDB is loaded, and reached through the network gateway      | F1b · 5               |
| 0279 | The SQL Server catalog asks per table                           | F1b · 3               |
| 0280 | An agent creates and changes page drafts                        | F2b t7                |
| 0281 | The switch, the limits and the activity of agents               | F2b · 12              |
| 0282 | Without a requested order, an agent sees groups by key          | -                     |
| 0283 | Comparing periods inside a formula                              | F3 · 23               |
| 0284 | The formula editor                                              | F3 · 27               |
| 0285 | The SQL Server account has to see its permissions               | F1b · 3               |
| 0286 | Warnings of an unencrypted or unqueried connection              | F1b · 3               |
| 0287 | How many values each source accepts                             | F1b · 3               |
| 0288 | SQL Server summarizes in the source                             | F1b · 3               |
| 0289 | The model picks the summary table by itself                     | F5a · 7               |
| 0290 | Public text is written in English                               | Publishing            |
| 0291 | Formulas are computed in SQL Server                             | F1b · 3               |
| 0292 | The page controls and filters follow the sample                 | The team, 28-Dec      |
| 0293 | The gateway asks which servers a name has                       | F1b · 5               |
| 0294 | An icon with `currentColor` is painted by the theme             | F1 · 6                |
| 0295 | An address field says what it accepts                           | Connectors            |
| 0296 | The published page looks like the approved sample               | The team, 28-Dec      |
| 0297 | Comparing is one switch that names the year                     | The team, 28-Dec      |
| 0298 | Sharing a page copies its address                               | The team, 28-Dec      |
| 0299 | Favorite pages are marks of each person                         | The team, 28-Dec      |
| 0300 | The analyst on the screen: a first slice                        | The team, 28-Dec      |
| 0301 | The tests run on several machines at once                       | The team, 29-Dec      |
| 0302 | The content of a cell arrives                                   | The team, 29-Dec      |
| 0303 | A desktop app with everything inside                            | The team, 29-Dec      |
| 0304 | A page with sample data                                         | The team, 29-Dec      |
| 0305 | The whole app moves with one voice                              | The team, 29-Dec      |
| 0306 | The home says how things are                                    | The team, 29-Dec      |
| 0307 | A summary is checked against its detail                         | The team, 29-Dec      |
| 0308 | The desktop app keeps itself up to date                         | The team, 29-Dec      |
| 0309 | The datasets of a page wait their turn                          | The team, 29-Dec      |
| 0310 | Main does not test the same code twice                          | The team, 29-Dec      |
| 0311 | A page that answers before it is read                           | The team, 29-Dec      |
| 0312 | A comparison is calculated like the figure it goes with         | The team, 29-Dec      |
| 0313 | The speed of a page is measured on a reference page             | The team, 30-Dec      |
| 0314 | The desktop app is signed for any Mac                           | The team, 30-Dec      |
| 0315 | A saved copy calculates the shapes, and its rows do not travel  | The team, 30-Dec      |
| 0316 | Each test machine does only its own work                        | The team, 30-Dec      |
| 0317 | An agent is connected by following the screen                   | The team, 30-Dec      |
| 0318 | The agents screen answers who gets in and how far               | The team, 30-Dec      |
| 0319 | A newer version is announced inside the app                     | The team, 30-Dec      |
| 0321 | Who merges with the button of GitHub is not looked at           | The team, 30-Dec      |
| 0322 | A deleted page leaves the list at once                          | The team, 30-Dec      |
| 0334 | An expression takes time in proportion to its text              | Maintenance           |

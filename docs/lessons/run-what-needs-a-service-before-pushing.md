# Run what needs a service before pushing: here it is skipped, and says nothing

Date: 2027-01-02

**What happened.** Everything passed on the computer of whoever made it, and on GitHub the random questions asked to MySQL, MariaDB and SQL Server
found a real failure of the engine, and the connector of MongoDB a text that had changed.

**Cause.** Without `TEST_MYSQL_URL` and its siblings those tests are skipped, and a run with skipped tests ends well.
The engine and the texts of the connectors had been changed without bringing any of those databases up.

**Since then.** Before pushing a change of `packages/query`, of `packages/connector-kit` or of a connector, its databases are brought up
and their tests are run. What could not be run is said in the pull request.

**Guarded by.** The CI, which brings them all up. `scripts/check-against-main.mjs` names the ones that did not answer, under «Not checked».

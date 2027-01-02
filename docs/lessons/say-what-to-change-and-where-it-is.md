# Say what to change, and where it is

Date: 2027-01-02

**What happened.** Connecting a database of the same computer failed with «The connection is badly configured: check its data». All
the data was right: the server did not encrypt, and that is chosen in a fold that was closed. The reason was only in the
original message of the source, in English.

**Cause.** The connector had recognized the failure and said so in a sentence for the log. The screen only gets the class of the
error, and that of a badly written server is the same. What to do was possible to say from before, and only one of the four
databases did it, in one of its cases.

**Since then.** A failure the connector recognizes brings its help: what happens, what to choose and where it is. The four
databases share it, also when the server is the one that demands encryption, which was told as a wrong password.

**Guarded by.** `apps/web/src/server/encryption-help.test.ts`, that compares the words with the form of every database that lets
encryption be chosen, and `packages/connector-postgres/src/errors.test.ts`.

# Write in a test what is expected, and not a name that the code of before does not have

Date: 2027-01-02

**What happened.** Two tests asked that MongoDB and SQL Server say what to change when the encryption does not match. They also passed with
the code that said nothing.

**Cause.** They compared the help with a constant of the same change: `expect(help).toBe(NOT_ENCRYPTED_HELP)`. In the code of before
neither existed, and a name that is not in a module is `undefined` in a test, not an error. Nothing was compared with nothing.

**Since then.** What a test expects is written in it: a piece of the text that is read, a number, a shape. A constant of the change is good to
build what is given to the code, not to say what has to come out.

**Guarded by.** `scripts/check-against-main.mjs`, which runs each new test with the code of before, and says which ones pass.

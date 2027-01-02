# A stopwatch looks much more often than what it measures

Date: 2027-01-02

**What happened.** Two changes that saved 200 ms each did not show in the time of the page, and one seemed to make it slower.

**Cause.** The script waited with the assertions of the browser library, which look again every 100 ms at first and then every 500. Every
time came out rounded up to the next look.

**Since then.** What measures a page looks every 15 ms, says each lap and not only the middle one, and compares both versions one right
after the other, with the load of the computer written next to them.

**Guarded by.** Nothing yet: those scripts belong to each measurement and are not in the repository.

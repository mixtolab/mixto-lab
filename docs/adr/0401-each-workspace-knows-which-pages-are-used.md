# 0401. Each workspace knows which of its pages are used

Date: 2027-01-01. Status: accepted. It keeps the promise of SR-04
([checklist](../security/checklist.md)): nothing of this leaves the installation.

## Context

A workspace fills up with pages. After a year nobody knows which ones are still looked at, so nobody
dares to delete any, and whoever arrives cannot tell the good one from the three that were tried
before it. Mixto Lab did not know either: it kept the queries it ran, which say what data was asked for and not
that someone opened a page, since a page served from the cache runs none.

The same happened with people. Whoever reviews who has access could see when each one joined and not
whether they still come.

## Decision

- **Each opening of a published page is a row**: which page, who, when, and how long the data of its
  widgets took to arrive. It is noted by the page that is already on screen, when its data arrive or
  on leaving before that.
- **Only what a person looks at counts.** The editor, its preview and the gallery do not, nor does an
  agent, nor a tab opened behind until it is looked at. Opening the same page again within a minute is
  reloading it, not another opening.
- **Before counting, nothing is known, and it is said so.** The workspace keeps since when it counts
  (`usage_since`). The screen only offers the limits that time can answer: in the first week, none.
- **Openings are kept for 90 days.** The last one of each page stays after that, without its person: it
  only says since when nobody opens it.
- **The screen is for whoever builds pages** (`page.edit`) and says how many people opened each one,
  never who. Its answer is a sentence («Nobody opened 19 of 64 pages in 30 days»), a drawing where
  each page falls by its last opening, and the list of those left behind, with what can be done with
  each. From that list one goes to the editor, so that reviewing a page does not count as using it.
- **A member has the time they last came in**, to the hour. Only whoever manages members sees it. It is
  said in the list only when it has been three months: that is the access to review.

## Options that were left out

- **Noting it when the server draws the page.** The app prepares the pages behind each link on screen, and
  the list links to all of them: every page would look opened every time someone saw the list.
- **Counting from the query history.** A page that comes from the cache leaves no query, and the most used
  ones are the ones that come from the cache.
- **Keeping only a counter per page and day.** It is smaller, and it cannot say how many different people
  there are, which is what tells a page a team uses from one that a single person reloads.
- **Saying who opened each page.** It answers no question about the page, and it turns a screen to tidy up
  into one to watch people.
- **Choosing how long it is kept.** Nobody has asked for it, and 90 days is what the query history keeps.
- **Deleting, or hiding, unused pages by itself.** A page for the yearly close is opened once a year. It is
  shown, and a person decides.

## Consequences

- With 500 pages and 1,350,000 openings (500 people who open 30 pages a day, for 90 days), noting one takes
  0.4 ms, the screen asks for everything in 0.54 s and the daily cleanup takes less than a second. The
  table takes 311 MB. Measured on a laptop with PostgreSQL 16.
- The note goes on its own after the page is drawn. If it is lost, because the network fails or a blocker
  stops it, the page is seen just the same and that opening is not counted.
- A page published before counting began and never opened since says «Not opened», without claiming that
  nobody ever did: the date the counting began is in the text above while it is less than six months old.
- It does not say yet which widgets of a page are looked at, nor the use across several installations.

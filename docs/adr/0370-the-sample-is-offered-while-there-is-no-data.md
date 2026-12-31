# 0370. The sample is offered while there is no data, and it is made once

Date: 2026-12-31. Status: accepted.

## Context

The page with sample data (ADR 0304) was offered only while the workspace had no pages. Someone who had just
made their account created an empty page first, and the offer was gone from the whole app: neither the home,
nor the list of pages, nor the connections said it existed. What was missing was not a page, but data to
put in it.

Asking for it twice, from two tabs, left two connections, two datasets and two pages without a word.

## Options

1. **Offer it in «New», in the top bar.** That menu has only links, and to know whether to show it every screen
   of the workspace would ask the database for it.
2. **A mark in the database on what the sample creates.** It is exact, but the samples that already exist do
   not have it, and ADR 0304 wants nothing special about them.
3. **The home while there is no data, and the screen where a page is created, always.**

## Decision

Option 3.

- **The home offers it while there is no page or no data** (neither a connection nor a dataset). With pages, it goes
  under their list. There, «Connect more data» says «Connect your data» if there is no source yet.
- **«New page» offers it at any time, also with data of one's own**, until the workspace has it. It is where
  every way of making a page leads: the home, the list, «New» and the search box.
- **To whom has not changed**: whoever can connect sources, write queries and edit pages.
- **It is made once.** If its page is there, asking again opens it. If two ask at the same time, the one that
  finishes second is undone and is taken to the page of the first.
- **It is recognized by what a rename does not change**: the name its file was uploaded with and the address
  of its page, which has to read that data. A page of one's own called the same is not taken for it.
- **If only its page was deleted, it is offered again, and it says so**: the data of the earlier one is still in
  Connections, and the new one brings its own under other names.

This replaces, of ADR 0304, when it is offered. The rest stands.

## What is missing

- The sample comes out in the language of whoever asks for it, and its dates in the format of the workspace
  (ADR 0229). With the screen in one language and the format of another, a page says both: «Goals this
  quarter» and «5 de oct al 27 de dic». It happens in every page, not only in this one. Making the sample in the
  language of the format was tried and taken out: the sentences the widgets write follow the screen, and
  more was mixed than before.
- Two who ask in different languages and finish within the same instant get one each: only the address,
  which is not the same in both, is kept apart by the database.

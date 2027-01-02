# 0461. Thousands of millions go on in millions where the language counts them so

Date: 2027-01-02. Status: accepted. It completes the short form of a figure
([ADR 0164](0164-a-single-format-function.md)).

## Context

The short form of a figure is that of the platform for each language. In English ten thousand million is «11B», and in Brazil
«11 bi». Spanish has no short word for it: up to ten thousand it says «1657,1 M», and from there on it puts two together, «11 mil M».
With two digits left, two months that are 10,028 and 10,982 million apart were «$10 mil M» and «$11 mil M», and nobody who reads
figures in Spanish writes them that way. Catalan has the same («11 kM»). Galician already goes on in millions.

## Decision

- **Where a language counts a thousand million in millions, the millions go on** up to its next word, with their thousands apart:
  «$10.982 M».
- **It is asked of the language**, by what it writes for a million and for a thousand million. No list of languages is kept.
- **Without decimals of its own it has none**: four digits or more already say enough. Whoever chose how many gets them.

## Consequences

- Figures from a thousand to ten thousand million change too: «1657,1 M» is «1.657 M».
- English, Portuguese, French, German, Italian, Japanese and Hindi write the same as before.

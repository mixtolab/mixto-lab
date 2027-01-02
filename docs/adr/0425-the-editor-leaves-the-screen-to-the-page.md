# 0425. The editor leaves the screen to the page

Date: 2027-01-02. Status: accepted.

## Context

With the page already dense (ADRs 0421 to 0424), its editor was not. At 1440×900 the first widget
started 221 px down and the page had 1,040 px of width: whoever arranges a page saw less of it than
whoever reads it. Part of that height said twice what the bar already says, the title, and part was a
gap left by a place for notices that had none.

The panel of a widget showed six figures and two settings: each figure took two lines, each value had
its name over it and each switch measured 40 by 24.

## Decision

- **The bars measure what those of the page do**: 44 px for what is being edited and 40 for what is
  chosen. The narrow menu measures 52 and the data, 256.
- **The title of the page goes once, in the bar.** In the page it is still there for whoever hears it.
  Its description is seen, because whoever reads the page sees it.
- **A value of the panel goes beside its name**, where there are 256 px for the two. It goes under it
  where there are not, and when what is chosen is longer than 20 letters or has several lines, because
  cut it would not say what was chosen.
- **A figure of a list takes one line**: its name and, at the end, what it is.
- **With a finger nothing shrinks.** All of this is from 768 px on; under it, what is touched measures
  what it did.
- **The years under the months go once**, where each one starts. Repeated under each month they were
  read as one more row of figures.

At 1440×900 the first widget starts 96 px down and the page has 1,108 px of width.

## Options that were left out

- **To hide the data until they are asked for**: it is the first thing used to make a chart.
- **Two columns of values in the whole panel**: the names do not fit, and a name that is cut is a
  setting nobody finds.

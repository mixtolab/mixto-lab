# Look for a new choice in every widget that draws the same, and give it its control

Date: 2026-12-30

**What happened.** A line could be made straight or curved in the line chart and not in the other four
widgets that draw lines. When it reached them, it could only be changed by editing their code.

**Cause.** The choice was added where it was asked for, without looking for who else draws a line, and it
was called finished with the option saved and no control on screen.

**Since then.** A choice is shared by the widgets that draw the same thing, and is finished when it is
changed from the panel. What a panel cannot change yet, it says (ADR 0338).

**Guarded by.** `packages/widgets/src/panel.test.ts`: a panel that leaves an option out without saying so is
rejected. That every widget that draws the same has the same choice is still looked at by hand.

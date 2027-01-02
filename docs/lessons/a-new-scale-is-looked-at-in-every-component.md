# A new scale is looked at in every component

Date: 2027-01-02

**What happened.** The sizes of the app were changed in five steps, and the reference pictures of the components stayed
with the old ones: the 120 of a Mac failed, and GitHub would have stopped the branch. Looking at each one before taking it
again, two did not come from the scale. The icon of a notice was lower than its title, and on a phone the square of the
workspace was a third bigger than the symbol and the picture it goes between.

**Cause.** Each step ran the walks of the screens it touched and not the two of the components, which are where every
piece is seen at once. And both pieces had a measure written by hand that used to match another one: the icon had the
height of a line of 20 px, which is 18 now, and the square kept a second size that only a phone used.

**Since then.** What changes a size of the scale runs `componentes` and `componentes-telefono` in the same change, and its
pictures are looked at, the old one beside the new one, before they are taken again. An icon beside a text that may take
several lines is as high as one of them (`h-[1lh]`), and is not pushed down by hand. The initial of a name has one size.

**Guarded by.** `apps/web/e2e/componentes.spec.ts` and `apps/web/e2e/componentes-telefono.spec.ts`: they fail with the old
pictures, and measure the icon of a notice against its title.

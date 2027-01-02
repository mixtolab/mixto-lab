import { describe, expect, it } from "vitest";
import { buttonClass, chipClass, iconButtonClass } from "./classes";

/**
 * A button has the height of one line, so its text takes one: with two, half of it was drawn outside
 * (the «Copy link» of an invitation, beside its field). A long name is cut in its own `<span>`.
 */
describe("the text of a button", () => {
  const sizes = ["default", "small"] as const;
  const variants = ["primary", "secondary", "ghost", "danger"] as const;
  it.each(
    sizes.flatMap((size) => [
      ...variants.map((variant) => [`${variant} ${size}`, buttonClass(variant, size)] as const),
      [`icon ${size}`, iconButtonClass("ghost", size)] as const,
      [`chip ${size}`, chipClass(false, size)] as const,
    ]),
  )("%s takes one line and never more than the room there is", (_, classes) => {
    const all = classes.split(" ");
    expect(all).toContain("whitespace-nowrap");
    expect(all).toContain("max-w-full");
  });
});

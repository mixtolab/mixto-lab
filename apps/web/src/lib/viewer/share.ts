/**
 * Sharing a page (ADR 0298): what is shared is its address, which already names every filter
 * (ADR 0178). Nothing else leaves: whoever opens it needs their own account and permission, and
 * gets their own rows and columns.
 */

export interface ShareTarget {
  writeText(text: string): Promise<void>;
}

/**
 * Copies the address. `"manual"` when the browser will not: with no secure context there is no
 * clipboard, and the person copies it from the screen.
 */
export async function copyAddress(
  clipboard: ShareTarget | undefined,
  address: string,
): Promise<"copied" | "manual"> {
  if (clipboard === undefined) return "manual";
  try {
    await clipboard.writeText(address);
    return "copied";
  } catch {
    return "manual";
  }
}

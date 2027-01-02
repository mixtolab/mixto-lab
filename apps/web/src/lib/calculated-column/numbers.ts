/** A number as people write it where they live, and as a formula keeps it: `-1234.5`. */

interface Writing {
  readonly group: string;
  readonly decimal: string;
  /** Its digits, from 0 to 9. */
  readonly digits: readonly string[];
}

function writingOf(locale: string): Writing {
  const format = new Intl.NumberFormat(locale, { useGrouping: true, minimumFractionDigits: 1 });
  const parts = format.formatToParts(1234567.8);
  const plain = new Intl.NumberFormat(locale, { useGrouping: false });
  return {
    group: parts.find(({ type }) => type === "group")?.value ?? "",
    decimal: parts.find(({ type }) => type === "decimal")?.value ?? ".",
    digits: Array.from({ length: 10 }, (_, digit) => plain.format(digit)),
  };
}

const MINUS = /^[-\u2212\u2013]/;
const SPACES = /[\s\u00a0\u202f'\u2019]/g;

/**
 * The number that was written, or `null` if it is not one. What groups the thousands there is left out only where it does
 * group them: «1.500» is fifteen hundred in Chile, and «1.5» is one and a half in both.
 */
export function readNumber(text: string, locale: string): string | null {
  const { group, decimal, digits } = writingOf(locale);
  const written = text.trim();
  const negative = MINUS.test(written);
  let rest = written.replace(MINUS, "").replace(SPACES, "");
  digits.forEach((digit, value) => {
    rest = rest.replaceAll(digit, String(value));
  });
  const mark = group.replace(SPACES, "");
  const [whole = "", ...after] = rest.split(decimal);
  const grouped =
    mark !== "" &&
    after.length <= 1 &&
    whole.includes(mark) &&
    whole.split(mark).every((part, at) => (at === 0 ? /^\d{1,3}$/ : /^\d{2,3}$/).test(part)) &&
    /\d{3}$/.test(whole);
  const plain = grouped
    ? [whole.replaceAll(mark, ""), ...after].join(".")
    : rest.replace(/^(\d*)[.,\u066b](\d*)$/, "$1.$2");
  const [, integer = "", decimals = ""] = /^(\d*)(?:\.(\d*))?$/.exec(plain) ?? [];
  if (integer === "" && decimals === "") return null;
  const kept = decimals.replace(/0+$/, "");
  const number = `${integer.replace(/^0+(?=\d)/, "") || "0"}${kept === "" ? "" : `.${kept}`}`;
  return negative && number !== "0" ? `-${number}` : number;
}

/** That number as it is written there, without grouping it: it is going to be changed. */
export function writeNumber(number: string, locale: string): string {
  const { decimal, digits } = writingOf(locale);
  return number.replace(/[.\d]/g, (sign) =>
    sign === "." ? decimal : (digits[Number(sign)] ?? sign),
  );
}

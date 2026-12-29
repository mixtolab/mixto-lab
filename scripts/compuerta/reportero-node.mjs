// The node:test reporter for the figures against main (K1, ADR 0139): TAP does not say which line a
// test that passed is on. Writes one line of JSON per finished test (`describe` groups are not
// tests), with its full name, its status and its line.
export default async function* reporterWithLines(events) {
  const stack = [];
  for await (const { type, data } of events) {
    if (type === "test:start") {
      stack.length = data.nesting;
      stack[data.nesting] = data.name;
    } else if ((type === "test:pass" || type === "test:fail") && data.details?.type !== "suite") {
      let status = type === "test:pass" ? "passed" : "failed";
      if (data.skip !== undefined && data.skip !== false) status = "skipped";
      else if (data.todo !== undefined && data.todo !== false) status = "todo";
      const name = [...stack.slice(0, data.nesting), data.name].join(" > ");
      yield `${JSON.stringify({ name, status, line: data.line ?? null })}\n`;
    }
  }
}

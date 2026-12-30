/**
 * The address of an image of a widget: it says which widget, which option and which row, never the
 * address of the image, which the server reads (ADR 0212). It carries the variables it is drawn with,
 * as data.
 */
export function imageSourceOf(
  imagesUrl: string,
  versionId: string,
  variables: Readonly<Record<string, unknown>>,
): (widget: string, image: string, row?: number) => string {
  const vars = JSON.stringify(variables);
  return (widget, image, row) => {
    const query = new URLSearchParams({ version: versionId, widget, image });
    if (row !== undefined) query.set("row", String(row));
    if (vars !== "{}") query.set("variables", vars);
    return `${imagesUrl}?${query.toString()}`;
  };
}

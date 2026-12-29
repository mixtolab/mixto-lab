/** A connector's icon as the server writes it: who paints it, and that its SVG is only an image. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectorIcon } from "./connector-icon";

const icon = (attributes: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${attributes}><path d="M4 4h16"/></svg>`;
const render = (svg: string | undefined) => renderToStaticMarkup(<ConnectorIcon svg={svg} />);

describe("connector icon", () => {
  it.each(["currentColor", "currentcolor"])(
    "an icon that uses %s is painted by the theme",
    (ink) => {
      const html = render(icon(`fill="none" stroke="${ink}"`));
      expect(html).not.toContain("<img");
      expect(html).toContain('fill="currentColor"');
      // The rectangle takes the shape of the connector's drawing through this very mask.
      const id = /<mask id="([^"]+)"/.exec(html)?.[1];
      expect(id).toBeTruthy();
      expect(html).toContain(`mask="url(#${id})"`);
      expect(html).toContain('mask-type="alpha"');
    },
  );

  it("two icons on the same page do not share a mask", () => {
    const svg = icon('stroke="currentColor"');
    const html = renderToStaticMarkup(
      <>
        <ConnectorIcon svg={svg} />
        <ConnectorIcon svg={svg} />
      </>,
    );
    const ids = [...html.matchAll(/<mask id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("an icon with its own colors keeps them", () => {
    const html = render(icon('fill="#c2410c"'));
    expect(html).toContain("<img");
    expect(html).not.toContain("<mask");
    expect(html).toContain(encodeURIComponent("#c2410c"));
  });

  it("without an icon it draws the common one", () => {
    expect(render(undefined)).not.toContain("data:image");
  });

  it.each(['stroke="currentColor"', 'fill="#c2410c"'])(
    "what the SVG carries never becomes part of the page, nor writes a style (%s)",
    (attributes) => {
      const html = render(
        icon(attributes).replace("<path", '<script>alert(1)</script><path style="color:red"'),
      );
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<path");
      expect(html).not.toContain("style=");
    },
  );
});

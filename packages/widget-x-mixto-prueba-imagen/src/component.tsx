import type { WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";

/**
 * One image per row, from the `photo` column, and the one written in `logo`. All through
 * `images.src`: the browser only calls its own origin (ADR 0212). The mark is looked for by the
 * tests.
 */
export default function TestImage({ data, options, images }: WidgetViewProps<ReactNode>) {
  if (!data || !images) return null;
  const logo =
    options !== null && typeof options === "object" ? Reflect.get(options, "logo") : undefined;
  return (
    <div data-mx-marker="mx-marca-prueba-imagen" className="flex flex-wrap gap-2">
      {typeof logo === "string" && logo !== "" ? (
        <img data-mx-image="logo" src={images.src("logo")} alt="" className="size-8" />
      ) : null}
      {data.main.rows.map((_, i) => {
        // The own-origin address names the row: it serves as key.
        const src = images.src("photo", i);
        return <img key={src} data-mx-image="photo" src={src} alt="" className="size-8" />;
      })}
    </div>
  );
}

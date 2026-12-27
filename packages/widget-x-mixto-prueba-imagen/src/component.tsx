import type { WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";

/**
 * Una imagen por fila, de la columna `photo`, y la escrita en `logo`. Todas por `images.src`: el
 * navegador solo llama al propio origen (ADR 0212). La marca la buscan las pruebas.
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
        // La dirección del propio origen nombra la fila: sirve de llave.
        const src = images.src("photo", i);
        return <img key={src} data-mx-image="photo" src={src} alt="" className="size-8" />;
      })}
    </div>
  );
}

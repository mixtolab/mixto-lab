import { SITE } from "./paths";
import { serve } from "./server";

const { url } = await serve(SITE);
console.log(`Galería en ${url}/ (Ctrl+C para cerrar)`);

/**
 * La respuesta que manda a la persona al proveedor de identidad (ADR 0058, cambios de la
 * revisión): una página de la app con la cabecera `Refresh`, no una redirección.
 */
import { describe, expect, it } from "vitest";
import { providerHandoff } from "./oidc-http";

const PAGE = { locale: "es", title: "Entrando", link: "Continuar" };

describe("mandar a la persona al proveedor", () => {
  it("la cabecera lleva la dirección entera, sin comillas, y la página un enlace al mismo lugar", () => {
    const target =
      "https://entrada.ejemplo.test/oauth2/authorize?client_id=mixto&scope=openid+email&state=a%26b";
    const handoff = providerHandoff(target, PAGE);
    expect(handoff?.refresh).toBe(`0;url=${target}`);
    expect(handoff?.html).toContain(
      '<a href="https://entrada.ejemplo.test/oauth2/authorize?client_id=mixto&amp;scope=openid+email&amp;state=a%26b">Continuar</a>',
    );
    expect(handoff?.html).toContain('<html lang="es">');
    expect(handoff?.html).toContain("<title>Entrando</title>");
    // La página no trae nada que la política de contenido tenga que dejar pasar.
    expect(handoff?.html).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=/i);
  });

  it("lo que venga en la dirección o en los textos no rompe la cabecera ni la página", () => {
    const handoff = providerHandoff(
      'https://entrada.ejemplo.test/a b?x="><script>alert(1)</script>&y=1\r\nSet-Cookie: z=1',
      { locale: 'es"><p>', title: "</title><script>1</script>", link: '<b>"ir"</b>' },
    );
    expect(handoff).not.toBeNull();
    // Una cabecera no puede llevar saltos de línea ni espacios sueltos en la dirección.
    expect(handoff?.refresh).toMatch(/^0;url=https:\/\/entrada\.ejemplo\.test\/a%20b\?[!-~]*$/);
    expect(handoff?.html).not.toContain("<script>");
    expect(handoff?.html).not.toContain('"><p>');
    expect(handoff?.html).toContain("&lt;b&gt;&quot;ir&quot;&lt;/b&gt;");
    expect(handoff?.html.match(/<a /g)).toHaveLength(1);
  });

  it("solo manda a direcciones http o https", () => {
    for (const target of [
      "javascript:alert(1)",
      "data:text/html,<p>hola</p>",
      "file:///etc/hosts",
      "no es una dirección",
      "",
    ]) {
      expect(providerHandoff(target, PAGE), target).toBeNull();
    }
    expect(providerHandoff("http://localhost:4000/authorize", PAGE)).not.toBeNull();
  });
});

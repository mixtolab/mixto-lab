/**
 * La regla del HTML crudo y del texto que corre como código (ADR 0208), leída sobre el árbol de
 * sintaxis que arma el compilador de TypeScript, no sobre el texto del archivo. Así un comentario,
 * un `"/*"` dentro de un texto o un comentario que calla al lint no esconden nada, y cada forma se reconoce por
 * lo que es (una llamada, una asignación, un atributo), no por cómo se escribió.
 *
 * Qué ve y qué no ve lo dice el ADR 0208. La defensa de fondo, en el navegador, es Trusted Types: esta regla avisa en el repo, no reemplaza esa defensa.
 *
 * Vive fuera de `src` a propósito: nombra las formas prohibidas, así que no es código de un widget.
 */

import {
  type Expression,
  isArrowFunction,
  isAsExpression,
  isBinaryExpression,
  isBindingElement,
  isCallExpression,
  isConditionalExpression,
  isElementAccessExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isJsxAttribute,
  isJsxExpression,
  isJsxNamespacedName,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isJsxSpreadAttribute,
  isJsxText,
  isNewExpression,
  isNonNullExpression,
  isNoSubstitutionTemplateLiteral,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isParameterDeclaration,
  isParenthesizedExpression,
  isPrivateIdentifier,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isRegularExpressionLiteral,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
  isVariableDeclaration,
  type JsxAttributeName,
  type JsxTagNameExpression,
  type Node,
  type ParameterDeclaration,
  type SourceFile,
  SyntaxKind,
  skipTrivia,
} from "typescript/unstable/ast";
import { createVirtualFileSystem } from "typescript/unstable/fs";
import { API } from "typescript/unstable/sync";

/**
 * Nombres que no tienen uso legítimo en un widget, estén donde estén (una propiedad, una clave, un
 * texto, un nombre armado con `+`): leer HTML, correr un texto o dibujar un documento aparte.
 */
const SINK_NAMES: ReadonlySet<string> = new Set([
  "dangerouslySetInnerHTML",
  "innerHTML",
  "outerHTML",
  "insertAdjacentHTML",
  "createContextualFragment",
  "DOMParser",
  "parseFromString",
  "setHTMLUnsafe",
  "parseHTMLUnsafe",
  "srcdoc",
  "srcDoc",
  "eval",
  "Function",
  "execScript",
  "cssText",
  "insertRule",
  "adoptedStyleSheets",
  "CSSStyleSheet",
]);

/** Atributos y propiedades que llevan una dirección: el navegador la abre o la carga. */
const URL_NAMES: ReadonlySet<string> = new Set([
  "href",
  "src",
  "srcset",
  "srcSet",
  "action",
  "formAction",
  "formaction",
  "poster",
  "data",
  "codebase",
  "xlinkHref",
  "xlink:href",
]);

/** Elementos que cargan código, otro documento o cambian de dónde salen las direcciones. */
const ACTIVE_TAGS: ReadonlySet<string> = new Set([
  "script",
  "iframe",
  "frame",
  "object",
  "embed",
  "base",
  "link",
  "meta",
  "style",
]);

/** Los objetos globales desde los que un nombre armado alcanza cualquier cosa. */
const GLOBALS: ReadonlySet<string> = new Set([
  "globalThis",
  "window",
  "self",
  "document",
  "top",
  "parent",
  "frames",
]);

/** La única función que puede armar una dirección en un widget: solo deja pasar http y https. */
const TRUSTED_URL_BUILDERS: ReadonlySet<string> = new Set(["safeLink"]);

/** Un archivo leído: su árbol, su texto y dónde se declara cada nombre que importa a la regla. */
export interface Parsed {
  readonly file: SourceFile;
  readonly text: string;
  /**
   * La declaración de cada nombre leído como `x.src`, `x.images` o desarmado de `x`
   * (`const { images } = x`), según el compilador: un nombre local con el mismo nombre que una prop
   * es otra declaración. Un nombre que el archivo no declara no está.
   */
  readonly declarations: ReadonlyMap<Node, Node>;
}

/** Si `node` es el primer parámetro de una función: donde un componente recibe sus props. */
function isFirstParameter(node: Node): node is ParameterDeclaration {
  if (!isParameterDeclaration(node)) return false;
  const fn = node.parent;
  return (
    (isFunctionDeclaration(fn) || isFunctionExpression(fn) || isArrowFunction(fn)) &&
    fn.parameters[0] === node
  );
}

/** Si el nombre `node` se declara como las props: el primer parámetro, entero (`props`). */
function isPropsName(node: Expression, parsed: Parsed): boolean {
  if (!isIdentifier(node)) return false;
  const declared = parsed.declarations.get(node);
  return declared !== undefined && isFirstParameter(declared) && isIdentifier(declared.name);
}

/**
 * Si el nombre `node` es la prop `images` desarmada de las props: `({ images })` o
 * `const { images } = props`, también con otro nombre local (`{ images: fotos }`).
 */
function isImagesProp(node: Expression, parsed: Parsed): boolean {
  if (!isIdentifier(node)) return false;
  const declared = parsed.declarations.get(node);
  if (declared === undefined || !isBindingElement(declared)) return false;
  const key = declared.propertyName ?? declared.name;
  if (
    key === undefined ||
    !isIdentifier(key) ||
    key.text !== "images" ||
    declared.dotDotDotToken !== undefined
  ) {
    return false;
  }
  const pattern = declared.parent;
  if (!isObjectBindingPattern(pattern)) return false;
  const owner = pattern.parent;
  if (isFirstParameter(owner)) return true;
  return (
    isVariableDeclaration(owner) &&
    owner.initializer !== undefined &&
    isPropsName(bare(owner.initializer), parsed)
  );
}

/**
 * La dirección de una imagen del contrato de widget, `images.src(opción, fila)` (ADR 0212): la arma
 * el visor y siempre es del propio origen, nunca la dirección de la imagen. Vale solo si `images`
 * llega por las props: `props.images.src(…)`, o la prop desarmada (`({ images })`,
 * `const { images } = props`). Un `images` declarado en el archivo de otra forma (una constante, un
 * parámetro que no es el de las props) no vale, aunque se llame igual.
 *
 * Lo que no ve: qué le pasa a la función quien la llama. Una función propia que desarma `images`
 * de su primer parámetro se toma por un componente, y quien la llama podría darle otro objeto. Esta
 * regla es la segunda barrera; la de verdad es la política de la app, `img-src 'self' data:`.
 */
function isImageSource(callee: Expression, parsed: Parsed): boolean {
  if (!isPropertyAccessExpression(callee) || callee.name.text !== "src") return false;
  const owner = bare(callee.expression);
  if (isIdentifier(owner)) return isImagesProp(owner, parsed);
  return (
    isPropertyAccessExpression(owner) &&
    owner.name.text === "images" &&
    isPropsName(bare(owner.expression), parsed)
  );
}

const ROOT = "/mixto-reglas";

/**
 * Lee cada archivo con el compilador de TypeScript (solo el árbol: sin tipos, sin seguir las
 * importaciones). Las claves son nombres relativos; el resultado usa las mismas.
 */
export function parseAll(sources: Readonly<Record<string, string>>): Map<string, Parsed> {
  const files: Record<string, string> = {
    [`${ROOT}/tsconfig.json`]: JSON.stringify({
      compilerOptions: { jsx: "preserve", noLib: true, noResolve: true, types: [] },
      include: ["**/*.ts", "**/*.tsx"],
    }),
  };
  for (const [name, text] of Object.entries(sources)) files[`${ROOT}/${name}`] = text;
  const api = new API({ cwd: ROOT, fs: createVirtualFileSystem(files) });
  try {
    const snapshot = api.updateSnapshot({ openProjects: [`${ROOT}/tsconfig.json`] });
    const project = snapshot.getProject(`${ROOT}/tsconfig.json`);
    if (project === undefined) throw new Error("el compilador no abrió el proyecto de la regla");
    const out = new Map<string, Parsed>();
    for (const [name, text] of Object.entries(sources)) {
      const file = project.program.getSourceFile(`${ROOT}/${name}`);
      if (file === undefined) throw new Error(`el compilador no leyó ${name}`);
      // Los nombres que puede preguntar `isImageSource`, resueltos por el compilador.
      const names: Node[] = [];
      walk(file, (node) => {
        if (isPropertyAccessExpression(node) && ["src", "images"].includes(node.name.text)) {
          const owner = bare(node.expression);
          if (isIdentifier(owner)) names.push(owner);
        }
        if (isVariableDeclaration(node) && isObjectBindingPattern(node.name) && node.initializer) {
          const from = bare(node.initializer);
          if (isIdentifier(from)) names.push(from);
        }
      });
      const declarations = new Map<Node, Node>();
      const symbols = names.length === 0 ? [] : project.checker.getSymbolAtLocation(names);
      names.forEach((node, i) => {
        const declared = symbols[i]?.valueDeclaration?.resolve(project);
        if (declared !== undefined) declarations.set(node, declared);
      });
      out.set(name, { file, text, declarations });
    }
    return out;
  } finally {
    api.close();
  }
}

/** Recorre cada nodo del árbol. */
function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  node.forEachChild((child) => {
    walk(child, visit);
    return undefined;
  });
}

/**
 * El texto del archivo sin sus comentarios, con los saltos de línea en su lugar. Los textos, las
 * expresiones regulares y el texto de JSX los marca el árbol, así que un `"/*"` o un `"a//b"`
 * dentro de ellos ya no se toma por comentario.
 */
export function withoutComments({ file, text }: Parsed): string {
  const literal: [number, number][] = [];
  walk(file, (node) => {
    if (
      isStringLiteral(node) ||
      isNoSubstitutionTemplateLiteral(node) ||
      isTemplateHead(node) ||
      isTemplateMiddle(node) ||
      isTemplateTail(node) ||
      isRegularExpressionLiteral(node) ||
      isJsxText(node)
    ) {
      // El texto de JSX empieza donde empieza el nodo; los demás, después de su espacio previo.
      const start = isJsxText(node) ? node.pos : skipTrivia(text, node.pos);
      literal.push([start, node.end]);
    }
  });
  literal.sort((a, b) => a[0] - b[0]);
  const blank = (part: string) => part.replace(/[^\n]/g, " ");
  let out = "";
  let at = 0;
  const code = (end: string) =>
    end
      .replace(/\/\*[\s\S]*?\*\//g, (comment) => blank(comment))
      .replace(/\/\/[^\n]*/g, (comment) => blank(comment));
  for (const [start, end] of literal) {
    if (start < at) continue;
    out += code(text.slice(at, start)) + text.slice(start, end);
    at = end;
  }
  return out + code(text.slice(at));
}

/** El valor de un texto fijo, aunque venga armado con `+` o entre paréntesis; si no, `null`. */
function constantText(node: Expression): string | null {
  if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (isParenthesizedExpression(node) || isAsExpression(node) || isNonNullExpression(node)) {
    return constantText(node.expression);
  }
  if (isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.PlusToken) {
    const left = constantText(node.left);
    const right = constantText(node.right);
    return left === null || right === null ? null : left + right;
  }
  return null;
}

/** El nombre de una propiedad leída con `.x` o con `["x"]`, si se ve; si no, `null`. */
function memberName(node: Node): string | null {
  if (isPropertyAccessExpression(node)) return node.name.text;
  if (isElementAccessExpression(node)) return constantText(node.argumentExpression);
  return null;
}

/** Quita paréntesis, `as` y `!` alrededor de una expresión. */
function bare(node: Expression): Expression {
  if (isParenthesizedExpression(node) || isAsExpression(node) || isNonNullExpression(node)) {
    return bare(node.expression);
  }
  return node;
}

function attributeName(name: JsxAttributeName): string {
  return isJsxNamespacedName(name) ? `${name.namespace.text}:${name.name.text}` : name.text;
}

function tagName(tag: JsxTagNameExpression): string | null {
  if (isIdentifier(tag)) return tag.text;
  if (isJsxNamespacedName(tag)) return `${tag.namespace.text}:${tag.name.text}`;
  return null;
}

/** Una forma prohibida hallada: dónde y cuál. */
export interface Finding {
  readonly line: number;
  readonly shape: string;
}

/** Lo que se puede pedir de más a un widget. */
export interface ShapeOptions {
  /**
   * Ninguna dirección, ni siquiera escrita a mano ni hecha por `safeLink`: el texto, la sección y
   * las pestañas no llevan enlaces ni imágenes en su versión 1 (ADR 0208).
   */
  readonly noUrls?: boolean;
}

/** Las formas prohibidas de un archivo. */
export function findShapes(parsed: Parsed, options: ShapeOptions = {}): Finding[] {
  const { file, text } = parsed;
  const found: Finding[] = [];
  const at = (node: Node, shape: string) => {
    const start = skipTrivia(text, node.pos);
    found.push({ line: text.slice(0, start).split("\n").length, shape });
  };

  // Las constantes del archivo, por nombre: lo que una `{...x}` o un `href={x}` trae de verdad.
  const constants = new Map<string, Expression>();
  walk(file, (node) => {
    if (isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer !== undefined) {
      constants.set(node.name.text, node.initializer);
    }
  });

  /** Si una dirección sale de la única función que la limpia, o del visor (`images.src`). */
  const trustedUrl = (value: Expression, seen = new Set<string>()): boolean => {
    const node = bare(value);
    if (isCallExpression(node)) {
      return (
        (isIdentifier(node.expression) && TRUSTED_URL_BUILDERS.has(node.expression.text)) ||
        isImageSource(node.expression, parsed)
      );
    }
    if (isIdentifier(node) && !seen.has(node.text)) {
      const init = constants.get(node.text);
      return init !== undefined && trustedUrl(init, seen.add(node.text));
    }
    return false;
  };

  /** Un atributo de JSX, escrito o esparcido desde un objeto que se ve. */
  const attribute = (node: Node, name: string, value: Expression | null, literal: boolean) => {
    if (name === "style") at(node, `el atributo style (${name})`);
    else if (/^on/i.test(name) && literal) at(node, `un manejador escrito como texto (${name})`);
    else if (URL_NAMES.has(name) && options.noUrls === true) at(node, `una dirección (${name})`);
    else if (URL_NAMES.has(name) && !literal && (value === null || !trustedUrl(value))) {
      at(node, `una dirección armada (${name})`);
    }
  };

  /** Lo que una `{...x}` pone como atributos: si no se ve, se avisa. */
  const spread = (node: Node, value: Expression, seen = new Set<string>()): void => {
    const expr = bare(value);
    if (isConditionalExpression(expr)) {
      spread(node, expr.whenTrue, seen);
      spread(node, expr.whenFalse, seen);
      return;
    }
    if (
      isBinaryExpression(expr) &&
      (expr.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken ||
        expr.operatorToken.kind === SyntaxKind.BarBarToken ||
        expr.operatorToken.kind === SyntaxKind.QuestionQuestionToken)
    ) {
      spread(node, expr.right, seen);
      return;
    }
    if (isObjectLiteralExpression(expr)) {
      for (const property of expr.properties) {
        if (isSpreadAssignment(property)) spread(node, property.expression, seen);
        else if (isPropertyAssignment(property)) {
          const key = property.name;
          const name = isIdentifier(key) ? key.text : isStringLiteral(key) ? key.text : null;
          if (name === null) at(property, "un atributo esparcido de nombre armado");
          else
            attribute(property, name, property.initializer, isStringLiteral(property.initializer));
        } else if (isShorthandPropertyAssignment(property) && isIdentifier(property.name)) {
          attribute(property, property.name.text, property.name, false);
        }
      }
      return;
    }
    if (isIdentifier(expr) && !seen.has(expr.text)) {
      const init = constants.get(expr.text);
      if (init !== undefined) {
        spread(node, init, seen.add(expr.text));
        return;
      }
    }
    at(node, "atributos esparcidos desde algo que no se ve en el archivo");
  };

  walk(file, (node) => {
    // Un nombre prohibido, esté donde esté.
    if ((isIdentifier(node) || isPrivateIdentifier(node)) && SINK_NAMES.has(node.text)) {
      at(node, `el nombre ${node.text}`);
      return;
    }
    if (
      isStringLiteral(node) ||
      isNoSubstitutionTemplateLiteral(node) ||
      isBinaryExpression(node)
    ) {
      const value = constantText(node);
      // Se avisa una vez, sobre el texto armado entero, no sobre cada pedazo.
      const folded = isBinaryExpression(node.parent) && constantText(node.parent) !== null;
      if (value !== null && !folded && SINK_NAMES.has(value))
        at(node, `el nombre ${value} como texto`);
    }

    // `document.write`, y un nombre armado sobre un objeto global: `window[x]`.
    if (isPropertyAccessExpression(node) && /^write(ln)?$/.test(node.name.text)) {
      if (isIdentifier(node.expression) && node.expression.text === "document") {
        at(node, "document.write");
      }
    }
    if (isElementAccessExpression(node) && constantText(node.argumentExpression) === null) {
      const owner = bare(node.expression);
      if (isIdentifier(owner) && GLOBALS.has(owner.text)) {
        at(node, "un nombre armado sobre un objeto global");
      }
    }

    // El estilo por CSSOM: `el.style.x = …`, `el["style"]`.
    if (memberName(node) === "style") at(node, "el estilo por CSSOM (.style)");

    // Asignar una dirección a una propiedad: `s.src = url`.
    if (
      isBinaryExpression(node) &&
      node.operatorToken.kind >= SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= SyntaxKind.LastAssignment
    ) {
      const name = memberName(bare(node.left));
      if (name !== null && URL_NAMES.has(name)) at(node, `una dirección asignada (.${name})`);
    }

    if (isCallExpression(node) || isNewExpression(node)) {
      const callee = bare(node.expression);
      const args = node.arguments ?? [];
      const first = args[0];
      // `import(url)`: solo una ruta escrita.
      if (callee.kind === SyntaxKind.ImportKeyword) {
        if (first === undefined || constantText(first) === null)
          at(node, "import() de una ruta armada");
        return;
      }
      const name = isIdentifier(callee) ? callee.text : memberName(callee);
      // `setTimeout(texto)`: el primer argumento tiene que ser una función escrita ahí.
      if (name === "setTimeout" || name === "setInterval") {
        const fn = first === undefined ? null : bare(first);
        if (fn === null || !(isArrowFunction(fn) || isFunctionExpression(fn))) {
          at(node, `${name} sin una función escrita como primer argumento`);
        }
      }
      // `createElement("script")` o con un nombre armado.
      if (name === "createElement" || name === "createElementNS") {
        const tag = args[name === "createElement" ? 0 : 1];
        const value = tag === undefined ? null : constantText(tag);
        if (value === null || ACTIVE_TAGS.has(value.toLowerCase())) {
          at(node, `${name} de ${value ?? "un nombre armado"}`);
        }
      }
      // `setAttribute("onclick" | "style" | "src", …)` o con un nombre armado.
      if (name !== null && /^(setAttribute(NS)?|toggleAttribute)$/.test(name)) {
        const attr = args[name === "setAttributeNS" ? 1 : 0];
        const value = attr === undefined ? null : constantText(attr);
        if (
          value === null ||
          /^on/i.test(value) ||
          value.toLowerCase() === "style" ||
          URL_NAMES.has(value) ||
          SINK_NAMES.has(value)
        ) {
          at(node, `${name} de ${value ?? "un nombre armado"}`);
        }
      }
      if (name === "setAttributeNode") at(node, "setAttributeNode");
    }

    // JSX: elementos activos, atributos y atributos esparcidos.
    if (isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) {
      const tag = tagName(node.tagName);
      if (tag !== null && ACTIVE_TAGS.has(tag)) at(node, `el elemento <${tag}>`);
      for (const property of node.attributes.properties) {
        if (isJsxSpreadAttribute(property)) {
          spread(property, property.expression);
        } else if (isJsxAttribute(property)) {
          const init = property.initializer;
          const value =
            init !== undefined && isJsxExpression(init) ? (init.expression ?? null) : null;
          attribute(
            property,
            attributeName(property.name),
            value,
            init !== undefined && isStringLiteral(init),
          );
        }
      }
    }
  });
  return found;
}

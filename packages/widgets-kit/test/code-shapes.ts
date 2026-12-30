/**
 * The rule of raw HTML and of text that runs as code (ADR 0208), read over the syntax tree the TypeScript
 * compiler builds, not over the file text. That way a comment, a `"/*"` inside a text or a comment that
 * silences the lint hide nothing, and each form is recognized for what it is (a call, an assignment, an
 * attribute), not for how it was written.
 *
 * What it sees and what it does not is said by ADR 0208. The background defense, in the browser, is Trusted
 * Types: this rule warns in the repo, it does not replace that defense.
 *
 * It lives outside `src` on purpose: it names the forbidden forms, so it is not the code of a widget.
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
 * Names that have no legitimate use in a widget, wherever they are (a property, a key, a text, a
 * name built with `+`): reading HTML, running a text or drawing a separate document.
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

/** Attributes and properties that carry an address: the browser opens or loads it. */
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

/** Elements that load code, another document or change where addresses come from. */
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

/** The global objects from which a built name reaches anything. */
const GLOBALS: ReadonlySet<string> = new Set([
  "globalThis",
  "window",
  "self",
  "document",
  "top",
  "parent",
  "frames",
]);

/** The only function that can build an address in a widget: it only lets http and https through. */
const TRUSTED_URL_BUILDERS: ReadonlySet<string> = new Set(["safeLink"]);

/** A read file: its tree, its text and where each name that matters to the rule is declared. */
export interface Parsed {
  readonly file: SourceFile;
  readonly text: string;
  /**
   * The declaration of each name read as `x.src`, `x.images` or destructured from `x`
   * (`const { images } = x`), according to the compiler: a local name with the same name as a prop
   * is another declaration. A name the file does not declare is not there.
   */
  readonly declarations: ReadonlyMap<Node, Node>;
}

/** Whether `node` is the first parameter of a function: where a component receives its props. */
function isFirstParameter(node: Node): node is ParameterDeclaration {
  if (!isParameterDeclaration(node)) return false;
  const fn = node.parent;
  return (
    (isFunctionDeclaration(fn) || isFunctionExpression(fn) || isArrowFunction(fn)) &&
    fn.parameters[0] === node
  );
}

/** Whether the name `node` is declared as the props: the first parameter, whole (`props`). */
function isPropsName(node: Expression, parsed: Parsed): boolean {
  if (!isIdentifier(node)) return false;
  const declared = parsed.declarations.get(node);
  return declared !== undefined && isFirstParameter(declared) && isIdentifier(declared.name);
}

/**
 * Whether the name `node` is the `images` prop destructured from the props: `({ images })` or
 * `const { images } = props`, also with another local name (`{ images: fotos }`).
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
 * The address of an image of the widget contract, `images.src(option, row)` (ADR 0212): the viewer
 * builds it and it is always from the own origin, never the image's address. It is only valid if
 * `images` arrives through the props: `props.images.src(…)`, or the destructured prop
 * (`({ images })`, `const { images } = props`). An `images` declared in the file another way (a
 * constant, a parameter that is not that of the props) is not valid, even if it is named the same.
 *
 * What it does not see: what whoever calls the function passes to it. An own function that
 * destructures `images` from its first parameter is taken for a component, and whoever calls it
 * could give it another object. This rule is the second barrier; the real one is the app's policy,
 * `img-src 'self' data:`.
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
 * Reads each file with the TypeScript compiler (only the tree: without types, without following
 * imports). The keys are relative names; the result uses the same.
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
      // The names `isImageSource` can ask about, resolved by the compiler.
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

/** Walks each node of the tree. */
function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  node.forEachChild((child) => {
    walk(child, visit);
    return undefined;
  });
}

/**
 * The file text without its comments, with the line breaks in their place. The texts, regular
 * expressions and JSX text are marked by the tree, so a `"/*"` or an `"a//b"` inside them is no
 * longer taken for a comment.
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
      // JSX text starts where the node starts; the others, after their preceding space.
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

/** The value of a fixed text, even if built with `+` or between parentheses; if not, `null`. */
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

/** The name of a property read with `.x` or with `["x"]`, if it is seen; if not, `null`. */
function memberName(node: Node): string | null {
  if (isPropertyAccessExpression(node)) return node.name.text;
  if (isElementAccessExpression(node)) return constantText(node.argumentExpression);
  return null;
}

/** Removes parentheses, `as` and `!` around an expression. */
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

/** A forbidden form found: where and which. */
export interface Finding {
  readonly line: number;
  readonly shape: string;
}

/** What can be asked in addition of a widget. */
export interface ShapeOptions {
  /**
   * No address, not even written by hand or made by `safeLink`: the text, the section and the tabs
   * carry no links or images in their version 1 (ADR 0208).
   */
  readonly noUrls?: boolean;
}

/** The forbidden forms of a file. */
export function findShapes(parsed: Parsed, options: ShapeOptions = {}): Finding[] {
  const { file, text } = parsed;
  const found: Finding[] = [];
  const at = (node: Node, shape: string) => {
    const start = skipTrivia(text, node.pos);
    found.push({ line: text.slice(0, start).split("\n").length, shape });
  };

  // The file constants, by name: what a `{...x}` or an `href={x}` really brings.
  const constants = new Map<string, Expression>();
  walk(file, (node) => {
    if (isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer !== undefined) {
      constants.set(node.name.text, node.initializer);
    }
  });

  /**
   * Whether an address comes from the only function that cleans it, or from the viewer
   * (`images.src`).
   */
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

  /** A JSX attribute, written or spread from an object that is seen. */
  const attribute = (node: Node, name: string, value: Expression | null, literal: boolean) => {
    if (name === "style") at(node, `el atributo style (${name})`);
    else if (/^on/i.test(name) && literal) at(node, `un manejador escrito como texto (${name})`);
    else if (URL_NAMES.has(name) && options.noUrls === true) at(node, `una dirección (${name})`);
    else if (URL_NAMES.has(name) && !literal && (value === null || !trustedUrl(value))) {
      at(node, `una dirección armada (${name})`);
    }
  };

  /** What a `{...x}` puts as attributes: if not seen, it warns. */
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
    // A forbidden name, wherever it is.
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
      // It warns once, about the whole built text, not about each piece.
      const folded = isBinaryExpression(node.parent) && constantText(node.parent) !== null;
      if (value !== null && !folded && SINK_NAMES.has(value))
        at(node, `el nombre ${value} como texto`);
    }

    // `document.write`, and a built name over a global object: `window[x]`.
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

    // Style through CSSOM: `el.style.x = …`, `el["style"]`.
    if (memberName(node) === "style") at(node, "el estilo por CSSOM (.style)");

    // Assigning an address to a property: `s.src = url`.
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
      // `import(url)`: only a written path.
      if (callee.kind === SyntaxKind.ImportKeyword) {
        if (first === undefined || constantText(first) === null)
          at(node, "import() de una ruta armada");
        return;
      }
      const name = isIdentifier(callee) ? callee.text : memberName(callee);
      // `setTimeout(text)`: the first argument has to be a function written there.
      if (name === "setTimeout" || name === "setInterval") {
        const fn = first === undefined ? null : bare(first);
        if (fn === null || !(isArrowFunction(fn) || isFunctionExpression(fn))) {
          at(node, `${name} sin una función escrita como primer argumento`);
        }
      }
      // `createElement("script")` or with a built name.
      if (name === "createElement" || name === "createElementNS") {
        const tag = args[name === "createElement" ? 0 : 1];
        const value = tag === undefined ? null : constantText(tag);
        if (value === null || ACTIVE_TAGS.has(value.toLowerCase())) {
          at(node, `${name} de ${value ?? "un nombre armado"}`);
        }
      }
      // `setAttribute("onclick" | "style" | "src", …)` or with a built name.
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

    // JSX: active elements, attributes and spread attributes.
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

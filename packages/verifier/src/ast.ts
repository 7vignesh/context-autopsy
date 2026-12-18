import ts from "typescript";
import type { BodyRule, EvidenceRef } from "./spec.js";

export function parseSource(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.ES2022,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/** Syntax errors in a file, without type checking and without running anything. */
export function syntaxErrors(file: string, text: string): { line: number; message: string }[] {
  const result = ts.transpileModule(text, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  return (result.diagnostics ?? [])
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map((d) => ({
      line:
        d.file !== undefined && d.start !== undefined
          ? d.file.getLineAndCharacterOfPosition(d.start).line + 1
          : 0,
      message: ts.flattenDiagnosticMessageText(d.messageText, "\n").slice(0, 120),
    }));
}

export interface FoundFunction {
  readonly node: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
  readonly params: readonly ts.ParameterDeclaration[];
  readonly body: ts.Node | undefined;
}

const hasExport = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);

/** Finds `export function name` or `export const name = (...) =>`. */
export function findExportedFunction(
  source: ts.SourceFile,
  name: string,
): FoundFunction | undefined {
  for (const statement of source.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === name &&
      hasExport(statement)
    ) {
      return { node: statement, params: statement.parameters, body: statement.body };
    }
    if (ts.isVariableStatement(statement) && hasExport(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const init = declaration.initializer;
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === name &&
          init !== undefined &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        ) {
          return { node: init, params: init.parameters, body: init.body };
        }
      }
    }
  }
  return undefined;
}

export function normalizeType(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, "");
}

function visit(node: ts.Node, fn: (node: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (child) => visit(child, fn));
}

const lineOf = (source: ts.SourceFile, node: ts.Node): number =>
  source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

function calleeName(call: ts.CallExpression): string | undefined {
  const expression = call.expression;
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return undefined;
}

function literalText(node: ts.Node | undefined): string | undefined {
  if (node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)))
    return node.text;
  return undefined;
}

export interface RuleOutcome {
  readonly ok: boolean;
  readonly expected: string;
  readonly observed: string;
  readonly evidence: EvidenceRef[];
}

/** Applies one rule to a function body. Pure AST inspection. */
/** Removes parentheses and type assertions, so `null as unknown as number` still counts as null. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = current.expression;
    } else {
      return current;
    }
  }
}

/** True when the node is inside a return statement, or inside a concise arrow body. */
function inReturnPosition(node: ts.Node, body: ts.Node): boolean {
  // A concise arrow body is itself the returned expression, so everything in it is returned.
  if (!ts.isBlock(body)) return true;
  for (
    let current: ts.Node | undefined = node;
    current !== undefined && current !== body;
    current = current.parent
  ) {
    if (ts.isReturnStatement(current)) return true;
    if (ts.isFunctionLike(current)) return false;
  }
  return false;
}
/** True when the node sits inside an if, conditional expression or switch within the body. */
function isGuarded(node: ts.Node, body: ts.Node): boolean {
  for (
    let current: ts.Node | undefined = node.parent;
    current !== undefined && current !== body;
    current = current.parent
  ) {
    if (
      ts.isIfStatement(current) ||
      ts.isConditionalExpression(current) ||
      ts.isSwitchStatement(current)
    )
      return true;
    if (ts.isFunctionLike(current)) return false;
  }
  return false;
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
}

/** True when `node` is an object literal that supplies `name` with the identifier `valueIdentifier`. */
function suppliesProperty(
  node: ts.Expression | undefined,
  name: string,
  valueIdentifier: string,
): boolean {
  if (node === undefined) return false;
  const literal = unwrap(node);
  if (!ts.isObjectLiteralExpression(literal)) return false;
  return literal.properties.some((property) => {
    if (ts.isShorthandPropertyAssignment(property))
      return property.name.text === name && name === valueIdentifier;
    if (ts.isPropertyAssignment(property)) {
      const value = unwrap(property.initializer);
      return (
        propertyName(property.name) === name &&
        ts.isIdentifier(value) &&
        value.text === valueIdentifier
      );
    }
    return false; // Spreads and methods cannot be shown to supply the property.
  });
}

export function applyBodyRule(
  rule: BodyRule,
  body: ts.Node | undefined,
  source: ts.SourceFile,
  file: string,
): RuleOutcome {
  const ev = (node: ts.Node): EvidenceRef => ({ file, line: lineOf(source, node) });
  if (body === undefined)
    return {
      ok: false,
      expected: describeRule(rule),
      observed: "function has no body",
      evidence: [],
    };

  const calls: ts.CallExpression[] = [];
  const news: ts.NewExpression[] = [];
  const returns: ts.ReturnStatement[] = [];
  const identifiers: ts.Identifier[] = [];
  const binaries: ts.BinaryExpression[] = [];
  const literals: { node: ts.Node; text: string }[] = [];
  visit(body, (node) => {
    if (ts.isCallExpression(node)) calls.push(node);
    else if (ts.isNewExpression(node)) news.push(node);
    else if (ts.isReturnStatement(node)) returns.push(node);
    else if (ts.isIdentifier(node)) identifiers.push(node);
    else if (ts.isBinaryExpression(node)) binaries.push(node);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      literals.push({ node, text: node.text });
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
      literals.push({ node, text: node.text });
    else if (ts.isRegularExpressionLiteral(node)) literals.push({ node, text: node.text });
  });

  const expected = describeRule(rule);
  switch (rule.kind) {
    case "calls": {
      const matching = calls.filter((c) => {
        const name = calleeName(c);
        if (name === undefined || !rule.callees.includes(name)) return false;
        if (
          rule.firstArgString !== undefined &&
          literalText(c.arguments[0]) !== rule.firstArgString
        )
          return false;
        if (
          rule.firstArgPattern !== undefined &&
          !new RegExp(rule.firstArgPattern).test(c.arguments[0]?.getText(source) ?? "")
        )
          return false;
        if (rule.inReturn === true && !inReturnPosition(c, body)) return false;
        const objectArg = rule.objectArg;
        if (
          objectArg !== undefined &&
          !objectArg.properties.every((p) =>
            suppliesProperty(c.arguments[objectArg.index], p.name, p.valueIdentifier),
          )
        )
          return false;
        return true;
      });
      const seen = [...new Set(calls.map(calleeName).filter((n): n is string => n !== undefined))];
      return {
        ok: matching.length > 0,
        expected,
        observed:
          matching.length > 0
            ? `found ${rule.callees.join("|")}`
            : `calls seen: ${seen.join(", ") || "none"}`,
        evidence: matching.map(ev),
      };
    }
    case "not_calls": {
      const bad = calls.filter((c) => rule.callees.includes(calleeName(c) ?? ""));
      return {
        ok: bad.length === 0,
        expected,
        observed: bad.length === 0 ? "none found" : `forbidden call at ${bad.length} place(s)`,
        evidence: bad.map(ev),
      };
    }
    case "throws": {
      const pattern = new RegExp(rule.codePattern);
      const thrown = news.filter(
        (n) =>
          ts.isIdentifier(n.expression) &&
          n.expression.text === rule.className &&
          n.parent !== undefined &&
          ts.isThrowStatement(n.parent),
      );
      const good = thrown.filter(
        (n) =>
          pattern.test(literalText(n.arguments?.[0]) ?? "") &&
          (rule.guarded !== true || isGuarded(n, body)),
      );
      const codes = thrown.map((n) => literalText(n.arguments?.[0]) ?? "(not a string literal)");
      return {
        ok: good.length > 0,
        expected,
        observed:
          thrown.length === 0
            ? `no throw of ${rule.className}`
            : `thrown codes: ${codes.join(", ")}`,
        evidence: thrown.map(ev),
      };
    }
    case "no_new": {
      const bad = news.filter(
        (n) => ts.isIdentifier(n.expression) && n.expression.text === rule.className,
      );
      return {
        ok: bad.length === 0,
        expected,
        observed:
          bad.length === 0 ? "none found" : `new ${rule.className} at ${bad.length} place(s)`,
        evidence: bad.map(ev),
      };
    }
    case "references": {
      const found = identifiers.filter((i) => i.text === rule.identifier);
      return {
        ok: found.length > 0,
        expected,
        observed: found.length > 0 ? "referenced" : "not referenced",
        evidence: found.map(ev),
      };
    }
    case "no_literal_matching": {
      const pattern = new RegExp(rule.pattern);
      const bad = literals.filter((l) => pattern.test(l.text));
      return {
        ok: bad.length === 0,
        expected,
        observed: bad.length === 0 ? "none found" : `${bad.length} matching literal(s)`,
        evidence: bad.map((l) => ev(l.node)),
      };
    }
    case "no_arithmetic_with": {
      const bad = binaries.filter(
        (b) =>
          (rule.operators as string[]).includes(b.operatorToken.getText(source)) &&
          [b.left, b.right].some(
            (side) => ts.isNumericLiteral(side) && Number(side.text) === rule.literal,
          ),
      );
      return {
        ok: bad.length === 0,
        expected,
        observed:
          bad.length === 0 ? "none found" : `${bad.length} operation(s) with ${rule.literal}`,
        evidence: bad.map(ev),
      };
    }
    case "no_return_null": {
      const bad = returns.filter((r) => {
        if (r.expression === undefined) return true;
        const value = unwrap(r.expression);
        return (
          value.kind === ts.SyntaxKind.NullKeyword ||
          (ts.isIdentifier(value) && value.text === "undefined")
        );
      });
      return {
        ok: bad.length === 0,
        expected,
        observed:
          bad.length === 0 ? "none found" : `${bad.length} null, undefined or empty return(s)`,
        evidence: bad.map(ev),
      };
    }
    case "requires_operator": {
      const found = binaries.filter((b) =>
        (rule.operators as string[]).includes(b.operatorToken.getText(source)),
      );
      return {
        ok: found.length > 0,
        expected,
        observed: found.length > 0 ? "operator used" : `none of ${rule.operators.join(" ")} used`,
        evidence: found.map(ev),
      };
    }
    case "has_literal_matching": {
      const pattern = new RegExp(rule.pattern);
      const found = literals.filter((l) => pattern.test(l.text));
      return {
        ok: found.length > 0,
        expected,
        observed: found.length > 0 ? "found" : "no matching literal",
        evidence: found.map((l) => ev(l.node)),
      };
    }
    case "returns_value": {
      const good = returns.filter((r) => r.expression !== undefined);
      const arrowExpression = !ts.isBlock(body);
      return {
        ok: good.length > 0 || arrowExpression,
        expected,
        observed: good.length > 0 || arrowExpression ? "returns a value" : "no value returned",
        evidence: [],
      };
    }
  }
}

export function describeRule(rule: BodyRule): string {
  switch (rule.kind) {
    case "calls":
      return `calls ${rule.callees.join(" or ")}${rule.firstArgString !== undefined ? ` with first argument "${rule.firstArgString}"` : ""}${rule.firstArgPattern !== undefined ? ` with first argument matching /${rule.firstArgPattern}/` : ""}${rule.inReturn === true ? " in a return" : ""}${rule.objectArg !== undefined ? ` with argument ${rule.objectArg.index + 1} supplying ${rule.objectArg.properties.map((p) => p.name).join(", ")}` : ""}`;
    case "not_calls":
      return `does not call ${rule.callees.join(" or ")}`;
    case "throws":
      return `throws${rule.guarded === true ? " conditionally" : ""} new ${rule.className}(code matching /${rule.codePattern}/)`;
    case "no_new":
      return `does not construct ${rule.className}`;
    case "references":
      return `references ${rule.identifier}`;
    case "no_literal_matching":
      return `contains no literal matching /${rule.pattern}/`;
    case "no_arithmetic_with":
      return `no ${rule.operators.join(" ")} arithmetic with ${rule.literal}`;
    case "no_return_null":
      return "never returns null, undefined or nothing";
    case "requires_operator":
      return `uses an operator from ${rule.operators.join(" ")}`;
    case "has_literal_matching":
      return `contains a literal matching /${rule.pattern}/`;
    case "returns_value":
      return "returns a value";
  }
}

export { lineOf };

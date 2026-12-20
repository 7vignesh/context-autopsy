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

function isIdentifierNamed(node: ts.Expression, name: string): boolean {
  const value = unwrap(node);
  return ts.isIdentifier(value) && value.text === name;
}

function isNullishLiteral(node: ts.Expression | undefined): boolean {
  if (node === undefined) return false;
  const value = unwrap(node);
  if (value.kind === ts.SyntaxKind.NullKeyword) return true;
  return ts.isIdentifier(value) && value.text === "undefined";
}

/** Visits a node and its children, never descending into nested functions or classes. */
function visitOwn(node: ts.Node, fn: (node: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (child) => {
    if (ts.isFunctionLike(child) || ts.isClassDeclaration(child) || ts.isClassExpression(child))
      return;
    visitOwn(child, fn);
  });
}

function expressionContainsCall(node: ts.Node, callee: string): boolean {
  let found = false;
  visitOwn(node, (child) => {
    if (ts.isCallExpression(child) && calleeName(child) === callee) found = true;
  });
  return found;
}

function bindingNames(name: ts.BindingName, out: string[]): void {
  if (ts.isIdentifier(name)) {
    out.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    bindingNames(element.name, out);
  }
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.EqualsToken ||
    kind === ts.SyntaxKind.PlusEqualsToken ||
    kind === ts.SyntaxKind.MinusEqualsToken ||
    kind === ts.SyntaxKind.AsteriskEqualsToken ||
    kind === ts.SyntaxKind.SlashEqualsToken ||
    kind === ts.SyntaxKind.PercentEqualsToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken
  );
}

function constantBoolean(expression: ts.Expression): boolean | undefined {
  const node = unwrap(expression);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = constantBoolean(node.operand);
    return inner === undefined ? undefined : !inner;
  }
  return undefined;
}

/** Conservative: true only when every path through the statement leaves the function. */
function statementAlwaysTerminates(statement: ts.Statement): boolean {
  if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
  if (ts.isBlock(statement)) {
    for (const child of statement.statements) {
      if (ts.isEmptyStatement(child)) continue;
      if (statementAlwaysTerminates(child)) return true;
    }
    return false;
  }
  if (ts.isIfStatement(statement)) {
    const fixed = constantBoolean(statement.expression);
    if (fixed === true) return statementAlwaysTerminates(statement.thenStatement);
    if (fixed === false)
      return (
        statement.elseStatement !== undefined && statementAlwaysTerminates(statement.elseStatement)
      );
    return (
      statement.elseStatement !== undefined &&
      statementAlwaysTerminates(statement.thenStatement) &&
      statementAlwaysTerminates(statement.elseStatement)
    );
  }
  return false;
}

/** A bare `return;` or a block containing only that return. Conditional returns do not count. */
function reliableVoidReturn(statement: ts.Statement): boolean {
  if (ts.isReturnStatement(statement)) return statement.expression === undefined;
  if (ts.isBlock(statement)) {
    const meaningful = statement.statements.filter((child) => !ts.isEmptyStatement(child));
    return meaningful.length === 1 && reliableVoidReturn(meaningful[0] as ts.Statement);
  }
  return false;
}

function thenContainsOwnReturn(statement: ts.Statement): boolean {
  let found = false;
  visitOwn(statement, (node) => {
    if (ts.isReturnStatement(node)) found = true;
  });
  return found;
}

function returnExpression(statement: ts.Statement): ts.Expression | undefined {
  if (ts.isReturnStatement(statement)) {
    return statement.expression === undefined ? undefined : unwrap(statement.expression);
  }
  if (ts.isBlock(statement)) {
    const meaningful = statement.statements.filter((child) => !ts.isEmptyStatement(child));
    return meaningful.length === 1 ? returnExpression(meaningful[0] as ts.Statement) : undefined;
  }
  return undefined;
}

function flattenOr(expression: ts.Expression, out: ts.Expression[]): void {
  const node = unwrap(expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    flattenOr(node.left, out);
    flattenOr(node.right, out);
    return;
  }
  out.push(node);
}

function isNullTest(expression: ts.Expression, identifier: string): boolean {
  const node = unwrap(expression);
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.ExclamationToken &&
    isIdentifierNamed(node.operand, identifier)
  )
    return true;
  if (!ts.isBinaryExpression(node)) return false;
  const operator = node.operatorToken.kind;
  if (
    operator !== ts.SyntaxKind.EqualsEqualsToken &&
    operator !== ts.SyntaxKind.EqualsEqualsEqualsToken
  )
    return false;
  return (
    (isIdentifierNamed(node.left, identifier) && isNullishLiteral(node.right)) ||
    (isIdentifierNamed(node.right, identifier) && isNullishLiteral(node.left))
  );
}

function isGuardCalleeCall(
  expression: ts.Expression,
  guardCallee: string,
  identifier: string,
): boolean {
  const node = unwrap(expression);
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === guardCallee &&
    node.arguments.length === 1 &&
    node.arguments[0] !== undefined &&
    isIdentifierNamed(node.arguments[0], identifier)
  );
}

function mentionsGuardInput(
  expression: ts.Expression,
  identifier: string,
  guardCallee: string,
): boolean {
  let found = false;
  visitOwn(expression, (node) => {
    if (ts.isIdentifier(node) && node.text === identifier) found = true;
    if (ts.isCallExpression(node) && calleeName(node) === guardCallee) found = true;
  });
  return found;
}

type GuardCondition =
  | { readonly kind: "null"; readonly includesGuardCallee: boolean }
  | { readonly kind: "aux" }
  | { readonly kind: "none" }
  | { readonly kind: "invalid"; readonly reason: string };

function classifyGuardCondition(
  expression: ts.Expression,
  identifier: string,
  guardCallee: string,
): GuardCondition {
  const disjuncts: ts.Expression[] = [];
  flattenOr(expression, disjuncts);
  let nulls = 0;
  let guardCalls = 0;
  let unsupported = false;
  let guardBeforeNull = false;
  let sawNull = false;
  for (const disjunct of disjuncts) {
    if (isNullTest(disjunct, identifier)) {
      nulls += 1;
      sawNull = true;
    } else if (isGuardCalleeCall(disjunct, guardCallee, identifier)) {
      guardCalls += 1;
      if (!sawNull) guardBeforeNull = true;
    } else {
      unsupported = true;
    }
  }
  if (nulls > 0) {
    if (unsupported)
      return { kind: "invalid", reason: `unsupported null guard condition for ${identifier}` };
    if (guardBeforeNull)
      return {
        kind: "invalid",
        reason: `${guardCallee}(${identifier}) is evaluated before the null check`,
      };
    return { kind: "null", includesGuardCallee: guardCalls > 0 };
  }
  if (guardCalls === 1 && disjuncts.length === 1) return { kind: "aux" };
  if (nulls === 0 && guardCalls === 0 && !mentionsGuardInput(expression, identifier, guardCallee))
    return { kind: "none" };
  return { kind: "invalid", reason: `unsupported guard condition for ${identifier}` };
}

function unwrapFlowExpression(expression: ts.Expression): ts.Expression {
  let node = unwrap(expression);
  while (ts.isAwaitExpression(node)) node = unwrap(node.expression);
  return node;
}

function directCall(expression: ts.Expression): ts.CallExpression | undefined {
  const node = unwrapFlowExpression(expression);
  return ts.isCallExpression(node) ? node : undefined;
}

function isZeroLengthTest(expression: ts.Expression, parameter: string): boolean {
  const node = unwrap(expression);
  const isLengthOfParameter = (candidate: ts.Expression): boolean => {
    const value = unwrap(candidate);
    return (
      ts.isPropertyAccessExpression(value) &&
      ts.isIdentifier(value.expression) &&
      value.expression.text === parameter &&
      value.name.text === "length"
    );
  };
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    if (isIdentifierNamed(node.operand, parameter)) return true;
    if (isLengthOfParameter(node.operand)) return true;
  }
  if (!ts.isBinaryExpression(node)) return false;
  const operator = node.operatorToken.kind;
  const isEmptyString = (candidate: ts.Expression): boolean => {
    const value = unwrap(candidate);
    return (
      (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) && value.text === ""
    );
  };
  const isNumber = (candidate: ts.Expression, expected: number): boolean => {
    const value = unwrap(candidate);
    return ts.isNumericLiteral(value) && Number(value.text) === expected;
  };
  const equality =
    operator === ts.SyntaxKind.EqualsEqualsToken ||
    operator === ts.SyntaxKind.EqualsEqualsEqualsToken;
  if (equality) {
    if (isIdentifierNamed(node.left, parameter) && isEmptyString(node.right)) return true;
    if (isIdentifierNamed(node.right, parameter) && isEmptyString(node.left)) return true;
    if (isLengthOfParameter(node.left) && isNumber(node.right, 0)) return true;
    if (isLengthOfParameter(node.right) && isNumber(node.left, 0)) return true;
  }
  if (operator === ts.SyntaxKind.LessThanToken)
    return isLengthOfParameter(node.left) && isNumber(node.right, 1);
  if (operator === ts.SyntaxKind.LessThanEqualsToken)
    return isLengthOfParameter(node.left) && isNumber(node.right, 0);
  return false;
}

function isEmptyObjectLiteral(expression: ts.Expression): boolean {
  const node = unwrap(expression);
  return ts.isObjectLiteralExpression(node) && node.properties.length === 0;
}

function isNullReturnExpression(expression: ts.Expression): boolean {
  const node = unwrap(expression);
  return node.kind === ts.SyntaxKind.NullKeyword;
}

function isJsonParseOf(expression: ts.Expression, parameter: string): boolean {
  const node = unwrap(expression);
  if (!ts.isCallExpression(node) || node.arguments.length < 1) return false;
  const callee = node.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== "JSON" ||
    callee.name.text !== "parse"
  )
    return false;
  const argument = node.arguments[0];
  return argument !== undefined && isIdentifierNamed(argument, parameter);
}

function isNullOrUndefinedExpression(expression: ts.Expression): boolean {
  const node = unwrap(expression);
  if (node.kind === ts.SyntaxKind.NullKeyword) return true;
  return ts.isIdentifier(node) && node.text === "undefined";
}

function parserTryIsSupported(
  statement: ts.TryStatement,
  parameter: string,
  helper: string,
): { readonly ok: boolean; readonly evidence: readonly ts.Node[] } {
  if (statement.finallyBlock !== undefined) return { ok: false, evidence: [] };
  const catchClause = statement.catchClause;
  if (catchClause === undefined) return { ok: false, evidence: [] };
  const caught = returnExpression(catchClause.block);
  if (caught === undefined || !isNullReturnExpression(caught)) return { ok: false, evidence: [] };
  const statements = statement.tryBlock.statements.filter((child) => !ts.isEmptyStatement(child));
  const last = statements.at(-1);
  if (last === undefined) return { ok: false, evidence: [] };
  const returned = returnExpression(last);
  if (returned === undefined) return { ok: false, evidence: [] };
  const parsedVariables = new Set<string>();
  for (const child of statements.slice(0, -1)) {
    if (!ts.isVariableStatement(child)) return { ok: false, evidence: [] };
    for (const declaration of child.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined)
        return { ok: false, evidence: [] };
      if (!isJsonParseOf(declaration.initializer, parameter)) return { ok: false, evidence: [] };
      parsedVariables.add(declaration.name.text);
    }
  }
  let returnedValue = returned;
  if (
    ts.isBinaryExpression(returnedValue) &&
    returnedValue.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
    isNullOrUndefinedExpression(returnedValue.right)
  )
    returnedValue = unwrap(returnedValue.left);
  if (
    !ts.isCallExpression(returnedValue) ||
    !ts.isIdentifier(returnedValue.expression) ||
    returnedValue.expression.text !== helper ||
    returnedValue.arguments.length !== 1 ||
    returnedValue.arguments[0] === undefined
  )
    return { ok: false, evidence: [] };
  const argument = unwrap(returnedValue.arguments[0]);
  const fromParse =
    (ts.isIdentifier(argument) && parsedVariables.has(argument.text)) ||
    isJsonParseOf(argument, parameter);
  return fromParse
    ? { ok: true, evidence: [last, catchClause.block] }
    : { ok: false, evidence: [] };
}

function analyzeEarlyReturnIfNull(
  rule: Extract<BodyRule, { kind: "early_return_if_null" }>,
  body: ts.Node,
  source: ts.SourceFile,
): RuleOutcome {
  const expected = describeRule(rule);
  const ev = (node: ts.Node): EvidenceRef => ({
    file: source.fileName,
    line: lineOf(source, node),
  });
  const fail = (observed: string, nodes: readonly ts.Node[] = []): RuleOutcome => ({
    ok: false,
    expected,
    observed,
    evidence: nodes.map(ev),
  });
  const identifier = rule.identifier;
  const beforeSet = new Set(rule.before);

  const declaredAt: ts.Node[] = [];
  const assignments: ts.Node[] = [];
  visitOwn(body, (node) => {
    if (ts.isVariableDeclaration(node)) {
      const names: string[] = [];
      bindingNames(node.name, names);
      if (names.includes(identifier)) declaredAt.push(node);
    }
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      if (isIdentifierNamed(node.left, identifier)) assignments.push(node);
    }
    const unary =
      ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node) ? node : undefined;
    if (
      unary !== undefined &&
      (unary.operator === ts.SyntaxKind.PlusPlusToken ||
        unary.operator === ts.SyntaxKind.MinusMinusToken) &&
      isIdentifierNamed(unary.operand, identifier)
    )
      assignments.push(node);
  });
  if (declaredAt.length !== 1)
    return fail(
      `expected exactly one local declaration of ${identifier} in the function's own scope; found ${declaredAt.length}`,
      declaredAt,
    );
  if (assignments.length > 0)
    return fail(`the guarded variable ${identifier} is reassigned`, assignments);

  const events: (
    | { readonly type: "nullGuard"; readonly includesGuardCallee: boolean; readonly node: ts.Node }
    | { readonly type: "auxGuard"; readonly node: ts.Node }
    | { readonly type: "beforeCall"; readonly callee: string; readonly node: ts.Node }
  )[] = [];
  const declarations = new Map<string, ts.Expression | undefined>();
  let terminated = false;
  let failure: string | undefined;
  let payloadValidated = false;
  let payloadDeclarationIndex = -1;
  const ownCallsTo = (node: ts.Node, callees: ReadonlySet<string>): ts.CallExpression[] => {
    const found: ts.CallExpression[] = [];
    visitOwn(node, (child) => {
      if (ts.isCallExpression(child)) {
        const name = calleeName(child);
        if (name !== undefined && callees.has(name)) found.push(child);
      }
    });
    return found;
  };
  const guardCalleeCalls = (node: ts.Node): ts.CallExpression[] =>
    ownCallsTo(node, new Set([rule.guardCallee])).filter(
      (call) =>
        call.arguments.length === 1 &&
        call.arguments[0] !== undefined &&
        isIdentifierNamed(call.arguments[0], identifier),
    );
  const nullGuardSeen = (): boolean => events.some((event) => event.type === "nullGuard");

  const originIsValid = (initializer: ts.Expression): boolean => {
    const call = unwrapFlowExpression(initializer);
    if (
      !ts.isCallExpression(call) ||
      !ts.isIdentifier(call.expression) ||
      call.expression.text !== rule.initializedFrom ||
      call.arguments.length < 1 ||
      call.arguments[0] === undefined
    )
      return false;
    if (rule.inputCall === undefined) return true;
    const argument = unwrapFlowExpression(call.arguments[0]);
    if (ts.isIdentifier(argument)) {
      if (!declarations.has(argument.text)) return false;
      const declaration = declarations.get(argument.text);
      return declaration !== undefined && expressionContainsCall(declaration, rule.inputCall);
    }
    return expressionContainsCall(argument, rule.inputCall);
  };

  const handleIf = (statement: ts.IfStatement): void => {
    const condition = classifyGuardCondition(statement.expression, identifier, rule.guardCallee);
    if (condition.kind === "invalid") {
      if (thenContainsOwnReturn(statement.thenStatement)) failure = condition.reason;
      else if (statementAlwaysTerminates(statement)) terminated = true;
      return;
    }
    if (condition.kind === "null") {
      if (statement.elseStatement !== undefined || !reliableVoidReturn(statement.thenStatement)) {
        failure = `the null check of ${identifier} does not reliably return before continuing`;
        return;
      }
      events.push({
        type: "nullGuard",
        includesGuardCallee: condition.includesGuardCallee,
        node: statement,
      });
      return;
    }
    if (condition.kind === "aux") {
      if (!nullGuardSeen()) {
        failure = `${rule.guardCallee}(${identifier}) runs before the null guard of ${identifier}`;
        return;
      }
      if (statement.elseStatement !== undefined || !reliableVoidReturn(statement.thenStatement)) {
        failure = `the ${rule.guardCallee}(${identifier}) guard does not reliably return before continuing`;
        return;
      }
      events.push({ type: "auxGuard", node: statement });
      return;
    }
    if (!nullGuardSeen()) {
      for (const call of ownCallsTo(statement, beforeSet))
        events.push({ type: "beforeCall", callee: calleeName(call) ?? "", node: call });
      if (guardCalleeCalls(statement).length > 0) {
        failure = `${rule.guardCallee}(${identifier}) runs before the null guard of ${identifier}`;
        return;
      }
    }
    if (statementAlwaysTerminates(statement)) terminated = true;
  };

  const walk = (statement: ts.Statement, insideTry = false): void => {
    if (terminated || failure !== undefined) return;
    if (ts.isEmptyStatement(statement)) return;
    if (ts.isBlock(statement)) {
      for (const child of statement.statements) {
        walk(child, insideTry);
        if (terminated || failure !== undefined) break;
      }
      return;
    }
    if (ts.isTryStatement(statement)) {
      if (insideTry) {
        failure = `nested try blocks are unsupported in the control flow of ${identifier}`;
        return;
      }
      if (statement.finallyBlock !== undefined) {
        failure = `finally blocks are unsupported in the control flow of ${identifier}`;
        return;
      }
      walk(statement.tryBlock, true);
      return;
    }
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) {
      terminated = true;
      return;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) {
          const names: string[] = [];
          bindingNames(declaration.name, names);
          if (names.includes(identifier))
            failure = `${identifier} must be declared with a plain local declaration`;
          continue;
        }
        const name = declaration.name.text;
        if (name === identifier) {
          if (
            declaration.initializer !== undefined &&
            originIsValid(declaration.initializer) &&
            !nullGuardSeen()
          ) {
            payloadValidated = true;
            payloadDeclarationIndex = events.length;
          } else if (
            declaration.initializer === undefined ||
            !originIsValid(declaration.initializer)
          ) {
            failure = `${identifier} is not initialized from ${rule.initializedFrom}(${rule.inputCall ?? "..."}) on a reachable path`;
          } else {
            failure = `${identifier} must be declared before the null guard`;
          }
        }
        declarations.set(name, declaration.initializer);
      }
      if (!nullGuardSeen()) {
        for (const call of ownCallsTo(statement, beforeSet))
          events.push({ type: "beforeCall", callee: calleeName(call) ?? "", node: call });
        if (guardCalleeCalls(statement).length > 0) {
          failure = `${rule.guardCallee}(${identifier}) runs before the null guard of ${identifier}`;
          return;
        }
      }
      return;
    }
    if (ts.isExpressionStatement(statement)) {
      const call = directCall(statement.expression);
      if (call !== undefined) {
        const callee = calleeName(call);
        if (callee !== undefined && beforeSet.has(callee))
          events.push({ type: "beforeCall", callee, node: call });
      }
      if (!nullGuardSeen()) {
        for (const other of ownCallsTo(statement, beforeSet)) {
          if (other !== call)
            events.push({ type: "beforeCall", callee: calleeName(other) ?? "", node: other });
        }
        if (guardCalleeCalls(statement).length > 0) {
          failure = `${rule.guardCallee}(${identifier}) runs before the null guard of ${identifier}`;
          return;
        }
      }
      return;
    }
    if (ts.isIfStatement(statement)) {
      handleIf(statement);
      return;
    }
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return;
    failure = `unsupported statement in the control flow of ${identifier}`;
  };

  if (ts.isBlock(body)) {
    for (const statement of body.statements) {
      walk(statement);
      if (terminated || failure !== undefined) break;
    }
  } else {
    return fail("the function body must be a block with explicit control flow");
  }

  if (failure !== undefined) return fail(failure);
  if (!payloadValidated)
    return fail(
      `${identifier} does not originate from ${rule.initializedFrom}(${rule.inputCall ?? "..."}) on a reachable path`,
    );
  const guardIndex = events.findIndex((event) => event.type === "nullGuard");
  if (guardIndex < 0)
    return fail(
      `no reachable null check of ${identifier} with a reliable early return in the function's own control flow`,
    );
  if (payloadDeclarationIndex < 0 || payloadDeclarationIndex > guardIndex)
    return fail(`${identifier} must be declared before the null guard on the reachable path`);
  const guardEvent = events[guardIndex] as Extract<(typeof events)[number], { type: "nullGuard" }>;
  const firstBeforeIndex = events.findIndex((event) => event.type === "beforeCall");
  if (firstBeforeIndex < 0)
    return fail(
      `required call ${rule.before.join(", ")} was not found on the reachable path after the guard`,
    );
  if (firstBeforeIndex < guardIndex)
    return fail(`${rule.before.join(", ")} runs before the null guard of ${identifier}`, [
      events[firstBeforeIndex]?.node ?? guardEvent.node,
      guardEvent.node,
    ]);
  const afterGuardCalls = new Set(
    events
      .slice(guardIndex + 1)
      .flatMap((event) => (event.type === "beforeCall" ? [event.callee] : [])),
  );
  const missing = rule.before.filter((callee) => !afterGuardCalls.has(callee));
  if (missing.length > 0)
    return fail(`${missing.join(", ")} was not found after the null guard on the reachable path`);
  const guardCalleeReached =
    guardEvent.includesGuardCallee ||
    events.some(
      (event, index) => index > guardIndex && index < firstBeforeIndex && event.type === "auxGuard",
    );
  if (!guardCalleeReached)
    return fail(
      `reachable ${rule.guardCallee}(${identifier}) guard was not found after the null check and before ${rule.before.join(", ")}`,
    );
  return {
    ok: true,
    expected,
    observed: `reachable null guard of ${identifier} initialized from ${rule.initializedFrom} returns before ${rule.before.join(", ")}`,
    evidence: [ev(guardEvent.node)],
  };
}

function analyzeJsonObjectOrNull(
  rule: Extract<BodyRule, { kind: "json_object_or_null" }>,
  body: ts.Node,
  source: ts.SourceFile,
): RuleOutcome {
  const expected = describeRule(rule);
  const ev = (node: ts.Node): EvidenceRef => ({
    file: source.fileName,
    line: lineOf(source, node),
  });
  const fail = (observed: string): RuleOutcome => ({
    ok: false,
    expected,
    observed,
    evidence: [],
  });
  if (!ts.isBlock(body)) return fail("the function body must be a block");
  let reassigned = false;
  visitOwn(body, (node) => {
    if (
      ts.isBinaryExpression(node) &&
      isAssignmentOperator(node.operatorToken.kind) &&
      isIdentifierNamed(node.left, rule.parameter)
    )
      reassigned = true;
  });
  if (reassigned) return fail(`the input parameter ${rule.parameter} is reassigned`);

  const statements = body.statements.filter((statement) => !ts.isEmptyStatement(statement));
  let zeroGuardSeen = false;
  let parseSeen = false;
  const evidence: ts.Node[] = [];
  for (const statement of statements) {
    if (parseSeen) return fail("unexpected statements after the JSON parse block");
    if (!zeroGuardSeen) {
      if (ts.isIfStatement(statement)) {
        if (isZeroLengthTest(statement.expression, rule.parameter)) {
          if (statement.elseStatement !== undefined)
            return fail("the zero-length input guard must not have an else branch");
          const returned = returnExpression(statement.thenStatement);
          if (returned === undefined || !isEmptyObjectLiteral(returned))
            return fail("the zero-length input guard must reliably return {}");
          zeroGuardSeen = true;
          evidence.push(statement);
          continue;
        }
        return fail("unsupported statement before the zero-length input guard");
      }
      if (ts.isTryStatement(statement))
        return fail("the zero-length input guard must come before the JSON parse block");
      return fail("unsupported statement before the zero-length input guard");
    }
    if (!ts.isTryStatement(statement))
      return fail("a try/catch JSON parse block must follow the zero-length input guard");
    const parsed = parserTryIsSupported(statement, rule.parameter, rule.helper);
    if (!parsed.ok)
      return fail(
        `the parse block must return ${rule.helper}(JSON.parse(${rule.parameter})) for objects and reliably return null from catch`,
      );
    parseSeen = true;
    evidence.push(...parsed.evidence, statement);
  }
  if (!zeroGuardSeen)
    return fail(
      `missing a supported zero-length input guard that returns {} before parsing ${rule.parameter}`,
    );
  if (!parseSeen)
    return fail(
      `missing a try/catch block returning ${rule.helper}(JSON.parse(${rule.parameter})) or null`,
    );
  return {
    ok: true,
    expected,
    observed: `zero-length ${rule.parameter} returns {}; JSON objects go through ${rule.helper}(JSON.parse(${rule.parameter})); catch returns null`,
    evidence: evidence.map(ev),
  };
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
    case "early_return_if_null":
      return analyzeEarlyReturnIfNull(rule, body, source);
    case "json_object_or_null":
      return analyzeJsonObjectOrNull(rule, body, source);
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
    case "early_return_if_null":
      return `on a reachable path, initializes ${rule.identifier} from ${rule.initializedFrom}${rule.inputCall !== undefined ? `(${rule.inputCall}(...))` : ""}, returns early on a reachable null check before calling ${rule.before.join(", ")}, and guards ${rule.guardCallee}(${rule.identifier}) on the continuing path`;
    case "json_object_or_null":
      return `returns {} for zero-length ${rule.parameter}, ${rule.helper}(JSON.parse(${rule.parameter})) for a JSON object, null from catch for every other input, and never throws`;
    case "requires_operator":
      return `uses an operator from ${rule.operators.join(" ")}`;
    case "has_literal_matching":
      return `contains a literal matching /${rule.pattern}/`;
    case "returns_value":
      return "returns a value";
  }
}

export { lineOf };

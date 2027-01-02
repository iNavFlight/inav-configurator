/**
 * Expression Utilities
 *
 * Shared utility functions for extracting values and identifiers from AST nodes.
 * Used by both JavaScriptParser and ArrowFunctionHelper.
 *
 * Location: js/transpiler/transpiler/expression_utils.js
 */

'use strict';

import * as acorn from 'acorn';

/** Stands in for an index expression that has no single-operand form, e.g. gvar[<expression>] */
const COMPLEX_INDEX = '<expression>';

/**
 * @param {Object} node - a member or identifier, simplified ({value: 'gvar[0]'}) or raw Acorn
 * @returns {string|null} its path, or null if the path does not say which value it is
 */
export function pathOf(node) {
  const path = typeof node.value === 'string' ? node.value : extractIdentifier(node, extractValue);
  return path && !path.includes(COMPLEX_INDEX) ? path : null;
}

/** Range of a logic condition operand */
export const INT32_MIN = -(2 ** 31);
export const INT32_MAX = 2 ** 31 - 1;

/**
 * @param {Object} literal - Acorn Literal
 * @returns {*} its value; text stays a node, because a bare string stands for an identifier
 */
export function literalValue(literal) {
  return typeof literal.value === 'string'
    ? { type: 'Literal', value: literal.value, loc: literal.loc }
    : literal.value;
}

/**
 * Extract identifier/property path from expression
 *
 * Converts AST nodes to string identifiers like:
 * - Identifier "foo" -> "foo"
 * - MemberExpression flight.altitude -> "flight.altitude"
 * - Computed access gvar[0] -> "gvar[0]"
 *
 * @param {Object} expr - AST expression node
 * @param {Function} extractValueFn - Reference to extractValue for recursive calls
 * @returns {string} The identifier string, or empty string if not extractable
 */
function extractIdentifier(expr, extractValueFn) {
  if (!expr) return '';

  if (expr.type === 'Identifier') {
    return expr.name;
  }

  if (expr.type === 'MemberExpression') {
    const object = extractIdentifier(expr.object, extractValueFn);

    if (expr.computed) {
      // Computed access: gvar[0] or rc[5]
      const property = expr.property.type === 'Literal' ? expr.property.value : extractValueFn(expr.property);
      const index = property !== null && typeof property === 'object' ? COMPLEX_INDEX : property;
      return `${object}[${index}]`;
    } else {
      // Dot access: flight.altitude or override.vtx.power
      const property = expr.property && expr.property.name ?
        expr.property.name : '';
      return property ? `${object}.${property}` : object;
    }
  }

  return '';
}

/**
 * Extract value from expression
 *
 * Handles:
 * - Literal values (numbers, strings)
 * - Identifiers (returns the name)
 * - MemberExpressions (returns identifier string like "flight.altitude")
 * - UnaryExpression with '-' (negation)
 * - BinaryExpression (constant folding for +, -, *, /, %)
 * - ParenthesizedExpression (unwraps to inner expression)
 *
 * @param {Object} expr - AST expression node
 * @param {Object} options - Optional callbacks for class-specific behavior
 * @param {Function} options.onCallExpression - Handler for CallExpression (used by parser)
 * @returns {*} The extracted value; an Unsupported node, with the source node's location, if
 *   the expression cannot be compiled
 */
function extractValue(expr, options = {}) {
  if (!expr) return null;

  if (expr.type === 'Literal') {
    return literalValue(expr);
  }

  if (expr.type === 'Identifier') {
    return expr.name;
  }

  if (expr.type === 'MemberExpression') {
    // Use a bound extractValue for the recursive call
    return extractIdentifier(expr, (e) => extractValue(e, options));
  }

  if (expr.type === 'UnaryExpression' && expr.operator === '-') {
    // Handle negative numbers
    const val = extractValue(expr.argument, options);
    // Only a constant folds; anything else stays a node for codegen
    return typeof val === 'number' ? -val : { type: 'UnaryExpression', operator: '-', argument: val };
  }

  // Handle binary expressions: (50 * 28), ((50 * 28) - flight.airSpeed)
  if (expr.type === 'BinaryExpression') {
    const left = extractValue(expr.left, options);
    const right = extractValue(expr.right, options);

    // If both are constants, compute the value at compile time
    if (typeof left === 'number' && typeof right === 'number') {
      switch (expr.operator) {
        case '+': return left + right;
        case '-': return left - right;
        case '*': return left * right;
        // Integer division, as in the firmware. Division by 0 is left to the firmware, where it gives `left`
        case '/': if (right !== 0) return Math.trunc(left / right); break;
        case '%': if (right !== 0) return left % right; break;
      }
    }

    // Otherwise return a BinaryExpression node for codegen to process
    return {
      type: 'BinaryExpression',
      operator: expr.operator,
      left: left,
      right: right
    };
  }

  // Handle parenthesized expressions (they're just their inner expression)
  if (expr.type === 'ParenthesizedExpression') {
    if (!expr.expression) {
      // Malformed AST - parenthesized expression without inner expression
      return null;
    }
    return extractValue(expr.expression, options);
  }
  if (expr.extra?.parenthesized) {
    const newExpr = { ...expr };
    delete newExpr.extra;
    return extractValue(newExpr, options);
  }

  // Call expressions (Math.min, Math.max, ...) stay nodes for codegen
  if (expr.type === 'CallExpression') {
    return options.onCallExpression
      ? options.onCallExpression(expr)
      : { type: 'CallExpression', callee: expr.callee, arguments: expr.arguments, loc: expr.loc };
  }

  // Handle ternary expressions: a ? b : c
  if (expr.type === 'ConditionalExpression') {
    return {
      type: 'ConditionalExpression',
      test: expr.test,   // Keep original AST for condition
      consequent: extractValue(expr.consequent, options),
      alternate: extractValue(expr.alternate, options)
    };
  }

  return { type: 'Unsupported', node: expr, loc: expr.loc };
}

const ARITHMETIC_OPS = ['+', '-', '*', '/', '%'];
const COMPARISON_OPS = ['===', '==', '!==', '!=', '<', '>', '<=', '>='];

/**
 * Whether an expression's JS value is a boolean, so the 0/1 result of compiling it as a
 * condition is also its value. A number used as a condition is not: its condition LC is
 * 0/1 but its value is the number.
 * @param {Object|string|number} expr - parser expression (node, identifier string or literal)
 */
function isBooleanExpression(expr) {
  if (!expr || typeof expr !== 'object') return typeof expr === 'boolean';
  switch (expr.type) {
    case 'Literal': return typeof expr.value === 'boolean';
    case 'LogicalExpression': return true;
    case 'UnaryExpression': return expr.operator === '!';
    case 'BinaryExpression': return COMPARISON_OPS.includes(expr.operator);
    case 'MemberExpression': return /\.(high|low|mid)$/.test(expr.value ?? '');
    default: return false;
  }
}

/**
 * Build the Assignment node for `target = value`, shared by top-level code, if bodies
 * (parser) and event handler bodies (arrow helper) so they accept the same values.
 *
 * `a op= b` is `a = a op b`. An operator INAV has no operation for (e.g. `<<=`) reaches
 * codegen as that binary operator and is reported there.
 *
 * `target = a op b` keeps operation/left/right so codegen can emit GVAR_INC/GVAR_DEC.
 *
 * @param {Object} expr - Acorn AssignmentExpression
 * @param {Function} extractIdentifierFn
 * @param {Function} extractValueFn
 */
function buildAssignment(expr, loc, range, extractIdentifierFn, extractValueFn) {
  const right = expr.operator === '='
    ? expr.right
    : { type: 'BinaryExpression', operator: expr.operator.slice(0, -1), left: expr.left, right: expr.right };
  const target = extractIdentifierFn(expr.left);

  if (right.type === 'BinaryExpression' && ARITHMETIC_OPS.includes(right.operator)) {
    return {
      type: 'Assignment',
      target,
      operation: right.operator,
      left: extractValueFn(right.left),
      right: extractValueFn(right.right),
      loc,
      range
    };
  }

  return { type: 'Assignment', target, value: extractValueFn(right), loc, range };
}

/**
 * Create bound extractValue and extractIdentifier functions for a class instance
 *
 * This allows the shared utilities to be used as if they were class methods,
 * preserving the ability to override behavior via options.
 *
 * @param {Object} options - Options to pass to extractValue
 * @returns {Object} Object with bound extractValue and extractIdentifier functions
 */
function createExtractionHelpers(options = {}) {
  const boundExtractValue = (expr) => extractValue(expr, options);
  const boundExtractIdentifier = (expr) => extractIdentifier(expr, boundExtractValue);

  return {
    extractValue: boundExtractValue,
    extractIdentifier: boundExtractIdentifier
  };
}

const PRECEDENCE = {
  '||': 1, '&&': 2, '===': 3, '!==': 3, '>': 4, '<': 4, '>=': 4, '<=': 4,
  '+': 5, '-': 5, '*': 6, '/': 6, '%': 6
};

/**
 * Parenthesize decompiled text that would otherwise bind differently inside a larger expression.
 * @param {string} expr - JavaScript expression used as an operand
 * @param {string} operator - Operator it is an operand of
 * @param {boolean} [isRight] - True for the right-hand operand
 * @returns {string} expr, in parentheses if needed
 */
function wrapOperand(expr, operator, isRight = false) {
  let node;
  try {
    node = acorn.parseExpressionAt(expr, 0, { ecmaVersion: 'latest', preserveParens: true });
  } catch {
    return expr; // Not JavaScript (e.g. a placeholder with a warning): leave it as is
  }

  const parent = PRECEDENCE[operator];
  let child = Infinity;
  if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
    child = PRECEDENCE[node.operator] ?? Infinity;
  } else if (node.type === 'ConditionalExpression') {
    child = 0;
  }

  // Comparisons of comparisons are parenthesized on either side, for the reader
  const isComparison = parent === PRECEDENCE['==='] || parent === PRECEDENCE['>'];
  const needed = child < parent || (child === parent && (isRight || isComparison));
  return needed ? `(${expr})` : expr;
}

export { wrapOperand, extractValue, extractIdentifier, buildAssignment, isBooleanExpression, createExtractionHelpers, COMPARISON_OPS, COMPLEX_INDEX };

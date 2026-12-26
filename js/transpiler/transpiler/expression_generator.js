/**
 * INAV Expression Generator Helper
 *
 * Location: js/transpiler/transpiler/expression_generator.js
 *
 * Handles generation of expression logic (Math functions, mapInput/Output, arithmetic).
 * Extracted from codegen.js to improve modularity.
 */

'use strict';

import { OPERATION, OPERAND_TYPE } from './inav_constants.js';
import { isBooleanExpression } from './expression_utils.js';

const COMPARISON_OPERATORS = ['===', '==', '!==', '!=', '<', '>', '<=', '>='];

/**
 * Helper class for generating expression logic
 */
class ExpressionGenerator {
  /**
   * @param {Object} context - Context object containing dependencies
   * @param {Function} context.pushLogicCommand - Function to push logic commands
   * @param {Function} context.getOperand - Function to get operand from value
   * @param {Function} context.validateFunctionArgs - Function to validate function arguments
   * @param {Function} context.getArithmeticOperation - Function to get arithmetic operation
   * @param {Object} context.errorHandler - Error handler instance
   * @param {Object} context.arrowHelper - Arrow helper instance for identifier extraction
   * @param {Object} context.conditionGenerator - Condition generator for ternary expressions
   */
  constructor(context) {
    this.pushLogicCommand = context.pushLogicCommand;
    this.getOperand = context.getOperand;
    this.validateFunctionArgs = context.validateFunctionArgs;
    this.getArithmeticOperation = context.getArithmeticOperation;
    this.errorHandler = context.errorHandler;
    this.arrowHelper = context.arrowHelper;
    this.conditionGenerator = context.conditionGenerator;
    this.getLcActivator = context.getLcActivator;
  }

  /**
   * Generate expression logic
   * @param {Object} expr - Expression AST node
   * @param {number} activatorId - Activator LC index
   * @returns {Object} Operand object {type, value}
   */
  generate(expr, activatorId) {
    if (!expr || !expr.type) {
      this.errorHandler.addError('Unsupported value expression', expr || null, 'unsupported_expression');
      return { type: OPERAND_TYPE.VALUE, value: 0 };
    }

    switch (expr.type) {
      case 'CallExpression':
        return this.generateCall(expr, activatorId);
      case 'BinaryExpression':
        return this.generateBinary(expr, activatorId);
      case 'Literal':
        // Direct literal value (number, boolean, etc.)
        return { type: OPERAND_TYPE.VALUE, value: expr.value };
      case 'Identifier':
      case 'MemberExpression':
        // Variable reference - delegate to getOperand
        return this.getOperand(expr, activatorId);
      case 'ConditionalExpression':
        return this.generateConditional(expr, activatorId);
      case 'UnaryExpression': {
        // A negative constant, e.g. a raw -300 in a call argument
        const arg = expr.argument;
        const n = typeof arg === 'number' ? arg : (arg?.type === 'Literal' && typeof arg.value === 'number' ? arg.value : undefined);
        if (expr.operator === '-' && n !== undefined) {
          return { type: OPERAND_TYPE.VALUE, value: -n };
        }
        this.errorHandler.addError(
          `Unary '${expr.operator}' is not supported on a non-constant value${expr.operator === '-' ? '. Write 0 - x' : ''}`,
          expr,
          'unsupported_expression'
        );
        return { type: OPERAND_TYPE.VALUE, value: 0 };
      }
      default:
        this.errorHandler.addError(
          `Unsupported expression type: ${expr.type}. Use arithmetic operators (+, -, *, /) or supported functions`,
          expr,
          'unsupported_expression'
        );
        return { type: OPERAND_TYPE.VALUE, value: 0 };
    }
  }

  /**
   * Generate conditional (ternary) expression as value.
   * An inactive LC has the value 0, so each branch is a value LC gated by its condition:
   *   cond ? val : 0   ->  ADD(val, 0) [activator cond]
   *   cond ? a : b     ->  ADD(a, 0) [cond] + ADD(b, 0) [NOT cond]
   * A branch value that is already an LC with this condition as its activator is used as is;
   * any other LC (a const, a cached comparison) is wrapped, as it is not gated by the condition.
   * @private
   */
  generateConditional(expr, activatorId) {
    const { test, consequent, alternate } = expr;
    const condLcIndex = this.conditionGenerator.generate(test, activatorId ?? -1);
    const gatedValue = (node, gate) => {
      // The parser gives a property in an assigned value as its path string
      const ast = typeof node === 'string' ? { type: 'MemberExpression', value: node } : node;
      if (isBooleanExpression(ast)) return this.conditionGenerator.generate(ast, gate);
      const operand = this.getOperand(node, gate);
      if (operand.type === OPERAND_TYPE.LC && this.getLcActivator(operand.value) === gate) return operand.value;
      return this.pushLogicCommand(OPERATION.ADD, operand, { type: OPERAND_TYPE.VALUE, value: 0 }, gate);
    };

    const consequentLcIndex = gatedValue(consequent, condLcIndex);
    if (alternate === 0 || (alternate.type === 'Literal' && alternate.value === 0)) {
      return { type: OPERAND_TYPE.LC, value: consequentLcIndex };
    }

    const notCondLcIndex = this.pushLogicCommand(OPERATION.NOT,
      { type: OPERAND_TYPE.LC, value: condLcIndex },
      { type: OPERAND_TYPE.VALUE, value: 0 },
      activatorId
    );
    const alternateLcIndex = gatedValue(alternate, notCondLcIndex);

    // Exactly one branch is active, the other is 0
    const resultLcIndex = this.pushLogicCommand(OPERATION.ADD,
      { type: OPERAND_TYPE.LC, value: consequentLcIndex },
      { type: OPERAND_TYPE.LC, value: alternateLcIndex },
      activatorId
    );
    return { type: OPERAND_TYPE.LC, value: resultLcIndex };
  }

  /**
   * Generate call expression (Math methods, mapInput, mapOutput)
   * @private
   */
  generateCall(expr, activatorId) {
    // Check if it's a Math method
    if (expr.callee && expr.callee.type === 'MemberExpression' &&
        expr.callee.object && expr.callee.object.name === 'Math') {
      return this.generateMathCall(expr, activatorId);
    }

    // Check for helper functions - backward compat: mapInput()
    let funcName = null;
    if (expr.callee.type === 'Identifier') {
      funcName = expr.callee.name;
    }
    // Check for helper functions - new syntax: inav.helpers.mapInput()
    else if (expr.callee.object?.property?.name === 'helpers') {
      funcName = expr.callee.property?.name;
    }

    // If not a helper function call, unknown function
    if (!funcName) {
      this.errorHandler.addError('Unknown function call', expr);
      return { type: OPERAND_TYPE.VALUE, value: 0 };
    }

    // Handle mapInput(value, maxValue) - MAP_INPUT
    // Scales value from [0:maxValue] to [0:1000]
    if (funcName === 'mapInput') {
      if (!this.validateFunctionArgs('mapInput', expr.arguments, 2, expr)) {
        return { type: OPERAND_TYPE.VALUE, value: 0 };
      }

      const value = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[0]) || expr.arguments[0], activatorId);
      const maxValue = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[1]) || expr.arguments[1], activatorId);

      return { type: OPERAND_TYPE.LC, value: this.pushLogicCommand(OPERATION.MAP_INPUT, value, maxValue, activatorId) };
    }

    // Handle mapOutput(value, maxValue) - MAP_OUTPUT
    // Scales value from [0:1000] to [0:maxValue]
    if (funcName === 'mapOutput') {
      if (!this.validateFunctionArgs('mapOutput', expr.arguments, 2, expr)) {
        return { type: OPERAND_TYPE.VALUE, value: 0 };
      }

      const value = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[0]) || expr.arguments[0], activatorId);
      const maxValue = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[1]) || expr.arguments[1], activatorId);

      return { type: OPERAND_TYPE.LC, value: this.pushLogicCommand(OPERATION.MAP_OUTPUT, value, maxValue, activatorId) };
    }

    // Not a recognized function
    const methodName = expr.callee?.property?.name || funcName || 'unknown';
    this.errorHandler.addError(
      `Unsupported function: ${methodName}(). Supported: Math.abs/min/max/sin/cos/tan/acos/asin/atan2(), mapInput(), mapOutput()`,
      expr,
      'unsupported_function'
    );
    return { type: OPERAND_TYPE.VALUE, value: 0 };
  }

  /**
   * Generate Math method call (abs, min, max, sin, cos, tan, acos, asin, atan2)
   * @private
   */
  generateMathCall(expr, activatorId) {
    const mathMethod = expr.callee.property?.name;

    // Handle Math.abs(x)
    if (mathMethod === 'abs') {
      return this.generateMathAbs(expr, activatorId);
    }

    // Handle Math.min(a, b)
    if (mathMethod === 'min') {
      if (!this.validateFunctionArgs('Math.min', expr.arguments, 2, expr)) {
        return { type: OPERAND_TYPE.VALUE, value: 0 };
      }

      const left = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[0]) || expr.arguments[0], activatorId);
      const right = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[1]) || expr.arguments[1], activatorId);

      return { type: OPERAND_TYPE.LC, value: this.pushLogicCommand(OPERATION.MIN, left, right, activatorId) };
    }

    // Handle Math.max(a, b)
    if (mathMethod === 'max') {
      if (!this.validateFunctionArgs('Math.max', expr.arguments, 2, expr)) {
        return { type: OPERAND_TYPE.VALUE, value: 0 };
      }

      const left = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[0]) || expr.arguments[0], activatorId);
      const right = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[1]) || expr.arguments[1], activatorId);

      return { type: OPERAND_TYPE.LC, value: this.pushLogicCommand(OPERATION.MAX, left, right, activatorId) };
    }

    // Handle trigonometric functions
    if (mathMethod === 'sin' || mathMethod === 'cos' || mathMethod === 'tan') {
      return this.generateMathTrig(mathMethod, expr, activatorId);
    }

    // Handle inverse trigonometric functions
    if (mathMethod === 'acos' || mathMethod === 'asin') {
      if (!this.validateFunctionArgs(`Math.${mathMethod}`, expr.arguments, 1, expr)) {
        return { type: OPERAND_TYPE.VALUE, value: 0 };
      }

      const arg = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[0]) || expr.arguments[0], activatorId);
      const operation = mathMethod === 'acos' ? OPERATION.ACOS : OPERATION.ASIN;
      return { type: OPERAND_TYPE.LC, value: this.pushLogicCommand(operation, arg, { type: OPERAND_TYPE.VALUE, value: 0 }, activatorId) };
    }

    // Handle Math.atan2(y, x)
    if (mathMethod === 'atan2') {
      if (!this.validateFunctionArgs('Math.atan2', expr.arguments, 2, expr)) {
        return { type: OPERAND_TYPE.VALUE, value: 0 };
      }

      const y = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[0]) || expr.arguments[0], activatorId);
      const x = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[1]) || expr.arguments[1], activatorId);

      return { type: OPERAND_TYPE.LC, value: this.pushLogicCommand(OPERATION.ATAN2, y, x, activatorId) };
    }

    // Unsupported Math method
    this.errorHandler.addError(
      `Unsupported Math method: Math.${mathMethod}(). Supported: abs, min, max, sin, cos, tan, acos, asin, atan2`,
      expr,
      'unsupported_function'
    );
    return { type: OPERAND_TYPE.VALUE, value: 0 };
  }

  /**
   * Generate Math.abs(x) using max(x, 0 - x)
   * @private
   */
  generateMathAbs(expr, activatorId) {
    if (!this.validateFunctionArgs('Math.abs', expr.arguments, 1, expr)) {
      return { type: OPERAND_TYPE.VALUE, value: 0 };
    }

    const arg = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[0]) || expr.arguments[0], activatorId);

    // Compute abs using: abs(x) = max(x, 0 - x)
    const negId = this.pushLogicCommand(OPERATION.SUB,
      { type: OPERAND_TYPE.VALUE, value: 0 },
      arg,
      activatorId
    );

    const absId = this.pushLogicCommand(OPERATION.MAX,
      arg,
      { type: OPERAND_TYPE.LC, value: negId },
      activatorId
    );

    return { type: OPERAND_TYPE.LC, value: absId };
  }

  /**
   * Generate trigonometric function (sin, cos, tan)
   * @private
   */
  generateMathTrig(funcName, expr, activatorId) {
    const fullName = `Math.${funcName}`;
    if (!this.validateFunctionArgs(fullName, expr.arguments, 1, expr)) {
      return { type: OPERAND_TYPE.VALUE, value: 0 };
    }

    const arg = this.getOperand(this.arrowHelper.extractIdentifier(expr.arguments[0]) || expr.arguments[0], activatorId);

    // Map function name to operation
    const operation = funcName === 'sin' ? OPERATION.SIN :
                     funcName === 'cos' ? OPERATION.COS :
                     OPERATION.TAN;

    // INAV trig operations take degrees
    return { type: OPERAND_TYPE.LC, value: this.pushLogicCommand(operation, arg, { type: OPERAND_TYPE.VALUE, value: 0 }, activatorId) };
  }

  /**
   * Generate binary expression (arithmetic)
   * @private
   */
  generateBinary(expr, activatorId) {
    // A comparison used as a value is a condition LC, whose value is 1 or 0
    if (COMPARISON_OPERATORS.includes(expr.operator)) {
      return { type: OPERAND_TYPE.LC, value: this.conditionGenerator.generate(expr, activatorId ?? -1) };
    }

    const op = this.getArithmeticOperation(expr.operator);
    if (op === undefined) {
      this.errorHandler.addError(
        `Unsupported operator '${expr.operator}'. Use +, -, *, /, % or a comparison (===, !==, <, >, <=, >=)`,
        expr,
        'unsupported_operator'
      );
      return { type: OPERAND_TYPE.VALUE, value: 0 };
    }

    // Arithmetic: a + b, a - b, etc.
    const left = this.getOperand(this.arrowHelper.extractIdentifier(expr.left) || expr.left, activatorId);
    const right = this.getOperand(this.arrowHelper.extractIdentifier(expr.right) || expr.right, activatorId);
    return { type: OPERAND_TYPE.LC, value: this.pushLogicCommand(op, left, right, activatorId) };
  }
}

export { ExpressionGenerator };

/**
 * INAV Transpiler Error Handler
 *
 * Location: tabs/programming/transpiler/transpiler/error_handler.js
 *
 * Provides error and warning collection utilities for the transpiler.
 * Used by CodeGen to collect errors during generation and throw at the end.
 */

'use strict';

/**
 * Error Handler for Transpiler
 * Collects errors and warnings during code generation
 */
class ErrorHandler {
  constructor() {
    this.errors = [];
    this.warnings = [];
    this.currentNode = null; // Node being generated; locates errors reported without a node
  }

  /**
   * Reset error and warning collections
   */
  reset() {
    this.errors = [];
    this.warnings = [];
    this.currentNode = null;
  }

  /**
   * @param {Object} node - AST node
   * @returns {Object|null} Source location of the node, else of the node being generated
   */
  locationOf(node) {
    if (node?.loc?.start) return node.loc;
    return this.currentNode?.loc?.start ? this.currentNode.loc : null;
  }

  /**
   * Add error to collection
   * @param {string} message - Error message
   * @param {Object} node - AST node (optional, uses currentNode if not provided)
   * @param {string} code - Error code (optional)
   * @param {string} suggestion - Helpful suggestion (optional)
   */
  addError(message, node = null, code = null, suggestion = null) {
    const loc = this.locationOf(node);
    // An else branch is generated from its if's condition again, so the same error can be reported twice
    const at = (l) => l && `${l.start.line}:${l.start.column}-${l.end.line}:${l.end.column}`;
    if (this.errors.some(e => e.message === message && at(e.loc) === at(loc))) return;
    this.errors.push({
      message,
      line: loc ? loc.start.line : null,
      loc,
      type: 'error',
      code,
      suggestion
    });
  }

  /**
   * Add warning to collection
   * @param {string} message - Warning message
   * @param {Object} node - AST node (optional, uses currentNode if not provided)
   * @param {string} code - Warning code (optional)
   */
  addWarning(message, node = null, code = null) {
    const loc = this.locationOf(node);
    this.warnings.push({
      message,
      line: loc ? loc.start.line : null,
      loc,
      type: 'warning',
      code
    });
  }

  /**
   * Check if there are any errors
   * @returns {boolean} True if errors exist
   */
  hasErrors() {
    return this.errors.length > 0;
  }

  /**
   * Check if there are any warnings
   * @returns {boolean} True if warnings exist
   */
  hasWarnings() {
    return this.warnings.length > 0;
  }

  /**
   * Get all errors
   * @returns {Array} Array of error objects
   */
  getErrors() {
    return this.errors;
  }

  /**
   * Get all warnings
   * @returns {Array} Array of warning objects
   */
  getWarnings() {
    return this.warnings;
  }

  /**
   * Format errors as a single error message string
   * @returns {string} Formatted error message
   */
  formatErrors() {
    if (this.errors.length === 0) {
      return '';
    }

    const errorMsg = 'Code generation errors:\n' +
      this.errors.map(e => {
        const lineInfo = e.line ? ` (line ${e.line})` : '';
        return `  - ${e.message}${lineInfo}`;
      }).join('\n');

    return errorMsg;
  }

  /**
   * Throw error if any errors exist
   * @throws {Error} If errors are present
   */
  throwIfErrors(cause = undefined) {
    if (this.hasErrors()) {
      const error = new Error(this.formatErrors(), cause && { cause });
      error.diagnostics = this.errors;
      throw error;
    }
  }
}

export { ErrorHandler };

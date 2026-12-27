/**
 * Finds what an expression or statement refers to, in any of the forms the parser produces:
 * identifier strings ('gvar[0]'), simplified nodes ({type, value}) and raw Acorn nodes.
 */

'use strict';

import { extractIdentifier, extractValue } from './expression_utils.js';

const NOT_REFERENCES = new Set(['type', 'operator', 'operation', 'kind', 'raw', 'key', 'loc', 'conditionLoc', 'range']);

/**
 * @param {*} node
 * @param {Set<string>} [found]
 * @returns {Set<string>} e.g. 'gvar[0]', 'rc[5].high', 'flight.altitude', 'myVar', without 'inav.'.
 *   Also holds other strings from the tree, such as callee names.
 */
export function referencesIn(node, found = new Set()) {
  if (typeof node === 'string') {
    found.add(node.replace(/^inav\./, ''));
  } else if (Array.isArray(node)) {
    node.forEach(n => referencesIn(n, found));
  } else if (node && typeof node === 'object') {
    if (node.type === 'MemberExpression' && node.object) {
      referencesIn(extractIdentifier(node, extractValue), found);
      if (node.computed) referencesIn(node.property, found);
    } else if (node.type !== 'Literal') {
      for (const [key, child] of Object.entries(node)) {
        if (!NOT_REFERENCES.has(key)) referencesIn(child, found);
      }
    }
  }
  return found;
}

/**
 * @param {*} node - statement(s), including event handlers whose body is still raw Acorn nodes
 * @param {Set<string>} [found]
 * @returns {Set<string>} assignment targets anywhere in the statement(s), without 'inav.'
 */
export function assignmentTargetsIn(node, found = new Set()) {
  if (Array.isArray(node)) {
    node.forEach(n => assignmentTargetsIn(n, found));
  } else if (node && typeof node === 'object') {
    if (node.type === 'Assignment') found.add(node.target.replace(/^inav\./, ''));
    if (node.type === 'AssignmentExpression') referencesIn(node.left, found);
    for (const [key, child] of Object.entries(node)) {
      // reuseCondition points at another statement
      if (key !== 'reuseCondition') assignmentTargetsIn(child, found);
    }
  }
  return found;
}

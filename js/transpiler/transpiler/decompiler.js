/**
 * INAV Logic Conditions Decompiler
 *
 * Location: js/transpiler/transpiler/decompiler.js
 *
 * Converts INAV logic conditions back to JavaScript code.
 * Note: This is lossy - comments, variable names, and some structure is lost.
 */

'use strict';

import {
  OPERAND_TYPE,
  OPERATION,
  FLIGHT_MODE,
  getFlightParamName,
  getOperationName
} from './inav_constants.js';
import apiDefinitions from './../api/definitions/index.js';
import { ConditionDecompiler } from './condition_decompiler.js';
import { indexLcs, readsOf, writesBetween, writesOf, overlaps, effectsOf, conflicts, activatorChain, inlinedLcs, isStaleAt, directReads } from './decompile_order.js';
import { ActionDecompiler } from './action_decompiler.js';
import { buildReverseMapping } from './api_mapping_utility.js';
import { ActivatorHoistingManager } from './activator_hoisting.js';
import { getResultKind, RESULT_KIND, hasNameableResult, methodForProperty } from './action_results.js';

/**
 * Decompiler class
 */
class Decompiler {
  constructor() {
    this.warnings = [];
    this.variableMap = null;

    // Build reverse mapping from API definitions
    // Maps operand values back to property paths
    this.operandToProperty = buildReverseMapping(apiDefinitions);

    // Flight mode names mapping
    this.flightModeNames = {
      [FLIGHT_MODE.FAILSAFE]: 'failsafe',
      [FLIGHT_MODE.MANUAL]: 'manual',
      [FLIGHT_MODE.RTH]: 'rth',
      [FLIGHT_MODE.POSHOLD]: 'poshold',
      [FLIGHT_MODE.CRUISE]: 'cruise',
      [FLIGHT_MODE.ALTHOLD]: 'althold',
      [FLIGHT_MODE.ANGLE]: 'angle',
      [FLIGHT_MODE.HORIZON]: 'horizon',
      [FLIGHT_MODE.AIR]: 'air',
      [FLIGHT_MODE.USER1]: 'user1',
      [FLIGHT_MODE.USER2]: 'user2',
      [FLIGHT_MODE.COURSE_HOLD]: 'courseHold',
      [FLIGHT_MODE.USER3]: 'user3',
      [FLIGHT_MODE.USER4]: 'user4',
      [FLIGHT_MODE.ACRO]: 'acro',
      [FLIGHT_MODE.WAYPOINT_MISSION]: 'waypointMission',
      [FLIGHT_MODE.ANGLEHOLD]: 'anglehold'
    };

    // Initialize helper classes with dependency injection
    const context = {
      decompileOperand: this.decompileOperand.bind(this),
      getVarNameForGvar: this.getVarNameForGvar.bind(this),
      addWarning: this.addWarning.bind(this),
      isBooleanOperation: this.isBooleanOperation.bind(this),
      isHoisted: index => !!this.hoistingManager?.getHoistedVarName(index),
      getHoistedVarCounters: () => this.hoistedVarCounters  // Shared counter for unique hoisted var names
    };

    this.conditionDecompiler = new ConditionDecompiler(context);
    this.actionDecompiler = new ActionDecompiler(context);
  }

  /**
   * Add a warning to the warning list
   * @param {string} message - Warning message
   */
  addWarning(message) {
    this.warnings.push(message);
  }

  /**
   * Get property name from operand value
   * Uses centralized API definitions
   */
  getPropertyFromOperand(objectType, operandValue) {
    // Map operand types to object names
    const typeToObject = {
      [OPERAND_TYPE.FLIGHT]: 'flight',
      [OPERAND_TYPE.WAYPOINTS]: 'waypoint'
    };

    const objName = typeToObject[objectType];
    if (!objName) return null;

    // Look up in mapping (returns full path with inav. prefix)
    if (this.operandToProperty[objName] && this.operandToProperty[objName][operandValue]) {
      return this.operandToProperty[objName][operandValue];
    }

    return null;
  }

  /**
   * Check if an operation is an action (not a condition)
   * Action operations modify state rather than evaluate to true/false
   * @param {number} operation - Operation code
   * @returns {boolean} True if this is an action operation
   */
  isActionOperation(operation) {
    const actionOperations = [
      OPERATION.GVAR_SET,
      OPERATION.GVAR_INC,
      OPERATION.GVAR_DEC,
      OPERATION.PORT_SET,
      OPERATION.OVERRIDE_ARMING_SAFETY,
      OPERATION.OVERRIDE_THROTTLE_SCALE,
      OPERATION.SWAP_ROLL_YAW,
      OPERATION.SET_VTX_POWER_LEVEL,
      OPERATION.INVERT_ROLL,
      OPERATION.INVERT_PITCH,
      OPERATION.INVERT_YAW,
      OPERATION.OVERRIDE_THROTTLE,
      OPERATION.SET_VTX_BAND,
      OPERATION.SET_VTX_CHANNEL,
      OPERATION.SET_OSD_LAYOUT,
      OPERATION.RC_CHANNEL_OVERRIDE,
      OPERATION.SET_HEADING_TARGET,
      OPERATION.LOITER_OVERRIDE,
      OPERATION.OVERRIDE_MIN_GROUND_SPEED,
      OPERATION.SET_PROFILE,
      OPERATION.FLIGHT_AXIS_ANGLE_OVERRIDE,
      OPERATION.FLIGHT_AXIS_RATE_OVERRIDE,
      OPERATION.PINIO_PWM,
      OPERATION.DISABLE_GPS_FIX,
      OPERATION.RESET_MAG_CALIBRATION,
      OPERATION.SET_GIMBAL_SENSITIVITY
    ];
    return actionOperations.includes(operation);
  }

  /**
   * Check if an operation returns a value that could be externally referenced.
   * External references include Global Functions that can source from LC results.
   * Action operations (overrides, sets) put values somewhere explicitly, so they
   * cannot be externally referenced - the value goes to a specific target.
   * @param {number} operation - Operation code
   * @returns {boolean} True if this operation's result could be read externally
   */
  couldBeExternallyReferenced(operation) {
    // Action operations explicitly put values somewhere (override, set, gvar assignment)
    // They cannot be externally referenced because the value goes to a target
    return !this.isActionOperation(operation);
  }

  /**
   * Check if an operation produces a boolean result (condition) vs a numeric value
   * Boolean operations can be chained in if() conditions with &&
   * Value operations (arithmetic, min/max, etc.) compute intermediate values
   * @param {number} operation - Operation code
   * @returns {boolean} True if this produces a boolean result
   */
  isBooleanOperation(operation) {
    const booleanOperations = [
      OPERATION.TRUE,
      OPERATION.EQUAL,
      OPERATION.GREATER_THAN,
      OPERATION.LOWER_THAN,
      OPERATION.LOW,
      OPERATION.MID,
      OPERATION.HIGH,
      OPERATION.AND,
      OPERATION.OR,
      OPERATION.XOR,
      OPERATION.NAND,
      OPERATION.NOR,
      OPERATION.NOT,
      OPERATION.STICKY,
      OPERATION.EDGE,
      OPERATION.DELAY,
      OPERATION.TIMER,
      OPERATION.DELTA,
      OPERATION.APPROX_EQUAL
    ];
    return booleanOperations.includes(operation);
  }

  /**
   * Main decompilation function
   * @param {Array} logicConditions - Array of logic condition objects from FC
   * @param {Object} variableMap - Optional variable map for name preservation
   * @returns {Object} Decompilation result with code and metadata
   */
  decompile(logicConditions, variableMap = null) {
    this.warnings = [];
    this.variableMap = variableMap;
    this.stickyVarNames = new Map(); // Map LC index -> generated variable name
    this.predeclaredStickyVars = new Set(); // Track stickys with activators that need pre-declaration
    this.actionResultNames = new Map(); // Map LC index -> const name for action results read by other LCs
    this.hoistedAwayLCs = new Set(); // Action LCs (and activators only they needed) emitted as `const x = cond && action`
    // Note: All INAV objects are always imported for user convenience
    this.inlineDeclaredVars = new Set(); // Track let variables declared inline in body
    this.hoistedVarCounters = new Map(); // Track counters for hoisted variable names (e.g., min, min2, min3)
    this.lcToLineMapping = {}; // Track which LC maps to which line in final JavaScript (for active LC highlighting)
    this._tempLcLines = []; // Temporary storage: [{lcIndex, relativeLineOffset}] during generation

    // Create hoisting manager for activator-wrapped LCs
    this.hoistingManager = new ActivatorHoistingManager({
      isActionOperation: this.isActionOperation.bind(this)
    });

    if (!logicConditions || !Array.isArray(logicConditions)) {
      return {
        success: false,
        error: 'Invalid logic conditions array',
        code: '',
        warnings: []
      };
    }

    // Filter enabled conditions, tracking gaps for formatting
    const enabled = [];
    let consecutiveGaps = 0;
    for (const lc of logicConditions) {
        // Track unused slots - consecutive gaps become line breaks for readability
        if (lc.enabled === 0 && lc.operation === 0 && lc.activatorId === -1) {
            consecutiveGaps++;
            continue;
        }
        // Insert a gap marker if we had unused slots before this condition
        if (consecutiveGaps > 0 && enabled.length > 0) {
            enabled.push({ _gap: true });
            consecutiveGaps = 0;
        }
        if (lc.enabled) {
            enabled.push(lc);
            consecutiveGaps = 0;
        }
    }

    if (enabled.length === 0) {
      this.addWarning('No enabled logic conditions found');
      return {
        success: true,
        code: this.generateBoilerplate('// No logic conditions found'),
        lcToLineMapping: {},
        warnings: this.warnings,
        stats: { total: logicConditions.length, enabled: 0, groups: 0 }
      };
    }

    // Use tree-based decompilation for proper nesting
    const codeBlocks = this.decompileWithTrees(enabled);

    let code = this.generateBoilerplate(codeBlocks.join('\n\n'));

    // Apply custom variable names from variable map as a final rename pass
    code = this.applyCustomVariableNames(code, enabled);

    // Build LC-to-line mapping for active highlighting feature
    // Convert tracked lines to actual line numbers in the final code
    this.finalizeLcLineMapping(code, enabled);

    return {
      success: true,
      code,
      lcToLineMapping: this.lcToLineMapping,
      warnings: this.warnings,
      stats: {
        total: logicConditions.length,
        enabled: enabled.length,
        groups: codeBlocks.length
      }
    };
  }

  /**
   * Apply custom variable names from variable map as a final rename pass.
   * This renames cond1, cond2, etc. to user-defined names if available.
   * @param {string} code - The generated code with generic names
   * @param {Array} conditions - All logic conditions
   * @returns {string} Code with custom variable names applied
   */
  applyCustomVariableNames(code, conditions) {
    if (!this.variableMap || !this.variableMap.let_variables) {
      return code;
    }

    // Build mapping: LC index -> custom variable name
    const lcIndexToCustomName = new Map();
    for (const [customName, info] of Object.entries(this.variableMap.let_variables)) {
      if (info.lcIndex !== null && info.lcIndex !== undefined) {
        lcIndexToCustomName.set(info.lcIndex, customName);
      }
    }

    // Build mapping: LC index -> generated name (cond1, cond2, etc.)
    const lcIndexToGeneratedName = new Map();
    for (const [lcIndex, entry] of this.hoistingManager.hoistedActivatorVars.entries()) {
      lcIndexToGeneratedName.set(lcIndex, entry.varName);
    }

    // For each LC that has both a custom name and a generated name, rename
    const renames = new Map(); // generatedName -> customName
    for (const [lcIndex, customName] of lcIndexToCustomName.entries()) {
      const generatedName = lcIndexToGeneratedName.get(lcIndex);
      if (generatedName) {
        renames.set(generatedName, customName);
      }
    }

    // Apply renames (use word boundaries to avoid partial matches)
    for (const [generatedName, customName] of renames.entries()) {
      const regex = new RegExp(`\\b${generatedName}\\b`, 'g');
      code = code.replace(regex, customName);
    }

    return code;
  }

  /**
   * Decompile using tree-based approach for proper nesting
   * @param {Array} conditions - Enabled logic conditions
   * @returns {Array} Array of code blocks
   */
  decompileWithTrees(conditions) {
    const codeBlocks = [];
    const processed = new Set();

    // Find LCs that are referenced by special operations (EDGE, STICKY, DELAY)
    // These should not be rendered as standalone - they're part of the special op
    const referencedBySpecialOps = new Set();
    for (const lc of conditions) {
      if (lc._gap) continue;

      if (lc.operation === OPERATION.EDGE || lc.operation === OPERATION.DELAY) {
        if (lc.operandAType === OPERAND_TYPE.LC) {
          referencedBySpecialOps.add(lc.operandAValue);
        }
      } else if (lc.operation === OPERATION.STICKY) {
        if (lc.operandAType === OPERAND_TYPE.LC) {
          referencedBySpecialOps.add(lc.operandAValue);
        }
        if (lc.operandBType === OPERAND_TYPE.LC) {
          referencedBySpecialOps.add(lc.operandBValue);
        }
      }
    }

    // Find LCs that are referenced as operands by other LCs
    // These are helper/intermediate values that shouldn't be standalone blocks
    const referencedAsOperand = new Set();

    // Count how many times each LC is referenced (for hoisting duplicates)
    const referenceCount = new Map();

    // Track LC references for referencedAsOperand
    // Also track which STICKY/TIMERs are referenced (need to show their definition)
    const referencedStickyLCs = new Set();
    for (const lc of conditions) {
      if (lc._gap) continue;
      if (lc.operandAType === OPERAND_TYPE.LC) {
        referencedAsOperand.add(lc.operandAValue);
        referenceCount.set(lc.operandAValue, (referenceCount.get(lc.operandAValue) || 0) + 1);
        const refLC = conditions.find(c => c.index === lc.operandAValue);
        if (refLC && (refLC.operation === OPERATION.STICKY || refLC.operation === OPERATION.TIMER)) {
          referencedStickyLCs.add(lc.operandAValue);
        }
      }
      if (lc.operandBType === OPERAND_TYPE.LC) {
        referencedAsOperand.add(lc.operandBValue);
        referenceCount.set(lc.operandBValue, (referenceCount.get(lc.operandBValue) || 0) + 1);
        const refLC = conditions.find(c => c.index === lc.operandBValue);
        if (refLC && (refLC.operation === OPERATION.STICKY || refLC.operation === OPERATION.TIMER)) {
          referencedStickyLCs.add(lc.operandBValue);
        }
      }
    }
    this.referencedStickyLCs = referencedStickyLCs;

    // Generate variable names for ALL STICKY/TIMER LCs (not just referenced ones)
    // This allows consistent rendering as variable + if block
    let stickyVarCount = 1;
    for (const lc of conditions) {
      if (lc._gap) continue;
      if (lc.operation === OPERATION.STICKY || lc.operation === OPERATION.TIMER) {
        const varName = `latch${stickyVarCount++}`;
        this.stickyVarNames.set(lc.index, varName);
        // Track stickys with activators for pre-declaration
        // These are defined inside if blocks but may be referenced from outside
        if (lc.activatorId !== -1) {
          this.predeclaredStickyVars.add(lc.index);
        }
      }
    }

    // Name the result of actions that other LCs read (const x = [cond &&] action)
    this.registerActionResults(conditions, referencedAsOperand, referencedBySpecialOps);

    // Identify which LCs should be hoisted to variables (via hoisting manager)
    // Pass variable map to preserve custom variable names (expression match first, LC index fallback)
    this.hoistingManager.identifyHoistedVars(conditions, referencedAsOperand, referenceCount, this.variableMap, this);
    const byIndex = indexLcs(conditions);
    this.warnForwardReads(byIndex);
    this.unhoistStaleTopConsts(byIndex);
    const positioned = this.findStaleReads(conditions, byIndex);
    this.positionTopConstsReadingPositioned(byIndex, positioned);
    for (const index of positioned) {
      const gates = conditions.some(c => !c._gap && c.activatorId === index);
      if (byIndex.get(index).activatorId !== -1 && !gates) processed.add(index);
    }

    // Emit global-scoped hoisted vars at top (scopeLcIndex === -1)
    // Scoped vars (scopeLcIndex !== -1) will be emitted inside their respective if-blocks
    const topConsts = [];
    // Action result constants are emitted in the same pass, in LC index order, so that every
    // name is declared before the LCs that read it.
    const globalHoisted = [
      ...this.hoistingManager.getHoistedVarsInScope(-1),
      ...Array.from(this.actionResultNames, ([lcIndex, varName]) => ({ lcIndex, varName, isActionResult: true }))
    ].sort((a, b) => a.lcIndex - b.lcIndex);
    for (const hoisted of globalHoisted) {
      const {lcIndex, varName} = hoisted;
      const lc = conditions.find(c => c.index === lcIndex);
      if (!lc) continue;

      if (hoisted.isActionResult) {
        topConsts.push({ lcIndex, line: this.renderActionResult(lc, varName, conditions), actionResult: true });
        processed.add(lcIndex);
        continue;
      }

      // Check if this LC has children (other LCs using it as activator)
      const hasChildren = conditions.some(c => !c._gap && c.activatorId === lcIndex);

      // Root LCs (no activator) vs LCs with activators are emitted differently
      if (lc.activatorId === -1) {
        // Root LC - just decompile the expression directly
        const expr = this.decompileCondition(lc, conditions, new Set());
        topConsts.push({ lcIndex, line: `const ${varName} = ${expr};` });
        // If this root LC has children, DON'T mark as processed
        // It needs to be rendered as an if-block later
        if (!hasChildren) {
          processed.add(lcIndex);
        }
      } else {
        // LC with activator - wrap in ternary to preserve activator semantics
        // Pass activator context to prevent redundant wrapping
        const innerExpr = this.decompileConditionInActivatorContext(lc, conditions, lc.activatorId);
        const activatorExpr = this.decompileOperand(OPERAND_TYPE.LC, lc.activatorId, conditions, new Set());
        topConsts.push({ lcIndex, line: `const ${varName} = ${activatorExpr} ? (${innerExpr}) : 0;` });
        // LCs with activators are always fully handled by hoisting
        processed.add(lcIndex);
      }
    }

    for (const lcIndex of this.hoistedAwayLCs) {
      processed.add(lcIndex);
    }

    // Find root conditions (activatorId === -1) that should be rendered
    // Include gap markers to preserve visual grouping from original LC layout
    const roots = conditions.filter(lc => {
      if (lc._gap) return true;  // Keep gap markers for visual separation
      if (lc.activatorId !== -1) return false;
      if (this.hoistedAwayLCs.has(lc.index)) return false;
      // Its readers use the latch variable this declares
      if (referencedStickyLCs.has(lc.index)) return true;

      // Check if this LC has children (other LCs using it as activator)
      const hasChildren = conditions.some(c => !c._gap && c.activatorId === lc.index && !this.hoistedAwayLCs.has(c.index));

      // Skip if only referenced by special ops (EDGE, STICKY, DELAY operands)
      // BUT keep if it has children that depend on it as activator
      if (referencedBySpecialOps.has(lc.index) && !hasChildren) return false;

      // Skip if only used as operand by other LCs (helper conditions)
      // These are intermediate computations used by other LCs
      if (referencedAsOperand.has(lc.index) && !this.isActionOperation(lc.operation)) {
        if (!hasChildren) return false;
      }

      return true;
    });

    // Deferring if bodies can name an LC that is not a top-level statement yet; the statements are
    // then laid out again with its const in place
    const processedBeforeLayout = new Set(processed);
    let items;
    let deferred;
    for (;;) {
      const warningCount = this.warnings.length;
      processed.clear();
      for (const index of processedBeforeLayout) processed.add(index);
      items = [];
      for (const rootLc of roots) {
        if (rootLc._gap) items.push({ gap: true });
        else if (!processed.has(rootLc.index)) items.push({ lc: rootLc, tree: this.buildConditionTree(rootLc, conditions, processed) });
      }
      for (const index of [...positioned].sort((a, b) => a - b)) {
        const at = items.findIndex(item => item.lc?.index === index);
        if (at === -1) {
          items.splice(this.positionedConstAt(items, index, byIndex), 0, { lc: byIndex.get(index), positioned: true });
        } else if (at > 0 && items[at - 1].tree && this.isElseOf(items[at].lc, items[at - 1].lc)) {
          // NOT(if condition) has the if condition's value, so it is declared before the if,
          // where both the if and the else body can read it
          const ifLc = items[at - 1].lc;
          items[at].declared = true;
          items.splice(at - 1, 0, { lc: items[at].lc, positioned: true, at: ifLc.index });
        } else {
          // A root is declared just before its if, so that consts its body reads can go in between
          items.splice(at, 0, { lc: items[at].lc, positioned: true });
          items[at + 1].declared = true;
        }
      }
      const newStatements = new Set();
      deferred = this.deferOutOfOrderChildren(items, conditions, byIndex, positioned, newStatements);
      if (newStatements.size === 0) {
        this.warnOutOfOrder(items, deferred, byIndex, positioned);
        break;
      }
      this.warnings.length = warningCount;
      for (const index of newStatements) {
        const gates = conditions.some(c => !c._gap && c.activatorId === index);
        if (byIndex.get(index).activatorId !== -1 && !gates) processedBeforeLayout.add(index);
      }
      this.positionTopConstsReadingPositioned(byIndex, positioned);
    }

    for (const { lcIndex, line, actionResult } of topConsts) {
      if (actionResult || this.hoistingManager.hoistedActivatorVars.get(lcIndex)?.scopeLcIndex === -1) codeBlocks.push(line);
    }
    // Pre-declare sticky variables that have activators
    // These are defined inside if-blocks but may be referenced from outside
    // Pre-declaration makes scope explicit: var latch1; ... if (cond) { latch1 = sticky({...}); }
    for (const lcIndex of this.predeclaredStickyVars) {
      const varName = this.stickyVarNames.get(lcIndex);
      if (varName) {
        codeBlocks.push(`var ${varName};`);
      }
    }

    let previousIf = null; // root if rendered last, for its else branch (see renderSiblings)
    items.forEach((item, i) => {
      if (item.gap) {
        // Empty string becomes extra blank line when joined
        if (codeBlocks.length > 0) codeBlocks.push('');
        previousIf = null;
      } else if (item.positioned) {
        codeBlocks.push(this.positionedConst(item.lc, conditions, item.at));
        previousIf = null;
      } else {
        previousIf = this.renderRoot(item, conditions, codeBlocks, previousIf, positioned);
      }
      for (const group of deferred.get(i) || []) {
        codeBlocks.push(this.renderDeferred(group, conditions));
        previousIf = null;
      }
    });

    // Handle any orphaned conditions (with non-root activators that weren't processed)
    for (const lc of conditions) {
      if (lc._gap) continue;
      if (processed.has(lc.index)) continue;
      if (referencedBySpecialOps.has(lc.index)) continue;
      if (referencedAsOperand.has(lc.index)) continue; // Skip helper conditions

      // This condition has an activator that doesn't exist or wasn't processed
      if (this.isActionOperation(lc.operation)) {
        // Action with missing activator - warn and output as orphaned
        this.addWarning(`Logic condition ${lc.index} has unprocessed activator ${lc.activatorId}`);
        const action = this.decompileAction(lc, conditions);
        codeBlocks.push(`// Orphaned action (activator ${lc.activatorId} not found)\n${action}`);
      } else if (this.couldBeExternallyReferenced(lc.operation)) {
        // Non-action with missing activator - could be externally referenced
        const condStr = this.decompileCondition(lc, conditions);
        codeBlocks.push(`if (${condStr}) { /* LC ${lc.index}: for external reference */ }`);
      }
      processed.add(lc.index);
    }

    return codeBlocks;
  }

  /**
   * Render one root tree as a top-level statement
   * @returns {Object|null} the if this statement leaves open for an else, as previousIf
   */
  renderRoot({ lc: rootLc, tree, declared }, conditions, codeBlocks, previousIf, positioned) {
    if (previousIf && this.isElseOf(rootLc, previousIf.lc)) {
      const elseBody = this.renderSiblings(tree.children, conditions, 1);
      codeBlocks[previousIf.at] = codeBlocks[previousIf.at].replace(/\}$/, '} else {') +
        elseBody.map(code => '\n' + code).join('') + '\n}';
      return null;
    }
    if (positioned.has(rootLc.index) && !declared) codeBlocks.push(this.positionedConst(rootLc, conditions));
    const hasChildren = conditions.some(c => c.activatorId === rootLc.index && !this.hoistedAwayLCs.has(c.index));
    if (hasChildren && tree.children.length === 0) return null; // all moved by deferOutOfOrderChildren

    // A standalone condition that could be externally referenced
    // (no children, not an action, could be read by Global Functions or other features)
    if (!hasChildren &&
        !this.isActionOperation(rootLc.operation) &&
        !this.referencedStickyLCs.has(rootLc.index) &&
        this.couldBeExternallyReferenced(rootLc.operation)) {
      const condStr = this.hoistingManager.getHoistedVarName(rootLc.index) || this.decompileCondition(rootLc, conditions);
      codeBlocks.push(`if (${condStr}) { /* LC ${rootLc.index}: for external reference */ }`);
      return { lc: rootLc, at: codeBlocks.length - 1 };
    }

    const code = this.decompileTree(tree, conditions, 0);
    if (!code || !code.trim()) return null;
    codeBlocks.push(code);
    const isPlainIf = this.isBooleanOperation(rootLc.operation) &&
      !this.detectSpecialPatternForNode(tree, conditions) && /\}$/.test(code);
    return isPlainIf ? { lc: rootLc, at: codeBlocks.length - 1 } : null;
  }

  /**
   * `const name = <value>;` declared where the firmware evaluates the LC
   * @param {number} at - LC index whose position the declaration takes, if not the LC's own
   */
  positionedConst(lc, conditions, at = lc.index) {
    const varName = this.hoistingManager.getHoistedVarName(lc.index);
    const byIndex = indexLcs(conditions);
    const { inlined } = inlinedLcs(lc, byIndex, new Set(), index => index !== lc.index && this.isReadByName(byIndex.get(index)));
    if (isStaleAt(inlined, at, byIndex)) {
      this.addWarning(`An LC that LC ${lc.index} reads depends on a gvar written before LC ${lc.index} runs; the decompiled code may read the new value`);
    }
    if (lc.activatorId === -1) {
      return `const ${varName} = ${this.decompileCondition(lc, conditions, new Set())};`;
    }
    const innerExpr = this.decompileConditionInActivatorContext(lc, conditions, lc.activatorId);
    const activatorExpr = this.decompileOperand(OPERAND_TYPE.LC, lc.activatorId, conditions, new Set());
    return `const ${varName} = ${activatorExpr} ? (${innerExpr}) : 0;`;
  }

  /**
   * Where to declare a positioned const: by its index, or before the if (and the else-ifs merged
   * into it) whose body the firmware is running when it reaches the const, so the body can read it.
   * Moving it earlier is only correct if the LCs it moves ahead of write nothing it reads.
   * @private
   */
  positionedConstAt(items, index, byIndex) {
    const at = items.findIndex(item => item.lc && item.lc.index > index);
    const end = at === -1 ? items.length : at;
    let start = end - 1;
    if (!items[start]?.tree || Math.max(...this.subtreeIndices(items[start].tree)) < index) return end;
    while (start > 0 && items[start - 1].tree && this.isElseOf(items[start].lc, items[start - 1].lc)) start--;
    const moved = writesBetween(items[start].lc.index - 1, index, byIndex);
    return overlaps(moved, readsOf(byIndex.get(index), byIndex)) ? end : start;
  }

  /** @private */
  nameLc(lcIndex) {
    const vars = this.hoistingManager.hoistedActivatorVars;
    if (!vars.has(lcIndex)) vars.set(lcIndex, { varName: `cond${vars.size + 1}`, scopeLcIndex: 'positioned' });
  }

  /**
   * LCs read (as an operand) after a write to something they read. Inlined at the reader, such
   * an LC would see the written value, so it becomes a const declared at its own position.
   * @returns {Set<number>} LC indices, each named via the hoisting manager
   */
  findStaleReads(conditions, byIndex) {
    const stale = new Set();
    const isNamed = index => stale.has(index) || this.isReadByName(byIndex.get(index));
    for (const reader of byIndex.values()) {
      for (const [type, value] of [[reader.operandAType, reader.operandAValue], [reader.operandBType, reader.operandBValue]]) {
        const lc = type === OPERAND_TYPE.LC ? byIndex.get(value) : undefined;
        if (!lc || lc.index >= reader.index || stale.has(lc.index) || this.hoistingManager.getHoistedVarName(lc.index)) continue;
        if (this.isReadByName(lc) || this.isActionOperation(lc.operation)) continue;
        // rendered as `} else {`, unless lc is an else itself
        if (this.isAdjacentElse(reader, lc, conditions) &&
            !this.isAdjacentElse(lc, byIndex.get(lc.operandAValue) || lc, conditions)) continue;
        const { inlined } = inlinedLcs(lc, byIndex, activatorChain(reader.activatorId, byIndex), isNamed);
        if (!isStaleAt(inlined, reader.index, byIndex)) continue;
        const inScope = this.hoistingManager.findStickyInActivatorChain(lc.index, conditions) !== -1;
        if (inScope) {
          this.addWarning(`LC ${lc.index} is read by LC ${reader.index} after a gvar it reads is written; the decompiled code may read the new value`);
          continue;
        }
        stale.add(lc.index);
      }
    }
    for (const index of [...stale].sort((a, b) => a - b)) this.nameLc(index);
    return stale;
  }

  /**
   * An LC reading an LC at or after its own index gets that LC's value from the previous cycle.
   * Decompiled code expresses this only for a latch variable, which keeps its value across cycles.
   * @private
   */
  warnForwardReads(byIndex) {
    const isLatch = index => this.stickyVarNames.has(index);
    for (const lc of byIndex.values()) {
      const reads = [lc.activatorId];
      if (lc.operandAType === OPERAND_TYPE.LC) reads.push(lc.operandAValue);
      if (lc.operandBType === OPERAND_TYPE.LC) reads.push(lc.operandBValue);
      for (const index of reads) {
        if (index >= lc.index && byIndex.has(index) && !isLatch(index)) {
          this.addWarning(`LC ${lc.index} reads LC ${index}, which the firmware evaluates after it, so it gets the previous cycle's value; the decompiled code uses the current value`);
        }
      }
    }
  }

  /** @private */
  isReadByName(lc) {
    const stateful = [OPERATION.STICKY, OPERATION.TIMER, OPERATION.DELAY, OPERATION.EDGE];
    return stateful.includes(lc.operation) || !!this.hoistingManager.getHoistedVarName(lc.index);
  }

  /**
   * A const declared at the top of the program is evaluated before every LC. One that reads a
   * value written before the firmware evaluates it is inlined where it is read instead, and
   * findStaleReads declares it at its own position if that is stale too.
   * @private
   */
  unhoistStaleTopConsts(byIndex) {
    const isNamed = index => this.isReadByName(byIndex.get(index));
    for (const { lcIndex } of this.hoistingManager.getHoistedVarsInScope(-1)) {
      const lc = byIndex.get(lcIndex);
      if (!lc) continue;
      const { inlined } = inlinedLcs(lc, byIndex, new Set(), isNamed);
      if (isStaleAt(inlined, -1, byIndex)) this.hoistingManager.hoistedActivatorVars.delete(lcIndex);
    }
  }

  /**
   * A top const that reads a positioned const by name is declared at its own position too,
   * which is after the one it reads
   * @private
   */
  positionTopConstsReadingPositioned(byIndex, positioned) {
    const isNamed = index => this.isReadByName(byIndex.get(index));
    for (let moved = true; moved;) {
      moved = false;
      for (const { lcIndex } of this.hoistingManager.getHoistedVarsInScope(-1)) {
        const lc = byIndex.get(lcIndex);
        if (!lc) continue;
        const { named } = inlinedLcs(lc, byIndex, new Set(), isNamed);
        if (named.some(x => positioned.has(x.index))) {
          this.hoistingManager.hoistedActivatorVars.get(lcIndex).scopeLcIndex = 'positioned';
          positioned.add(lcIndex);
          moved = true;
        }
      }
    }
  }

  /** @private */
  subtreeIndices(node, out = []) {
    out.push(node.lc.index);
    for (const child of node.children) this.subtreeIndices(child, out);
    return out;
  }

  /**
   * A root's children are rendered inside its if, at the root's position. A child that the
   * firmware runs after a later top-level statement it depends on is moved to an `if` of its own
   * after that statement.
   * @param {Set<number>} newStatements - receives LCs it names that are not statements yet
   * @returns {Map<number, Array<{path, nodes}>>} item position -> deferred child groups
   */
  deferOutOfOrderChildren(items, conditions, byIndex, positioned, newStatements) {
    const deferred = new Map();
    // A positioned const is a statement that defines its name; a child using the name follows it.
    // A tree node that is positioned is rendered as `if (name)`.
    const withNames = (indices, result) => {
      for (const index of indices) {
        const lc = byIndex.get(index);
        if (positioned.has(index)) result.reads.add(`lc${index}`);
        for (const [type, value] of [[lc.operandAType, lc.operandAValue], [lc.operandBType, lc.operandBValue]]) {
          if (type === OPERAND_TYPE.LC && positioned.has(value)) result.reads.add(`lc${value}`);
        }
      }
      return result;
    };
    const subtreeEffects = indices => withNames(indices, effectsOf(indices, byIndex));
    const effects = items.map(item => {
      if (item.gap) return null;
      if (item.positioned) return { reads: readsOf(item.lc, byIndex), writes: new Set([`lc${item.lc.index}`]) };
      return subtreeEffects(this.subtreeIndices(item.tree));
    });
    // A positioned const comes before the if that tests it by name
    const startsBefore = (j, index) => items[j].gap || items[j].lc.index < index ||
      (items[j].positioned && items[j].lc.index === index);
    const conflictsWith = (childEffects, j) => effects[j] && conflicts(childEffects, effects[j]);

    // Places the children of `parent`, whose body is rendered at item position `at`. A child
    // whose subtree straddles a later item it conflicts with is split the same way, one level down.
    // Returns the last position a child went to; later siblings run after it in the firmware.
    const place = (parent, path, at) => {
      const splittable = !this.isActionOperation(parent.lc.operation) && !this.detectSpecialPatternForNode(parent, conditions);
      const keep = [];
      let after = at;
      for (const child of parent.children) {
        const subtree = this.subtreeIndices(child);
        const childEffects = subtreeEffects(subtree);
        let mustFollow = after;
        for (let j = after + 1; j < items.length && startsBefore(j, child.lc.index); j++) {
          if (conflictsWith(childEffects, j)) mustFollow = j;
        }
        if (mustFollow !== after && !splittable) {
          this.addWarning(`LC ${child.lc.index} runs after LC ${items[mustFollow].lc.index} in the firmware but before it in the decompiled code`);
          mustFollow = after;
        }
        const lastIndex = Math.max(...subtree);
        const straddled = [];
        for (let j = mustFollow + 1; j < items.length && startsBefore(j, lastIndex); j++) {
          if (!conflictsWith(childEffects, j)) continue;
          straddled.push(j);
          // Splitting re-tests the conditions above each part; a statement that only reads (an
          // LC kept for external reference) is not worth that
          if (child.children.length > 0 && effects[j].writes.size > 0) {
            after = Math.max(after, place(child, [...path, child.lc], mustFollow));
            if (child.children.length === 0) child.moved = true;
            straddled.length = 0;
            break;
          }
        }
        for (const j of straddled) {
          this.addWarning(`LCs under LC ${child.lc.index} run after LC ${items[j].lc.index} in the firmware but before it in the decompiled code`);
        }
        if (child.moved) continue; // its condition is tested where its children went
        if (mustFollow === at) {
          keep.push(child);
          continue;
        }
        after = Math.max(after, mustFollow);
        const groups = deferred.get(mustFollow) || [];
        const last = groups[groups.length - 1];
        if (last && last.path.length === path.length && last.path.every((lc, k) => lc === path[k])) {
          last.nodes.push(child);
        } else {
          groups.push({ path, nodes: [child] });
        }
        for (const lc of [...path, child.lc]) this.nameStaleInlined(lc, child.lc.index, items, byIndex, positioned, newStatements);
        deferred.set(mustFollow, groups);
      }
      parent.children = keep;
      return after;
    };

    items.forEach((item, i) => {
      if (item.tree && item.tree.children.length > 0) place(item.tree, [item.lc], i);
    });
    // A group placed before another group was deferred may conflict with it; the one with the
    // lower LC indices goes first
    const groupIndices = group => group.nodes.flatMap(node => this.subtreeIndices(node));
    for (let moved = true; moved;) {
      moved = false;
      for (const [p, groups] of deferred) {
        for (const group of [...groups]) {
          const own = groupIndices(group);
          const ownEffects = subtreeEffects(own);
          let target = p;
          for (const [q, others] of deferred) {
            if (q > target && others.some(other => other !== group &&
                Math.min(...groupIndices(other)) < Math.min(...own) &&
                conflicts(ownEffects, subtreeEffects(groupIndices(other))))) target = q;
          }
          if (target === p) continue;
          groups.splice(groups.indexOf(group), 1);
          deferred.set(target, [...(deferred.get(target) || []), group]);
          moved = true;
        }
      }
    }
    for (const groups of deferred.values()) groups.sort((a, b) => a.nodes[0].lc.index - b.nodes[0].lc.index);
    return deferred;
  }

  /**
   * Checks the decompiled code against the firmware's order. Every gvar read and write is listed
   * in the order it will be rendered, with the index of the LC that evaluates it in the firmware;
   * a pair that touches the same gvar must keep the firmware's order.
   * @private
   */
  warnOutOfOrder(items, deferred, byIndex, positioned) {
    const isNamed = index => positioned.has(index) || this.isReadByName(byIndex.get(index));
    const events = [];
    // The branches the current statement is in, as `<if LC>:then` or `<if LC>:else`; events in
    // the two branches of one if never both run
    let branches = [];
    const push = event => events.push({ ...event, branches });
    const exclusive = (a, b) => a.branches.some(x => b.branches.some(y => x !== y && x.split(':')[0] === y.split(':')[0]));
    const inBranch = (branch, fn) => {
      const outer = branches;
      branches = [...outer, branch];
      fn();
      branches = outer;
    };
    // A positioned const's name is written where it is declared and read where it is used
    const name = index => `lc${index}`;
    const evaluate = (lc, context = activatorChain(lc.activatorId, byIndex), at = lc.index) => {
      const { inlined, named } = inlinedLcs(lc, byIndex, context, isNamed);
      for (const x of inlined) for (const key of directReads(x)) push({ key, at: x.index, write: false });
      for (const x of named) if (positioned.has(x.index)) push({ key: name(x.index), named: x.index, at, write: false });
      for (const key of writesOf(lc)) push({ key, at, write: true });
    };
    // A const tests its activators itself
    const declare = (lc, at = lc.index) => {
      evaluate(lc, new Set(), at);
      push({ key: name(lc.index), named: lc.index, at, write: true });
    };
    // `if (name)` runs just after the firmware evaluates the LC
    const test = (lc) => push({ key: name(lc.index), named: lc.index, at: lc.index + 0.5, write: false });
    const isRendered = node => this.isActionOperation(node.lc.operation) || node.children.length > 0 ||
      this.isBooleanOperation(node.lc.operation);
    // As renderSiblings does, an else is rendered as one only after an if that is not an else
    const visit = (nodes) => {
      let previousIf = null;
      nodes.forEach((node, i) => {
        const isElse = !!previousIf && this.isElseOf(node.lc, previousIf.lc);
        const hasElse = !isElse && i + 1 < nodes.length && this.isElseOf(nodes[i + 1].lc, node.lc);
        if (!isElse && isRendered(node)) {
          if (positioned.has(node.lc.index)) test(node.lc);
          else if (!isNamed(node.lc.index)) evaluate(node.lc);
        }
        if (isElse) inBranch(`${previousIf.lc.index}:else`, () => visit(node.children));
        else if (hasElse) inBranch(`${node.lc.index}:then`, () => visit(node.children));
        else visit(node.children);
        previousIf = isElse ? null : node;
      });
    };
    let previousTree = null;
    items.forEach((item, i) => {
      if (item.positioned) {
        declare(item.lc, item.at);
        previousTree = null;
      } else if (item.tree) {
        const isElse = previousTree && this.isElseOf(item.lc, previousTree.lc);
        if (positioned.has(item.lc.index) && !isElse && !item.declared) declare(item.lc);
        visit(isElse ? item.tree.children : [item.tree]);
        previousTree = item;
      } else {
        previousTree = null;
      }
      for (const { path, nodes } of deferred.get(i) || []) {
        for (const lc of path) {
          if (positioned.has(lc.index)) test(lc);
          else if (!isNamed(lc.index)) evaluate(lc);
        }
        visit(nodes);
        previousTree = null;
      }
    });
    for (let a = 0; a < events.length; a++) {
      for (let b = a + 1; b < events.length; b++) {
        const [first, second] = [events[a], events[b]];
        if (!(first.write || second.write) || first.at <= second.at || exclusive(first, second)) continue;
        if (!overlaps(new Set([first.key]), new Set([second.key]))) continue;
        if (first.named !== undefined) {
          this.addWarning(`LC ${Math.floor(first.at)} reads LC ${first.named} before the decompiled code declares it`);
        } else {
          this.addWarning(`LC ${Math.floor(first.at)} runs after LC ${Math.floor(second.at)} in the firmware but before it in the decompiled code`);
        }
        return;
      }
    }
  }

  /** A deferred group: its nodes inside an if for each LC on the path to them */
  renderDeferred({ path, nodes }, conditions) {
    const pad = depth => '  '.repeat(depth);
    const open = path.map((lc, depth) => {
      const condition = this.hoistingManager.getHoistedVarName(lc.index) || (depth === 0
        ? this.decompileCondition(lc, conditions)
        : this.decompileConditionWithActivatorContext(lc, conditions, new Set(), lc.activatorId));
      return `${pad(depth)}if (${condition}) {`;
    });
    const close = path.map((lc, depth) => `${pad(path.length - 1 - depth)}}`);
    return [...open, ...this.renderSiblings(nodes, conditions, path.length), ...close].join('\n');
  }

  /**
   * A deferred group evaluates the conditions on its path, and of its nodes, at `at`. Each LC
   * inlined there that would read a value written since the firmware evaluated it becomes a const
   * declared before its own if.
   * @private
   */
  nameStaleInlined(lc, at, items, byIndex, positioned, newStatements) {
    const isNamed = index => positioned.has(index) || this.isReadByName(byIndex.get(index));
    const context = activatorChain(lc.activatorId, byIndex);
    for (;;) {
      const { inlined } = inlinedLcs(lc, byIndex, context, isNamed);
      const stale = inlined.find(x => isStaleAt([x], at, byIndex));
      if (!stale) return;
      if (this.isActionOperation(stale.operation) ||
          this.hoistingManager.findStickyInActivatorChain(stale.index, [...byIndex.values()]) !== -1) {
        this.addWarning(`LC ${stale.index} is read by LC ${at} after a gvar it reads is written; the decompiled code may read the new value`);
        return;
      }
      positioned.add(stale.index);
      this.nameLc(stale.index);
      if (!items.some(item => item.lc?.index === stale.index)) newStatements.add(stale.index);
      if (stale === lc) return;
    }
  }

  /**
   * Get direct children of a logic condition (not grandchildren)
   * @param {number} parentIndex - Index of parent LC
   * @param {Array} conditions - All conditions
   * @returns {Array} Direct child LCs
   */
  getDirectChildren(parentIndex, conditions) {
    return conditions.filter(lc => !lc._gap && lc.activatorId === parentIndex);
  }

  /**
   * Build a tree structure from logic conditions
   * @param {Object} rootLc - Root logic condition
   * @param {Array} allConditions - All conditions
   * @param {Set} processed - Set of processed indices
   * @returns {Object} Tree node with children
   */
  buildConditionTree(rootLc, allConditions, processed) {
    processed.add(rootLc.index);

    const node = {
      lc: rootLc,
      children: []
    };

    // Get direct children
    const directChildren = this.getDirectChildren(rootLc.index, allConditions);

    for (const childLc of directChildren) {
      if (processed.has(childLc.index)) continue;

      // Recursively build subtree
      const childNode = this.buildConditionTree(childLc, allConditions, processed);
      node.children.push(childNode);
    }

    return node;
  }

  /**
   * Decompile a condition tree to JavaScript with proper nesting
   * @param {Object} node - Tree node
   * @param {Array} allConditions - All conditions for resolution
   * @param {number} indent - Current indentation level
   * @returns {string} JavaScript code
   */
  decompileTree(node, allConditions, indent = 0) {
    // Defensive check: ensure node has required properties
    if (!node?.lc || !Array.isArray(node.children)) {
      return '';
    }

    const indentStr = '  '.repeat(indent);
    const lines = [];

    // Check for special patterns (edge, sticky, delay, timer)
    const pattern = this.detectSpecialPatternForNode(node, allConditions);

    if (pattern) {
      const childCodes = this.renderSiblings(node.children, allConditions, indent + 1);

      // Render pattern - stickys use variable + if style, others use callback style
      if (pattern.type === 'sticky') {
        const varName = this.stickyVarNames.get(node.lc.index);
        const isReferenced = this.referencedStickyLCs && this.referencedStickyLCs.has(node.lc.index);
        // Skip empty stickys unless they're referenced elsewhere
        if (childCodes.length === 0 && !isReferenced) {
          return '';
        }
        lines.push(...this.renderStickyWithLatch(pattern, childCodes, indent, varName, node.lc.index, allConditions));
      } else {
        // For edge/delay with no children, still output for external reference
        // (e.g., Global Functions may read these values for OSD display)
        if (childCodes.length === 0) {
          lines.push(indentStr + `/* LC ${node.lc.index}: ${pattern.type}(${pattern.condition || pattern.value}, ${pattern.duration || pattern.onMs}) for external reference */`);
        } else {
          lines.push(...this.renderSpecialPatternWithCode(pattern, childCodes, indent));
        }
      }
    } else if (this.isActionOperation(node.lc.operation)) {
      // This is an action - render it
      const action = this.decompileAction(node.lc, allConditions);
      // Handle multi-line actions (e.g., hoisted variables) - indent each line
      const actionLines = action.split('\n');
      for (const line of actionLines) {
        lines.push(indentStr + line);
        // Track inline let declarations structurally (for deduplication in generateBoilerplate)
        const letMatch = line.match(/^let\s+(\w+)\s*=/);
        if (letMatch) {
          this.inlineDeclaredVars.add(letMatch[1]);
        }
      }

      // Actions can still have children (dependent actions)
      for (const child of node.children) {
        lines.push(this.decompileTree(child, allConditions, indent));
      }
    } else if (this.isBooleanOperation(node.lc.operation) || node.children.length > 0) {
      // A boolean condition, or a value that gates its children (the firmware runs an LC when
      // its activator's value is nonzero, which is the value's JS truthiness)
      // Check if this LC was hoisted to a variable - if so, use the variable name
      const hoistedVarName = this.hoistingManager?.getHoistedVarName(node.lc.index);
      const condition = hoistedVarName || this.decompileConditionWithActivatorContext(node.lc, allConditions, new Set(), node.lc.activatorId);

      if (node.children.length === 0) {
        // Only skip if this is a helper condition that can't be externally referenced
        // Conditions that could be externally referenced (e.g., via Global Functions, OSD)
        // should still be rendered even if they have no children
        if (!this.couldBeExternallyReferenced(node.lc.operation)) {
          return '';
        }
        // Render empty if block with comment for external reference
        lines.push(indentStr + `if (${condition}) {`);
        lines.push(indentStr + `  /* LC ${node.lc.index}: for external reference */`);
        lines.push(indentStr + '}');
      } else {
        // Find LC indices consumed by STICKY/EDGE/DELAY siblings (their operands)
        const consumedBySpecial = new Set();
        for (const child of node.children) {
          const op = child.lc.operation;
          if (op === OPERATION.STICKY || op === OPERATION.EDGE || op === OPERATION.DELAY) {
            if (child.lc.operandAType === OPERAND_TYPE.LC) {
              consumedBySpecial.add(child.lc.operandAValue);
            }
            if (child.lc.operandBType === OPERAND_TYPE.LC) {
              consumedBySpecial.add(child.lc.operandBValue);
            }
          }
        }

        // Skip conditions that are consumed as operands by STICKY/EDGE/DELAY siblings
        const bodyNodes = node.children.filter(child => !consumedBySpecial.has(child.lc.index));

        // Build if statement
        const ifLine = indentStr + `if (${condition}) {`;
        lines.push(ifLine);

        // Track this LC for line mapping (we'll calculate actual line numbers after boilerplate is added)
        this._tempLcLines.push({ lcIndex: node.lc.index, lineContent: ifLine });

        // In LC order, the order the firmware runs them
        lines.push(...this.renderSiblings(bodyNodes, allConditions, indent + 1));

        // If body is empty, add comment with LC number for external reference
        if (bodyNodes.length === 0) {
          lines.push(indentStr + `  /* LC ${node.lc.index}: for external reference */`);
        }

        lines.push(indentStr + '}');
      }
    } else {
      // Value computation - skip rendering but process children
      // (the value will be inlined when referenced)
      for (const child of node.children) {
        lines.push(this.decompileTree(child, allConditions, indent));
      }
    }

    return lines.filter(l => l).join('\n');
  }

  /**
   * Render sibling nodes (same activator) in LC order. A sibling that is the else branch of
   * the if rendered just before it becomes that if's `else`, so recompiling reads the if's
   * own LC rather than evaluating the condition after the then-branch ran.
   * @returns {string[]} code of each rendered statement
   */
  renderSiblings(nodes, allConditions, indent) {
    const codes = [];
    let previousIf = null; // { node, at } of the if rendered last at this level
    for (const node of nodes) {
      if (previousIf && this.isElseOf(node.lc, previousIf.node.lc)) {
        const elseBody = this.renderSiblings(node.children, allConditions, indent + 1);
        const indentStr = '  '.repeat(indent);
        codes[previousIf.at] = codes[previousIf.at].replace(/\}$/, '} else {') +
          elseBody.map(code => '\n' + code).join('') + '\n' + indentStr + '}';
        previousIf = null;
        continue;
      }
      const code = this.decompileTree(node, allConditions, indent);
      if (!code || !code.trim()) continue;
      codes.push(code);
      const isPlainIf = this.isBooleanOperation(node.lc.operation) &&
        !this.detectSpecialPatternForNode(node, allConditions) && /\}$/.test(code);
      previousIf = isPlainIf ? { node, at: codes.length - 1 } : null;
    }
    return codes;
  }

  /** An else of ifLc with no sibling between them, so it is rendered as the if's `else` */
  isAdjacentElse(lc, ifLc, conditions) {
    return this.isElseOf(lc, ifLc) && !conditions.some(c => !c._gap && c.activatorId === lc.activatorId &&
      c.index > ifLc.index && c.index < lc.index);
  }

  /**
   * The compiler emits else as NOT(LC of the if's condition) under the same activator
   * @param {Object} lc - candidate else LC
   * @param {Object} ifLc - condition LC of the preceding if
   */
  isElseOf(lc, ifLc) {
    return lc.operation === OPERATION.NOT &&
      lc.operandAType === OPERAND_TYPE.LC && lc.operandAValue === ifLc.index &&
      lc.activatorId === ifLc.activatorId && lc.index > ifLc.index;
  }

  /**
   * Detect special pattern for a tree node
   * @param {Object} node - Tree node
   * @param {Array} allConditions - All conditions
   * @returns {Object|null} Pattern info or null
   */
  detectSpecialPatternForNode(node, allConditions) {
    const lc = node.lc;

    if (lc.operation === OPERATION.EDGE) {
      const conditionId = lc.operandAValue;
      const duration = lc.operandBValue;
      // Use decompileOperand to handle action LCs properly
      return {
        type: 'edge',
        condition: this.decompileOperand(OPERAND_TYPE.LC, conditionId, allConditions),
        duration: duration
      };
    }

    if (lc.operation === OPERATION.STICKY) {
      const onConditionId = lc.operandAValue;
      const offConditionId = lc.operandBValue;
      // Set activator context to the sticky LC itself when decompiling callbacks
      // This prevents redundant wrapping when on/off conditions have activator = this sticky
      const previousContext = this._currentActivatorContext;
      this._currentActivatorContext = lc.index;
      const onCondition = this.decompileOperand(OPERAND_TYPE.LC, onConditionId, allConditions);
      const offCondition = this.decompileOperand(OPERAND_TYPE.LC, offConditionId, allConditions);
      this._currentActivatorContext = previousContext;

      return {
        type: 'sticky',
        onCondition: onCondition,
        offCondition: offCondition
      };
    }

    if (lc.operation === OPERATION.DELAY) {
      const conditionId = lc.operandAValue;
      const duration = lc.operandBValue;
      // Use decompileOperand to handle action LCs properly
      return {
        type: 'delay',
        condition: this.decompileOperand(OPERAND_TYPE.LC, conditionId, allConditions),
        duration: duration
      };
    }

    if (lc.operation === OPERATION.TIMER) {
      return {
        type: 'timer',
        onMs: lc.operandAValue,
        offMs: lc.operandBValue
      };
    }

    if (lc.operation === OPERATION.DELTA) {
      const valueOperand = this.decompileOperand(lc.operandAType, lc.operandAValue, allConditions);
      return {
        type: 'whenChanged',
        value: valueOperand,
        threshold: lc.operandBValue
      };
    }

    return null;
  }

  /**
   * Render a sticky that is referenced elsewhere as a latch variable
   * Shows assignment to the variable so readers understand what sets it
   * @param {Object} pattern - Pattern info (type: 'sticky')
   * @param {Array} childCodes - Pre-computed child code strings
   * @param {number} indent - Indentation level
   * @param {string} varName - The latch variable name
   * @param {number} lcIndex - The LC index (for checking pre-declaration)
   * @returns {Array} Lines of code
   */
  renderStickyWithLatch(pattern, childCodes, indent, varName, lcIndex, conditions) {
    const indentStr = '  '.repeat(indent);
    const lines = [];

    // Check if this sticky was pre-declared (has activator, defined inside if-block)
    // If pre-declared, use assignment only; otherwise use var declaration
    const isPredeclared = this.predeclaredStickyVars.has(lcIndex);
    const declaration = isPredeclared ? `${varName}` : `var ${varName}`;

    // Show the sticky with var declaration or assignment
    lines.push(indentStr + `${declaration} = sticky({`);
    lines.push(indentStr + `  on: () => ${pattern.onCondition},`);
    lines.push(indentStr + `  off: () => ${pattern.offCondition}`);
    lines.push(indentStr + `});`);

    // If there are children, render them in an if block
    if (childCodes.length > 0) {
      lines.push(indentStr + `if (${varName}) {`);

      // Emit scoped hoisted variables that belong to this sticky's scope
      const scopedHoisted = this.hoistingManager.getHoistedVarsInScope(lcIndex);
      if (scopedHoisted.length > 0) {
        const childIndentStr = '  '.repeat(indent + 1);
        for (const {lcIndex: hoistedLcIndex, varName: hoistedVarName} of scopedHoisted) {
          const lc = conditions.find(c => c.index === hoistedLcIndex);
          if (!lc) continue;

          // Decompile the hoisted variable within this activator context
          const innerExpr = this.decompileConditionInActivatorContext(lc, conditions, lcIndex);
          lines.push(childIndentStr + `const ${hoistedVarName} = ${innerExpr};`);

          // Mark this LC as processed so it doesn't get rendered elsewhere
          // Note: We need to store processed set in the decompiler instance
          if (this._currentlyProcessedLCs) {
            this._currentlyProcessedLCs.add(hoistedLcIndex);
          }
        }

        // Add blank line after hoisted vars for readability
        if (childCodes.length > 0) {
          lines.push('');
        }
      }

      for (const code of childCodes) {
        lines.push(code);
      }
      lines.push(indentStr + `}`);
    }

    return lines;
  }

  /**
   * Render a special pattern (edge, sticky, etc.) with its children
   * @param {Object} pattern - Pattern info
   * @param {Object} node - Tree node
   * @param {Array} allConditions - All conditions
   * @param {number} indent - Indentation level
   * @returns {Array} Lines of code
   */
  renderSpecialPattern(pattern, node, allConditions, indent) {
    // Collect children code
    const childLines = [];
    for (const child of node.children) {
      const childCode = this.decompileTree(child, allConditions, indent + 1);
      if (childCode) childLines.push(childCode);
    }

    return this.renderSpecialPatternWithCode(pattern, childLines, indent);
  }

  /**
   * Render a special pattern with pre-computed child code
   * Uses dispatch table for pattern type rendering
   * @param {Object} pattern - Pattern info
   * @param {Array} childCodes - Pre-computed child code strings
   * @param {number} indent - Indentation level
   * @returns {Array} Lines of code
   */
  renderSpecialPatternWithCode(pattern, childCodes, indent) {
    const indentStr = '  '.repeat(indent);
    const lines = [];
    const body = childCodes.join('\n');

    // Dispatch table for pattern renderers
    const patternRenderers = {
      'edge': () => {
        lines.push(indentStr + `edge(() => ${pattern.condition}, ${pattern.duration}, () => {`);
        if (body) lines.push(body);
        lines.push(indentStr + '});');
      },
      'delay': () => {
        lines.push(indentStr + `delay(() => ${pattern.condition}, ${pattern.duration}, () => {`);
        if (body) lines.push(body);
        lines.push(indentStr + '});');
      },
      'timer': () => {
        lines.push(indentStr + `timer(${pattern.onMs}, ${pattern.offMs}, () => {`);
        if (body) lines.push(body);
        lines.push(indentStr + '});');
      },
      'whenChanged': () => {
        lines.push(indentStr + `whenChanged(${pattern.value}, ${pattern.threshold}, () => {`);
        if (body) lines.push(body);
        lines.push(indentStr + '});');
      }
    };

    // Lookup and execute pattern renderer
    const renderer = patternRenderers[pattern.type];
    if (renderer) {
      renderer();
    }

    return lines;
  }

  /**
   * Decompile a condition to JavaScript expression
   * @param {Object} lc - Logic condition
   * @param {Array} allConditions - All conditions for recursive resolution
   * @param {Set} visited - Set of visited LC indices to prevent infinite recursion
   * @returns {string} JavaScript expression
   */
  decompileCondition(lc, allConditions = null, visited = new Set()) {
    return this.conditionDecompiler.decompile(lc, allConditions, visited);
  }

  /**
   * Decompile a condition within an activator context
   * When inside an activator, operands that reference LCs with the same activator
   * should not be re-wrapped with the activator check
   */
  decompileConditionInActivatorContext(lc, allConditions, activatorId) {
    const visited = new Set();
    // Decompile with activator context tracking
    return this.decompileConditionWithActivatorContext(lc, allConditions, visited, activatorId);
  }

  /**
   * Decompile condition with activator context to avoid redundant wrapping
   */
  decompileConditionWithActivatorContext(lc, allConditions, visited, currentActivator) {
    // Use condition decompiler but track current activator for operand resolution
    const previousContext = this._currentActivatorContext;
    this._currentActivatorContext = currentActivator;
    const result = this.conditionDecompiler.decompile(lc, allConditions, visited);
    this._currentActivatorContext = previousContext;
    return result;
  }

  /**
   * Whether the code being rendered only runs when lc's activator is true, so lc's value needs
   * no `activator ? value : 0` around it. Re-testing the activator there would also read its
   * operands after the writes in between, where the firmware tested it once at its own index.
   * @private
   */
  isActivatorInContext(lc, allConditions) {
    if (lc.activatorId === -1 || lc.activatorId >= lc.index || this._currentActivatorContext === null) return false;
    return activatorChain(this._currentActivatorContext, indexLcs(allConditions)).has(lc.activatorId);
  }

  /**
   * Decompile an action to JavaScript statement
   * @param {Object} lc - Logic condition
   * @param {Array} allConditions - All conditions for recursive resolution
   * @returns {string} JavaScript statement
   */
  decompileAction(lc, allConditions = null) {
    const previousContext = this._currentActivatorContext;
    if (lc.activatorId !== -1) this._currentActivatorContext = lc.activatorId;
    const action = this.actionDecompiler.decompile(lc, allConditions);
    this._currentActivatorContext = previousContext;
    return action;
  }

  /**
   * Decompile an operand to JavaScript expression
   * Uses centralized API definitions for property names
   * @param {number} type - Operand type
   * @param {number} value - Operand value
   * @param {Array} allConditions - All conditions for recursive resolution
   * @param {Set} visited - Set of visited LC indices to prevent infinite recursion
   * @returns {string} JavaScript expression
   */
  decompileOperand(type, value, allConditions = null, visited = new Set()) {
    switch (type) {
      case OPERAND_TYPE.VALUE:
        return value.toString();

      case OPERAND_TYPE.GVAR: {
        // Check if we have a variable name for this gvar index
        const varName = this.getVarNameForGvar(value);
        return varName || `inav.gvar[${value}]`;
      }

      case OPERAND_TYPE.RC_CHANNEL:
        return `inav.rc[${value}]`;

      case OPERAND_TYPE.FLIGHT:
      case OPERAND_TYPE.WAYPOINTS: {
        // Try to get property name from API definitions
        const prop = this.getPropertyFromOperand(type, value);
        if (prop) {
          return prop;
        }

        // Fallback to flight param name
        const name = getFlightParamName(value);
        const objName = type === OPERAND_TYPE.FLIGHT ? 'flight' : 'waypoint';
        return `inav.${objName}.${name}`;
      }

      case OPERAND_TYPE.FLIGHT_MODE: {
        // Flight modes are boolean flags accessed as flight.mode.name
        const modeName = this.flightModeNames[value];
        if (modeName) {
          return `inav.flight.mode.${modeName}`;
        }

        this.addWarning(`Unknown flight mode value ${value}`);
        return `inav.flight.mode[${value}] /* unknown mode */`;
      }

      case OPERAND_TYPE.LC:
        // Reference to another logic condition result
        // If we have access to all conditions, try to resolve
        if (allConditions) {
          // Detect cyclic references to prevent infinite recursion
          if (visited.has(value)) {
            this.addWarning(`Cyclic LC reference detected at logicCondition[${value}]`);
            return `logicCondition[${value}]`;
          }

          const referencedLC = allConditions.find(lc => lc.index === value);
          if (referencedLC) {
            // Check if this LC was hoisted to a variable (has activator, referenced as operand)
            const hoistedVarName = this.hoistingManager?.getHoistedVarName(value);
            if (hoistedVarName) {
              // If we're inside the same activator context, inline the expression
              // to avoid redundant wrapping (e.g., latch3 ? (latch3 ? ... : 0) : 0)
              // A positioned const holds the value from before later writes, so it is never inlined
              if (this._currentActivatorContext !== null &&
                  referencedLC.activatorId === this._currentActivatorContext &&
                  this.hoistingManager.hoistedActivatorVars.get(value)?.scopeLcIndex !== 'positioned') {
                // Inline the expression while preserving activator context
                // Use conditionDecompiler directly to stay within current context
                return this.conditionDecompiler.decompile(referencedLC, allConditions, visited);
              }
              // Use the hoisted var name - the variable already includes the activator check
              return hoistedVarName;
            }

            // An action whose result is read by other LCs has a name (const x = [cond &&] action)
            const resultName = this.actionResultNames.get(value);
            if (resultName) {
              return resultName;
            }
            // Constant-true actions (invert, overrides...) evaluate to 1 while they run
            if (getResultKind(referencedLC.operation) === RESULT_KIND.CONSTANT_TRUE) {
              return this.constantTrueResult(referencedLC, allConditions);
            }

            // Don't inline action operations (they produce side effects, not boolean values)
            // Instead, describe what the action does for clarity
            if (this.isActionOperation(referencedLC.operation)) {
              const actionDesc = this.describeActionForCondition(referencedLC, allConditions);
              if (actionDesc) {
                return actionDesc;
              }
              return this.unresolvedLcReference(value);
            }
            // Don't inline STICKY - its state is maintained internally
            // Use generated variable name if available
            if (referencedLC.operation === OPERATION.STICKY) {
              const varName = this.stickyVarNames.get(value);
              return varName || this.unresolvedLcReference(value);
            }
            // Don't inline TIMER - it has no underlying condition to show
            // Use generated variable name if available
            if (referencedLC.operation === OPERATION.TIMER) {
              const varName = this.stickyVarNames.get(value);
              return varName || this.unresolvedLcReference(value);
            }
            // EDGE: returns true on rising edge of condition for duration ms
            if (referencedLC.operation === OPERATION.EDGE) {
              const underlyingCond = this.decompileOperand(OPERAND_TYPE.LC, referencedLC.operandAValue, allConditions, visited);
              const edgeExpr = `edge(${underlyingCond}, ${referencedLC.operandBValue})`;
              // Wrap with activator check if LC has one
              // UNLESS we're already inside the same activator context
              if (referencedLC.activatorId !== -1 && referencedLC.activatorId !== this._currentActivatorContext &&
                  !this.isActivatorInContext(referencedLC, allConditions)) {
                const activatorExpr = this.decompileOperand(OPERAND_TYPE.LC, referencedLC.activatorId, allConditions, new Set(visited));
                return `(${activatorExpr} ? ${edgeExpr} : 0)`;
              }
              return edgeExpr;
            }
            // DELAY: returns true after condition held for duration ms
            if (referencedLC.operation === OPERATION.DELAY) {
              const underlyingCond = this.decompileOperand(OPERAND_TYPE.LC, referencedLC.operandAValue, allConditions, visited);
              const delayExpr = `delay(${underlyingCond}, ${referencedLC.operandBValue})`;
              // Wrap with activator check if LC has one
              // UNLESS we're already inside the same activator context
              if (referencedLC.activatorId !== -1 && referencedLC.activatorId !== this._currentActivatorContext &&
                  !this.isActivatorInContext(referencedLC, allConditions)) {
                const activatorExpr = this.decompileOperand(OPERAND_TYPE.LC, referencedLC.activatorId, allConditions, new Set(visited));
                return `(${activatorExpr} ? ${delayExpr} : 0)`;
              }
              return delayExpr;
            }
            // In INAV, when activator is false, the LC outputs 0
            // UNLESS we're already inside the same activator context (avoid redundant wrapping)
            const wrap = referencedLC.activatorId !== -1 && referencedLC.activatorId !== this._currentActivatorContext &&
              !this.isActivatorInContext(referencedLC, allConditions);
            visited.add(value);
            // Inside `activator ? (...) : 0` the activator is known true; without that context
            // each LC it gates would test it again, repeating the chain at every level
            const result = wrap
              ? this.decompileConditionWithActivatorContext(referencedLC, allConditions, visited, referencedLC.activatorId)
              : this.decompileCondition(referencedLC, allConditions, visited);
            visited.delete(value);
            if (wrap) {
              const activatorExpr = this.decompileOperand(OPERAND_TYPE.LC, referencedLC.activatorId, allConditions, new Set(visited));
              return `(${activatorExpr} ? (${result}) : 0)`;
            }
            return result;
          }
        }
        // Fallback to reference notation if we can't resolve
        return this.unresolvedLcReference(value);

      case OPERAND_TYPE.PID:
        // PID operands 0-3 map to pid[0].output through pid[3].output
        if (value >= 0 && value < 4) {
          return `inav.pid[${value}].output`;
        }
        this.addWarning(`Invalid PID operand value ${value}. Valid range is 0-3.`);
        return `inav.pid[${value}].output /* invalid PID index */`;

      default:
        this.addWarning(`Unknown operand type ${type}`);
        return `/* unknown operand type ${type}, value ${value} */`;
    }
  }

  /**
   * Give a name to every action whose result is read by another LC. The action is then declared
   * as `const name = [conditions &&] action` instead of an if block (action_results.js).
   * Activator LCs that existed only to gate such actions are not emitted separately.
   */
  registerActionResults(conditions, referencedAsOperand, referencedBySpecialOps) {
    const vm = this.variableMap;
    const reserved = new Set(this.stickyVarNames.values());
    for (const group of [vm?.let_variables, vm?.var_variables, vm?.latch_variables]) {
      if (group) Object.keys(group).forEach(name => reserved.add(name));
    }
    // Names the user chose for a result in a previous compile are kept
    const customNames = new Map();
    for (const [name, info] of Object.entries(vm?.latch_variables || {})) {
      if (info && info.lcIndex !== null && info.lcIndex !== undefined) customNames.set(info.lcIndex, name);
    }

    const baseNames = {
      [OPERATION.SET_VTX_POWER_LEVEL]: 'vtxPowerResult',
      [OPERATION.SET_VTX_BAND]: 'vtxBandResult',
      [OPERATION.SET_VTX_CHANNEL]: 'vtxChannelResult',
      [OPERATION.SET_PROFILE]: 'profileResult',
      [OPERATION.OVERRIDE_THROTTLE]: 'throttleResult',
      [OPERATION.SET_OSD_LAYOUT]: 'osdLayoutResult'
    };

    for (const lc of conditions) {
      if (lc._gap || !referencedAsOperand.has(lc.index) || !hasNameableResult(lc.operation)) continue;
      // An action that other LCs use as their activator keeps its if block
      if (conditions.some(c => !c._gap && c.activatorId === lc.index)) continue;
      // The const is emitted at the top level, so it can only use things visible there
      if (!this.isSelfContainedAction(lc, conditions, referencedAsOperand, referencedBySpecialOps)) continue;

      let name = customNames.get(lc.index);
      if (!name) {
        const base = baseNames[lc.operation] || 'gvarResult';
        name = base;
        for (let n = 2; reserved.has(name); n++) name = `${base}${n}`;
      }
      reserved.add(name);
      this.actionResultNames.set(lc.index, name);
      this.hoistedAwayLCs.add(lc.index);
    }

    // Walk up each action's activator chain: an activator whose only job was gating hoisted
    // actions is part of the const expression now, so it is not emitted on its own.
    for (const lcIndex of Array.from(this.actionResultNames.keys())) {
      let current = conditions.find(c => c.index === lcIndex)?.activatorId;
      while (current !== undefined && current !== -1) {
        const node = conditions.find(c => c.index === current);
        if (!node || referencedAsOperand.has(current) || referencedBySpecialOps.has(current) ||
            this.stickyVarNames.has(current)) break;
        const remaining = conditions.filter(c => !c._gap && c.activatorId === current && !this.hoistedAwayLCs.has(c.index));
        if (remaining.length > 0) break;
        this.hoistedAwayLCs.add(current);
        current = node.activatorId;
      }
    }
  }

  /**
   * True when `const x = chain && action` can be emitted at the top level: the action and every
   * activator above it read only plain operands (no other LC, so no block-scoped consts, latches
   * or hoisted variables) and no activator is something else needs by name.
   */
  isSelfContainedAction(lc, conditions, referencedAsOperand, referencedBySpecialOps) {
    const plain = (node) => node.operandAType !== OPERAND_TYPE.LC && node.operandBType !== OPERAND_TYPE.LC;
    if (!plain(lc)) return false;

    // The const is emitted before all other statements, so it must not change evaluation order.
    // A reader with a lower index sees last cycle's result in firmware, not the fresh one.
    const isRead = (c) => !c._gap && ((c.operandAType === OPERAND_TYPE.LC && c.operandAValue === lc.index) ||
                                      (c.operandBType === OPERAND_TYPE.LC && c.operandBValue === lc.index));
    if (conditions.some(c => isRead(c) && c.index < lc.index)) return false;

    // The action plus its activator chain all move to the top
    const hoisted = [lc];
    const seen = new Set();
    let current = lc.activatorId;
    while (current !== -1 && current !== undefined) {
      if (seen.has(current)) return false;
      seen.add(current);
      const node = conditions.find(c => c.index === current);
      if (!node || !plain(node) || node.operation === OPERATION.STICKY ||
          referencedAsOperand.has(current) || referencedBySpecialOps.has(current) ||
          this.stickyVarNames.has(current)) return false;
      hoisted.push(node);
      current = node.activatorId;
    }

    // Moving a hoisted LC ahead of an earlier LC flips their order. That is only safe when
    // neither writes state the other reads or writes.
    const effects = (c) => this.stateEffects(c);
    // `gvar:*` (a dynamic slot) overlaps every gvar key
    const same = (x, y) => x === y || (x.startsWith('gvar:') && y.startsWith('gvar:') && (x === 'gvar:*' || y === 'gvar:*'));
    const hits = (keys, others) => keys.some(k => others.some(o => same(k, o)));
    const conflict = (a, b) => hits(a.writes, b.reads) || hits(a.writes, b.writes) || hits(b.writes, a.reads);
    const hoistedSet = new Set(hoisted);
    for (const node of hoisted) {
      const mine = effects(node);
      if (conditions.some(c => !c._gap && !hoistedSet.has(c) && c.index < node.index &&
                               conflict(mine, effects(c)))) return false;
    }
    return true;
  }

  /**
   * State an LC reads and writes within one cycle, as keys compared in isSelfContainedAction.
   * Gvar slots are `gvar:N` (`gvar:*` for a dynamic slot). Other actions write a key for their
   * operation. RC overrides write `rc` and RC operands read it.
   */
  stateEffects(c) {
    const reads = [];
    const writes = [];
    const gvarOps = [OPERATION.GVAR_SET, OPERATION.GVAR_INC, OPERATION.GVAR_DEC];
    const operands = [[c.operandAType, c.operandAValue], [c.operandBType, c.operandBValue]];
    const writesGvar = gvarOps.includes(c.operation);
    operands.forEach(([type, value], i) => {
      if (writesGvar && i === 0) return; // operand A of a gvar write is its slot, not a read
      if (type === OPERAND_TYPE.GVAR) reads.push(`gvar:${value}`);
      if (type === OPERAND_TYPE.RC) reads.push('rc');
    });
    if (writesGvar) {
      const slotType = c.operandAType;
      writes.push(slotType === OPERAND_TYPE.VALUE ? `gvar:${c.operandAValue}` : 'gvar:*');
      if (slotType === OPERAND_TYPE.GVAR) reads.push(`gvar:${c.operandAValue}`);
      if (c.operation !== OPERATION.GVAR_SET) reads.push(writes[0]); // INC/DEC read the slot too
    } else if (c.operation === OPERATION.RC_CHANNEL_OVERRIDE) {
      writes.push('rc');
    } else if (this.isActionOperation(c.operation)) {
      writes.push(`op:${c.operation}`);
    }
    return { reads, writes };
  }

  /**
   * The activator chain of an LC as one expression: a && b && c. Each activator is rendered
   * without re-wrapping its own activator, which the chain already contains.
   * @returns {string} empty when the LC has no activator
   */
  activatorChainExpression(lc, conditions) {
    const parts = [];
    const seen = new Set();
    let current = lc.activatorId;
    while (current !== -1 && !seen.has(current)) {
      seen.add(current);
      const node = conditions.find(c => c.index === current);
      if (!node) break;
      const previous = this._currentActivatorContext;
      this._currentActivatorContext = node.activatorId;
      let text;
      try {
        text = this.decompileOperand(OPERAND_TYPE.LC, current, conditions, new Set());
      } finally {
        this._currentActivatorContext = previous;
      }
      parts.unshift(/ \|\| | \? /.test(text) ? `(${text})` : text);
      current = node.activatorId;
    }
    return parts.join(' && ');
  }

  /**
   * Result of a constant-true action when another LC reads it: 1 while it runs, 0 otherwise.
   */
  constantTrueResult(lc, conditions) {
    const chain = this.activatorChainExpression(lc, conditions);
    return chain ? `(${chain} ? 1 : 0)` : '1';
  }

  /**
   * const name = [conditions &&] action
   * Assignment-form results are wrapped in parentheses (an assignment expression evaluates to the
   * assigned value); actions whose firmware result differs are written as a method call.
   */
  renderActionResult(lc, name, conditions) {
    const lines = this.decompileAction(lc, conditions).split('\n');
    const statement = lines.pop().trim().replace(/;$/, '');
    const prefix = lines.length ? `${lines.join('\n')}\n` : '';

    let expression;
    const kind = getResultKind(lc.operation);
    const assignment = statement.match(/^(inav\.[\w.]+) = (.+)$/s);
    const method = kind === RESULT_KIND.METHOD && assignment ? methodForProperty(assignment[1]) : null;
    if (method) {
      expression = `${method}(${assignment[2]})`;
    } else {
      // inav.gvar[1] = inav.gvar[1] + 2 is the increment form: write it as +=
      const compound = statement.match(/^(.+?) = \1 ([+-]) (.+)$/s);
      expression = compound ? `(${compound[1]} ${compound[2]}= ${compound[3]})` : `(${statement})`;
    }

    const chain = this.activatorChainExpression(lc, conditions);
    return `${prefix}const ${name} = ${chain ? `${chain} && ` : ''}${expression};`;
  }

  /**
   * Describe an action operation when used as a condition reference
   * In INAV, action LCs can be referenced as conditions (truthy when successful/non-zero)
   * @param {Object} lc - Logic condition with action operation
   * @param {Array} allConditions - All conditions for resolution
   * @returns {string|null} Description or null to use default logicCondition[N]
   */
  describeActionForCondition(lc, allConditions) {
    switch (lc.operation) {
      case OPERATION.GVAR_SET:
      case OPERATION.GVAR_INC:
      case OPERATION.GVAR_DEC: {
        // GVAR operations return the resulting value
        // Return just the variable - JS truthiness handles non-zero check
        if (lc.operandAType !== OPERAND_TYPE.VALUE) {
          return `gvar[${this.decompileOperand(lc.operandAType, lc.operandAValue, allConditions)}]`;
        }
        const gvarIndex = lc.operandAValue;
        return this.getVarNameForGvar(gvarIndex) || `gvar[${gvarIndex}]`;
      }

      // Other action operations don't have meaningful boolean values
      // Return null to use default logicCondition[N] reference
      default:
        return null;
    }
  }

  /**
   * Placeholder for a reference to an LC result that has no JavaScript name.
   * The compiler has no logicCondition[N] syntax, so this text will not recompile.
   * @param {number} lcIndex
   * @returns {string}
   */
  unresolvedLcReference(lcIndex) {
    this.addWarning(`logicCondition[${lcIndex}] refers to a logic condition result that has no JavaScript name. This code will not compile back to logic conditions.`);
    return `logicCondition[${lcIndex}]`;
  }

  /**
   * Get variable name for a gvar index from the variable map
   * @param {number} gvarIndex - The gvar index to look up
   * @returns {string|null} Variable name or null if not found
   */
  getVarNameForGvar(gvarIndex) {
    if (!this.variableMap || !this.variableMap.var_variables) {
      return null;
    }

    for (const [name, info] of Object.entries(this.variableMap.var_variables)) {
      if (info.gvar === gvarIndex) {
        return name;
      }
    }

    return null;
  }

  /**
   * Reconstruct let variable declarations from variable map
   * NOTE: The variable map is only used for NAMING variables, not CREATING them.
   * All variable declarations should come from the actual LCs being decompiled.
   * This method is kept for backwards compatibility but should return empty.
   * @returns {string[]} Array of let variable declaration strings (always empty)
   */
  reconstructLetVariables() {
    // Variable map is used only for naming hoisted variables.
    // We don't emit declarations from the variable map because they might be stale
    // (from old code that no longer exists in the current LCs).
    // All declarations come from the LCs we're actually decompiling.
    return [];
  }

  /**
   * Reconstruct var variable declarations from variable map
   * @returns {string[]} Array of var variable declaration strings
   */
  reconstructVarVariables() {
    const declarations = [];

    if (!this.variableMap || !this.variableMap.var_variables) {
      return declarations;
    }

    // Get latch variable names to skip (they're declared inline with sticky())
    // This includes both:
    // 1. Names generated by this decompilation (from stickyVarNames)
    // 2. Names from variableMap.latch_variables (structural tracking from previous compilation)
    const latchNames = new Set();
    if (this.stickyVarNames) {
      for (const varName of this.stickyVarNames.values()) {
        latchNames.add(varName);
      }
    }
    if (this.variableMap.latch_variables) {
      for (const name of Object.keys(this.variableMap.latch_variables)) {
        latchNames.add(name);
      }
    }

    for (const [name, info] of Object.entries(this.variableMap.var_variables)) {
      // Skip latch variables - they're handled by sticky declarations
      // Uses structural data (latch_variables) instead of regex pattern matching
      if (latchNames.has(name)) {
        continue;
      }
      // Legacy fallback: skip latch* names from old variableMap formats
      // that don't have latch_variables tracking. This regex check is only
      // needed for backward compatibility with saved configs from older versions.
      if (!this.variableMap.latch_variables && /^latch\d+$/.test(name)) {
        continue;
      }
      declarations.push(`var ${name} = ${info.expression};`);
    }

    return declarations;
  }

  /**
   * Build mapping from LC indices to line numbers in the generated code
   * This enables real-time highlighting of active logic conditions in JavaScript Programming tab
   *
   * For compound conditions like "if (a && b)", multiple LCs map to the same line:
   * - LC#0 (a) → line N
   * - LC#1 (b) → line N
   * - LC#2 (AND(0,1)) → line N
   * This is correct: when any of them is true, we highlight line N.
   *
   * @param {string} code - Final generated JavaScript code
   * @param {Array} conditions - Enabled logic conditions
   */
  /**
   * Finalize LC-to-line mapping after code generation
   * Converts tracked LC lines to actual line numbers in final code
   * @param {string} code - Final generated code with boilerplate
   * @param {Array} conditions - All logic conditions
   */
  finalizeLcLineMapping(code, conditions) {
    const lines = code.split('\n');

    console.log('[Decompiler] finalizeLcLineMapping - tracked lines:', this._tempLcLines);
    console.log('[Decompiler] finalizeLcLineMapping - total code lines:', lines.length);

    // First pass: Find tracked if-statements in the final code
    const usedLines = new Set();
    for (const tracked of this._tempLcLines) {
      const { lcIndex, lineContent } = tracked;

      console.log(`[Decompiler] Looking for LC${lcIndex}:`, lineContent.trim());

      // Find this line content in the final code, skipping lines already claimed by a previous LC
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        if (usedLines.has(lineIdx)) continue;
        if (lines[lineIdx].trim() === lineContent.trim()) {
          this.lcToLineMapping[lcIndex] = lineIdx + 1; // Monaco uses 1-based line numbers
          usedLines.add(lineIdx);
          console.log(`[Decompiler] Found LC${lcIndex} at line ${lineIdx + 1}`);
          break;
        }
      }

      if (!this.lcToLineMapping[lcIndex]) {
        console.warn(`[Decompiler] Could not find LC${lcIndex} in final code`);
      }
    }

    console.log('[Decompiler] Final mapping:', this.lcToLineMapping);

    // Second pass: Handle hoisted variables (const declarations)
    for (const lc of conditions) {
      if (lc._gap) continue;

      const hoistedVarName = this.hoistingManager?.getHoistedVarName(lc.index);
      if (hoistedVarName && !this.lcToLineMapping[lc.index]) {
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const line = lines[lineIdx];
          if (line.match(new RegExp(`const\\s+${hoistedVarName}\\s*=`))) {
            this.lcToLineMapping[lc.index] = lineIdx + 1;
            break;
          }
        }
      }
    }

    // Third pass: Handle sticky/timer variables
    for (const lc of conditions) {
      if (lc._gap) continue;

      if ((lc.operation === OPERATION.STICKY || lc.operation === OPERATION.TIMER) && !this.lcToLineMapping[lc.index]) {
        const varName = this.stickyVarNames.get(lc.index);
        if (varName) {
          for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
            const line = lines[lineIdx];
            if (line.match(new RegExp(`${varName}\\s*=\\s*(?:sticky|timer)`))) {
              this.lcToLineMapping[lc.index] = lineIdx + 1;
              break;
            }
          }
        }
      }
    }

    // Fourth pass: Map LCs based on activator relationships
    // For LCs with activators (child conditions/actions), inherit the activator's line
    for (const lc of conditions) {
      if (lc._gap) continue;

      if (lc.activatorId !== -1 && !this.lcToLineMapping[lc.index]) {
        const activatorLine = this.lcToLineMapping[lc.activatorId];
        if (activatorLine) {
          this.lcToLineMapping[lc.index] = activatorLine;
        }
      }
    }

    // Fifth pass: Handle LCs that are operands of other LCs (compound conditions)
    // For example, in "if (a && b)", LC#0 (a) and LC#1 (b) are operands of parent LC
    for (const lc of conditions) {
      if (lc._gap) continue;

      const operandLCs = [];
      if (lc.operandAType === OPERAND_TYPE.LC) {
        operandLCs.push(lc.operandAValue);
      }
      if (lc.operandBType === OPERAND_TYPE.LC) {
        operandLCs.push(lc.operandBValue);
      }

      if (this.lcToLineMapping[lc.index]) {
        for (const operandLcIndex of operandLCs) {
          if (!this.lcToLineMapping[operandLcIndex]) {
            this.lcToLineMapping[operandLcIndex] = this.lcToLineMapping[lc.index];
          }
        }
      }
    }
  }

  /**
   * Generate boilerplate code with proper formatting
   * @param {string} body - Main code body
   * @returns {string} Complete JavaScript code
   */
  generateBoilerplate(body) {
    let code = '';

    // Add header comment
    code += '// INAV JavaScript Programming\n';
    code += '// Decompiled from logic conditions\n\n';

    // No destructuring - prevents autocomplete pollution in Monaco editor
    // Users access INAV API via namespaced paths: inav.flight.altitude, inav.override.vtx.power, etc.
    code += `// INAV JavaScript Programming\n// Access API via: inav.flight.*, inav.override.*, inav.rc[n].*, inav.gvar[n], etc.\n\n`;

    // Add variable declarations from variable map
    // Note: sticky/latch variables are declared inline with var latch = sticky({...})
    // Note: Skip let variables that are already declared inline in the body (tracked in inlineDeclaredVars)
    const letDeclarations = this.reconstructLetVariables().filter(decl => {
      // Extract variable name from "let varName = ..."
      const match = decl.match(/^let\s+(\w+)\s*=/);
      if (match) {
        const varName = match[1];
        // Use structural tracking instead of regex scanning the body
        return !this.inlineDeclaredVars.has(varName);
      }
      return true;
    });
    const varDeclarations = this.reconstructVarVariables();

    if (letDeclarations.length > 0 || varDeclarations.length > 0) {
      code += '// Variable declarations\n';
      for (const decl of letDeclarations) {
        code += decl + '\n';
      }
      for (const decl of varDeclarations) {
        code += decl + '\n';
      }
      code += '\n';
    }

    // Add warnings if any
    if (this.warnings.length > 0) {
      code += '// Decompilation Warnings:\n';
      for (const warning of this.warnings) {
        code += `// - ${warning}\n`;
      }
      code += '\n';
    }

    // Add body
    code += body;

    return code;
  }
}

export { Decompiler };

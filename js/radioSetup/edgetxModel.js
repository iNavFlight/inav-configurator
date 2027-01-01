'use strict';

// Text of an EdgeTX model file (.yml) in the layout of EdgeTX's own writer (v2.12.5
// radio/src/storage/yaml/yaml_tree_walker.cpp generate()). Keys and name lengths come from the schema of each board,
// yaml_datastructs_<board>.cpp.
//
// Everything left out is zero in EdgeTX (readModelYaml() clears the model first, sdcard_yaml.cpp:343), which is the wanted
// default: limits 988..2012 us, no curves, no trims on switch channels. moduleData is left out as well, so the radio
// transmits nothing until the pilot sets up the RF module (finding MODULE_NOT_SET).
// models.yml is never written: EdgeTX keeps its model list itself (modelslist.cpp:1131-1193).

import { isSwitch, findElement } from './templates.js';
import { PROFILES } from './profiles.js';
import { channelMap, buildModeRanges, coreSwitches, ARM_CHANNEL_KEY } from './radioSetup.js';
import { basics, keyedBlock, flightModeLines } from './edgetxBasics.js';
import { NON_AUX_CHANNEL_COUNT } from './ranges.js';
import { TEMPLATE_RADIO_BOARDS } from './radioSd.js';
import { EOL, INDENT } from './edgetxRead.js';

// Black and white radio with the 128x64 schema and no function switches
const BW_128X64 = Object.freeze({
    modelNameMax: 10,
    channelNameMax: 4,
    ...basicsLimits(6, 3, 6),
    // without STORAGE_MODELSLIST: fixed slots MODELS/model00..59.yml (sdcard_yaml.cpp:396-406, dataconstants.h:76-77)
    storage: 'slots',
    slots: 60,
});

export const EDGETX_BOARDS = Object.freeze({
    x10: Object.freeze({
        modelNameMax: 15,
        channelNameMax: 6,
        ...basicsLimits(10, 8, 6),
        storage: 'list',       // colour radio, STORAGE_MODELSLIST: free file name
    }),
    gx12: Object.freeze({
        modelNameMax: 10,
        channelNameMax: 4,
        ...basicsLimits(6, 3, 6),
        storage: 'slots',
        slots: 60,
        // The defaults of a new model (EdgeTX initCustomSwitches(), model_init.cpp:105-131). Firmware that does not set
        // them before reading a model (before 2.12.5) would leave the six front buttons, SA and SD dead without this block.
        customSwitches: Object.freeze([
            ...['SW1', 'SW2', 'SW3', 'SW4', 'SW5', 'SW6'].map((sw) => Object.freeze({
                sw, type: '2POS', group: 1, start: sw === 'SW1' ? 'START_ON' : 'START_OFF', onColor: [255, 255, 255],
            })),
            Object.freeze({ sw: 'SD', type: 'GLOBAL', group: 0, start: 'START_PREVIOUS', onColor: [255, 255, 255] }),
            Object.freeze({ sw: 'SA', type: 'GLOBAL', group: 0, start: 'START_PREVIOUS', onColor: [255, 255, 255] }),
        ]),
        cfsGroupsAlwaysOn: Object.freeze([1]),
    }),
    pocket: BW_128X64,
    tx16smk3: functionSwitchBoard(true, 8),
    tx15: functionSwitchBoard(true, 8),
    t15: functionSwitchBoard(false, 6),        // its schema has no colour fields (yaml_datastructs_t15.cpp:896-903)
    t15pro: functionSwitchBoard(true, 8),
    t15h7: functionSwitchBoard(true, 8),
    boxer: BW_128X64,
});

function basicsLimits(flightModeNameMax, timerNameMax, trimsPerFlightMode) {
    return { flightModeNameMax, timerNameMax, trimsPerFlightMode };
}

function functionSwitchBoard(colours, trims) {
    return Object.freeze({
        modelNameMax: 15,
        channelNameMax: 6,
        ...basicsLimits(10, 8, trims),
        storage: 'list',
        customSwitches: Object.freeze(['SW1', 'SW2', 'SW3', 'SW4', 'SW5', 'SW6'].map((sw) => Object.freeze({
            sw, type: '2POS', group: 1, start: sw === 'SW1' ? 'START_ON' : 'START_OFF', ...(colours ? { onColor: [255, 255, 255] } : {}),
        }))),
        cfsGroupsAlwaysOn: Object.freeze([1]),
    });
}

// radioBoard: "board" of RADIO/radio.yml, null = the template's own. Boards without an entry of their own read the
// template's file (x10, x10express and tx16s all have the x10 schema). Throws for a board the template is not made for.
export function modelBoard(template, radioBoard = null) {
    if (radioBoard === null || radioBoard === undefined) return template.edgetxBoard;
    const board = String(radioBoard).trim().toLowerCase();
    if (!(TEMPLATE_RADIO_BOARDS[template.id] || []).includes(board)) {
        throw new Error(`Board "${radioBoard}" is no radio of the template ${template.id}`);
    }
    return EDGETX_BOARDS[board] ? board : template.edgetxBoard;
}

// The boards that read the same model file as board: a file made for one of them may go to each of them, to no other one
export function modelRadioBoards(template, board) {
    const file = (key) => JSON.stringify(EDGETX_BOARDS[key]);
    return (TEMPLATE_RADIO_BOARDS[template.id] || []).filter((b) => file(modelBoard(template, b)) === file(board));
}

// INAV rcmap letter -> EdgeTX stick source (canonical label, radio/util/hw_defs/generator.py)
export const EDGETX_STICK_SOURCES = Object.freeze({ A: 'Ail', E: 'Ele', T: 'Thr', R: 'Rud' });

export const DEFAULT_RCMAP = 'AETR';
export const DEFAULT_MODEL_NAME = 'INAV';
const MODELS_DIR = 'MODELS';

// storage/sdcard_common.h:27 MODEL_FILENAME_PREFIX, dataconstants.h:267 LEN_MODEL_FILENAME 16.
const MODEL_PREFIX = 'model';
const YAML_EXT = '.yml';
const LEN_MODEL_FILENAME = 16;
const MIX_WEIGHT = 100;
const DEST_CH_MAX = 31;              // destCh has 5 bits
export const MAX_LOGICAL_SWITCHES = 64;
export const MAX_MIXES = 64;
const NAME_CHARS = /[^A-Za-z0-9 _.+#-]/g;

function baseName(name) {
    const s = String(name);
    return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1).toLowerCase();
}

// existingFiles: the files already in MODELS/, compared case-insensitively (FAT). Free names count up from model1.yml as
// in EdgeTX (sdcard_common.cpp:154-170), slots from model00.yml.
export function nextModelPath(board, existingFiles = []) {
    const def = EDGETX_BOARDS[board];
    if (!def) {
        throw new Error(`Unknown EdgeTX board "${board}"`);
    }
    const taken = new Set(existingFiles.map(baseName));
    if (def.storage === 'slots') {
        for (let i = 0; i < def.slots; i++) {
            const file = `${MODEL_PREFIX}${String(i).padStart(2, '0')}${YAML_EXT}`;
            if (!taken.has(file)) return `${MODELS_DIR}/${file}`;
        }
        throw new Error(`All ${def.slots} model slots of ${board} are taken`);
    }
    for (let n = 1; ; n++) {
        const file = `${MODEL_PREFIX}${n}${YAML_EXT}`;
        if (file.length > LEN_MODEL_FILENAME) {
            throw new Error(`No free model file name on ${board}`);
        }
        if (!taken.has(file)) return `${MODELS_DIR}/${file}`;
    }
}

export function parseRcmap(rcmap) {
    const map = String(rcmap).toUpperCase();
    if (map.length !== 4 || [...'AETR'].some((c) => !map.includes(c))) {
        throw new Error(`rcmap "${rcmap}" must be a permutation of AETR`);
    }
    return [...map];
}

export function invalidNameChars(text) {
    return [...new Set(String(text).match(NAME_CHARS) || [])];
}

export function cleanName(raw, max, what, findings) {
    const text = String(raw);
    let name = text.replace(NAME_CHARS, '_');
    if (name.length > max) name = name.slice(0, max);
    if (name !== text) {
        findings.push({ level: 'warn', code: 'NAME_ADJUSTED', text: `${what} "${text}" stored as "${name}" (max ${max} characters, letters/digits/space/_.+#-)` });
    }
    return name;
}

// struct_customSwitch, enum_SwitchConfig and enum_fsStartPositionType in yaml_datastructs_gx12.cpp:824-836, 92-108
function customSwitchesLines(def) {
    if (!def.customSwitches) return [];
    const I2 = INDENT + INDENT;
    const lines = ['customSwitches:'];
    def.customSwitches.forEach((c) => {
        lines.push(`${INDENT}${c.sw}:`, `${I2}type: ${c.type}`, `${I2}group: ${c.group}`, `${I2}start: ${c.start}`);
        if (c.onColor) lines.push(`${I2}onColor:`, `${I2}${INDENT}r: ${c.onColor[0]}`, `${I2}${INDENT}g: ${c.onColor[1]}`, `${I2}${INDENT}b: ${c.onColor[2]}`);
    });
    lines.push('cfsGroupOn:');
    def.cfsGroupsAlwaysOn.forEach((g) => lines.push(`${INDENT}${g}:`, `${I2}v: 1`));
    return lines;
}

// Without weights the source itself (proportional). With them line k is on while source > thresholds[k - 1] and the last
// active line wins, so the radio sends one constant value per step.
export function knobMixes({ channel, source, weights = null, thresholds = [] }, addLogicalSwitch) {
    const destCh = ['destCh', channel - 1];
    if (!weights) return [[destCh, ['srcRaw', `"${source}"`], ['weight', MIX_WEIGHT]]];
    return weights.map((weight, k) => {
        if (k === 0) return [destCh, ['srcRaw', '"MAX"'], ['weight', weight]];
        const on = addLogicalSwitch([['func', 'FUNC_VPOS'], ['def', `"${source},${thresholds[k - 1]}"`]]);
        return [destCh, ['srcRaw', '"MAX"'], ['mltpx', 'REPL'], ['weight', weight], ['swtch', `"${on}"`]];
    });
}

// EdgeTX switch position name (yaml_datastructs_funcs.cpp:1300-1330, switches.cpp:686-713): 3-position "SA0/1/2",
// 2-position and push buttons 0 (up / released) and 2 (down / pressed), a button of a group "SW<n>2" = on
export function edgetxSwitchPosition(template, sw, pos) {
    const element = findElement(template, sw);
    if (!element || !Array.isArray(element.positions) || pos < 0 || pos >= element.positions.length) {
        throw new Error(`${sw} position ${pos} does not exist on ${template.id}`);
    }
    if (element.verified === false) {
        throw new Error(`${sw} on ${template.id} is not verified (${element.verifyNote || 'no note'})`);
    }
    if (element.type === '3pos') return `${sw}${pos}`;
    if (element.type === '2pos' || element.type === 'momentary') return `${sw}${pos === 0 ? 0 : 2}`;
    const group = /^GR(\d)$/.exec(sw);
    const board = EDGETX_BOARDS[template.edgetxBoard];
    if (group && board && board.customSwitches) {
        const members = board.customSwitches.filter((c) => c.group === Number(group[1])).map((c) => c.sw);
        if (members.length === element.positions.length) return `${members[pos]}2`;
    }
    throw new Error(`${sw} (${element.type}) on ${template.id} has no EdgeTX switch position`);
}

// ARM on an element with steps, for basics(): { on } = switch position of a button of a group; { source, lo, hi } = borders
// of the ARM step of an analog input in %, null = end of the travel
export function armStep(template, place) {
    if (!place || !place.stepped) return null;
    const element = findElement(template, place.sw);
    const source = place.source || element.edgetxSource;
    if (!source) return { on: edgetxSwitchPosition(template, place.sw, place.pos) };
    const borders = place.thresholds || element.edgetxValues.slice(1).map((value, k) => Math.round((element.edgetxValues[k] + value) / 20.48));
    return { source, lo: borders[place.pos - 1] ?? null, hi: borders[place.pos] ?? null };
}

function switchChannelNames(roles) {
    const names = {};
    [[roles.stepped ? null : roles.arm, 'ARM'], [roles.stab, 'STAB'], [roles.rth, 'RTH']].forEach(([sw, role]) => {
        if (sw && !names[sw]) names[sw] = role;
    });
    return names;
}

// extra: basics(); mixes, logical, functions: lists of [[key, value], ...]; limits, gvars: [[index, those]].
// The blocks stand in the order of the schema (struct_ModelData).
export function modelText({ name, board, extra, mixes, limits, logical, functions = [], gvars = [] }) {
    return [
        'header:', `${INDENT}name: "${name}"`,
        ...keyedBlock('timers', extra.timers.entries()),
        'mixData:', ...mixes.flatMap((mix) => [' -', ...mix.map(([k, v]) => `${INDENT}${k}: ${v}`)]),
        ...keyedBlock('limitData', limits),
        ...keyedBlock('logicalSw', logical.entries()),
        ...keyedBlock('customFn', functions.entries()),
        ...flightModeLines(extra.flightModes),
        ...keyedBlock('switchWarning', extra.switchWarning.map(([sw, pos]) => [sw, [['pos', pos]]])),
        ...keyedBlock('gvars', gvars),
        ...customSwitchesLines(board), '',
    ].join(EOL);
}

export function modelTarget(board, existingFiles, findings) {
    findings.push({ level: 'warn', code: 'MODULE_NOT_SET', text: 'No RF module settings in the file: the model transmits nothing until the module is set up (copy it from an existing model or set it on the radio)' });
    try {
        return nextModelPath(board, existingFiles);
    } catch (e) {
        findings.push({ level: 'error', code: 'NO_FREE_SLOT', text: e.message });
        return null;
    }
}

// The Custom model: one channel per switch. overrides, layout: channelMap(); knobs: planKnobs().mixes (knobs.js).
// Do not write the file while a finding has the level error.
export function generateEdgetxModel({
    template, profile, stage, overrides = {}, modelName = DEFAULT_MODEL_NAME, rcmap = DEFAULT_RCMAP, existingFiles = [],
    layout = null, knobs = [], board: radioBoard = null,
} = {}) {
    if (!template || !EDGETX_BOARDS[template.edgetxBoard]) {
        throw new Error(`Template without supported EdgeTX board: ${template && template.edgetxBoard}`);
    }
    const board = modelBoard(template, radioBoard);
    const def = EDGETX_BOARDS[board];
    const prof = profile || PROFILES[template.id];
    if (!prof) {
        throw new Error(`No profile for template "${template.id}"`);
    }
    const sticks = parseRcmap(rcmap);
    const findings = [];

    if (!prof.stages[stage]) {
        findings.push({ level: 'error', code: 'UNKNOWN_STAGE', text: `Stage "${stage}" does not exist` });
    }

    const channels = [];
    sticks.forEach((letter, k) => {
        const source = EDGETX_STICK_SOURCES[letter];
        channels.push({ channel: k + 1, source, name: source });
    });

    const map = channelMap(template, prof, overrides, layout);
    const built = buildModeRanges(template, prof, stage, overrides, layout);
    const knobArm = (layout && layout.knobArm) || [];
    const roles = coreSwitches(template, prof, built.assignment.cells, knobArm);
    const roleNames = switchChannelNames(roles);
    // With ARM on a button pair or an element with steps no switch feeds CH5: it is MAX at the disarm value and one line to
    // the ARM value while the arm lock says armed
    const pair = roles.pair;
    const step = armStep(template, roles.stepped);
    Object.keys(map).forEach((sw) => {
        const channel = map[sw];
        const element = findElement(template, sw);
        if (sw === ARM_CHANNEL_KEY || (pair && pair.includes(sw))) {
            if (!pair || sw === pair[0]) channels.push({ channel, name: 'ARM', armLock: true });
            return;
        }
        if (channel <= NON_AUX_CHANNEL_COUNT || channel - 1 > DEST_CH_MAX) {
            findings.push({ level: 'error', code: 'BAD_CHANNEL', text: `${sw} maps to CH${channel}, outside CH${NON_AUX_CHANNEL_COUNT + 1}..CH${DEST_CH_MAX + 1}` });
            return;
        }
        if (!isSwitch(element)) {
            findings.push({ level: 'error', code: 'UNKNOWN_SWITCH', text: `CH${channel}: ${sw} is no switch on ${template.id}; channel left empty` });
            return;
        }
        if (element.verified === false) {
            findings.push({ level: 'error', code: 'UNVERIFIED_SOURCE', text: `CH${channel}: ${sw} has no verified EdgeTX source (${element.verifyNote || 'not verified'}); channel left empty, it would sit at 1500 us` });
            return;
        }
        channels.push({ channel, source: element.edgetxSource || sw, name: roleNames[sw] || sw });
    });
    knobs.forEach((knob) => channels.push({ channel: knob.channel, name: knob.name, knob }));
    channels.sort((a, b) => a.channel - b.channel);

    const logical = [];
    const addLogicalSwitch = (entry) => `L${logical.push(entry)}`;
    const mixes = channels.flatMap((c) => (c.armLock
        ? [[['destCh', c.channel - 1], ['srcRaw', '"MAX"'], ['weight', -MIX_WEIGHT]]]
        : knobMixes(c.knob || c, addLogicalSwitch)));

    const position = (sw, pos) => edgetxSwitchPosition(template, sw, pos);
    const extra = basics({
        template, board: def, cells: built.assignment.cells, logical, throttle: EDGETX_STICK_SOURCES.T,
        ranges: built.ranges.concat(knobs.flatMap((k) => k.ranges || [])),
        position, pair: pair ? pair.map((sw) => position(sw, 1)) : null, step,
    });
    findings.push(...extra.findings);
    if (extra.arm) {
        const at = mixes.map((m) => m[0][1]).lastIndexOf(extra.arm.channel - 1);
        mixes.splice(at + 1, 0, ...(extra.arm.mix
            || [[['destCh', extra.arm.channel - 1], ['srcRaw', '"MAX"'], ['mltpx', 'REPL'], ['weight', MIX_WEIGHT], ['swtch', `"${extra.armed}"`]]]));
    }
    if (logical.length > MAX_LOGICAL_SWITCHES) findings.push({ level: 'error', code: 'TOO_MANY_LOGICAL_SWITCHES', text: `${logical.length} logical switches, EdgeTX holds ${MAX_LOGICAL_SWITCHES}` });

    const name = cleanName(modelName, def.modelNameMax, 'Model name', findings);
    const limits = channels.map((c) => [c.channel - 1, [['name', `"${cleanName(c.name, def.channelNameMax, `CH${c.channel} name`, findings)}"`]]]);
    const path = modelTarget(board, existingFiles, findings);
    return { path, yaml: modelText({ name, board: def, extra, mixes, limits, logical }), findings, name };
}

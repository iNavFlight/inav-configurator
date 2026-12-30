'use strict';

// What an EdgeTX model sends: switch positions and knob values -> channel output, exactly as the radio
// computes it. Pure: no DOM, no file system, no FC.
//
// Only what follows from the file and the positions alone is computed. Everything with a memory, a time or
// an unknown name throws Unevaluable with a reason: for the whole channel when it is built, or for single
// positions when they are computed (a value that keeps what an earlier position left there).
//
// EdgeTX v2.12.5, radio/src/...
//   - Inputs: the first line of an input whose switch is on wins; a line that does not take this sign of
//     the source gives 0 and the next one is tried (applyExpos, mixer.cpp:178-246). Without an active
//     line the input keeps its last value (anas[] is never cleared, evalInputs :573-660): not computed.
//     value = source (limited to +-1024) x weight / 1000 + offset.
//   - Mixes: lines of a channel in file order; an inactive line is skipped, the first LINE of the channel
//     ignores its multiplex setting, REPL replaces, MUL multiplies, ADD adds (mixer.cpp:864-1149).
//     Delay and slow make the value depend on time: not computed (:951-1047).
//   - A channel as source of a mix is chans >> 8, computed again in up to 5 passes (:918-940, 1135-1138);
//     as source of an input or logical switch it is ex_chans = chans / 256 of the last run (:494, 1264).
//   - Trims are added to sticks and to inputs with a trim (getSourceTrimValue :722-745, carryTrim :991-993;
//     logical switches always, getValueForLogicalSwitch switches.cpp:446-459): not computed.
//   - Limits: applyLimits :267-335. PPM_LIMITS_SYMETRICAL is set for the colour and the B&W radios
//     (targets/horus/CMakeLists.txt:21, targets/taranis/CMakeLists.txt:18). min/max/offset are stored
//     as an 11 bit number relative to -100 % / +100 % / 0, the outer 9 values mean a global variable
//     (myeeprom.h:120-137, gvars.h:56-62).
//   - Logical switches: getLogicalSwitch switches.cpp:502-662; compared with a number: calc100toRESX(x)
//     (:559). They see each other's last run, which is the same once nothing changes, unless they form
//     a loop. EDGE, STICKY, TIMER and the two differences have a memory.
//   - Switches: values mixer.cpp:335-345, 430-457; positions getSwitch switches.cpp:664-756.
//   - Names: r_mixSrcRaw, r_swtchSrc (storage/yaml/yaml_datastructs_funcs.cpp:159-303, 1300-1379), number or
//     source in weight/offset r_sourceNumVal (:470-489), logical switch definition r_logicSw (:2215-2280).
//   - Special functions: OVERRIDE_CHANNEL replaces the output before the limits (functions.cpp:202-206,
//     mixer.cpp:269-274), TRAINER "chans" all outputs (mixer.cpp:277-279), in the model and in radio.yml.
//   - Flight modes: the first of 1-8 whose switch is on, else 0 (getFlightMode edgetx.cpp:531-540). A fade
//     mixes two of them for a time (mixer.cpp:1170-1224, 1271-1294): not computed.
//   - Global variables: see gvar().

import { roundedQuotient, calc100toRESX } from './elrs.js';
import { edgetxFunctionGroupValues, edgetxMultiposValues, EDGETX_RESX as RESX } from './ranges.js';
import { isMap, text, int, indexed, listed } from './edgetxRead.js';
import { constrain } from '../helpers.js';
import { ARM_STEP_DELAY, REARM_WINDOW } from './edgetxBasics.js';

const MAX_INT32 = 2 ** 31 - 1;
const MAX_MIXES = 64;                // x10:918 (YAML_ARRAY mixData), as presets.js
const MAX_CHANNEL_CHAIN = 5;         // mixer passes, mixer.cpp:1141
const MAX_FUNCTIONS = 64;            // MAX_SPECIAL_FUNCTIONS, dataconstants.h:50, 69, 83
const FLIGHT_MODES = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8]);      // dataconstants.h:46, 65, 79
const GVAR_MAX = 1024;               // gvars.h:25
const MIX_NUMBER_MAX = 500;          // MIX_WEIGHT_MAX gvars.h:67, the radio's menu goes no further
const GV_FIRST = 1014;               // GV_RANGE_POS = 1024 - 1 - MAX_GVARS, gvars.h:56-60
const LIMIT_STD_MAX = 1000;          // myeeprom.h:118
const LIMIT_EXT_MAX = 1500;          // myeeprom.h:117
const ALMOST_EQUAL = 16;             // 1024 / STICK_TOLERANCE, edgetx.h:777, switches.cpp:573

export const KNOB_MIN = -RESX;
export const KNOB_MAX = RESX;
export const KNOB_STATES = KNOB_MAX - KNOB_MIN + 1;

// Boards looked up. knobs: the knobs, sliders and inputs the board has (x10 family targets/horus/hal.h:433-441,
// 492-503, EXT3/4 share their pins with a stick; gx12, pocket util/hw_defs/pot_config.py), and the names older
// files use for them (util/hw_defs/legacy_names.py, x10 family :5, :27-61, gx12 :683-710, pocket :1200-1206).
// color: a mix line without a source is skipped; without a colour display it ends the list (mixer.cpp:867-872).
const X10 = Object.freeze({
    color: true, knobs: ['P1', 'P2', 'P3', 'SL1', 'SL2', 'EXT1', 'EXT2'],
    legacy: Object.freeze({ S1: 'P1', '6POS': 'P2', S2: 'P3', LS: 'SL1', RS: 'SL2' }),
});
const BOARDS = Object.freeze({
    ...Object.fromEntries(['x10', 'x10express', 't16', 'tx16s', 't18', 'f16', 'v16'].map((board) => [board, X10])),
    gx12: Object.freeze({
        color: false, knobs: ['P1', 'P2', 'SL1', 'SL2'], legacy: Object.freeze({ POT1: 'P1', POT2: 'P2', SLIDER1: 'SL1', SLIDER2: 'SL2' }),
    }),
    pocket: Object.freeze({ color: false, knobs: ['P1'], legacy: Object.freeze({ POT1: 'P1' }) }),
    // EdgeTX v2.12.6, radio/util/hw_defs: pot_config.py :4-8, 147-150, 174-185, 207-214;
    // legacy_names.py :93-150 (tx16smk3), :160- (t15, t15pro, tx15), :238- (t15h7), :654- (boxer)
    tx16smk3: Object.freeze({
        color: true, knobs: ['P1', 'P2', 'SL1', 'SL2', 'EXT1', 'EXT2'], legacy: Object.freeze({ S1: 'P1', S2: 'P2', LS: 'SL1', RS: 'SL2' }),
    }),
    ...Object.fromEntries(['tx15', 't15', 't15pro'].map((board) => [board, Object.freeze({
        color: true, knobs: ['P1', 'P2'], legacy: Object.freeze({ S1: 'P1', S2: 'P2' }),
    })])),
    t15h7: Object.freeze({ color: true, knobs: ['P1', 'P2'], legacy: Object.freeze({ S1: 'P1', S2: 'P2', LS: 'SL1', RS: 'SL2' }) }),
    boxer: Object.freeze({ color: false, knobs: ['P1', 'P2', 'P3'], legacy: Object.freeze({ POT1: 'P1', POT2: 'P2', '6POS': 'P3' }) }),
});

// Custom function switches (edgetxModel.js EDGETX_BOARDS): state on/off, read as switch positions 0 and 2.
const FUNCTION_BUTTONS = Object.freeze(['SW1', 'SW2', 'SW3', 'SW4', 'SW5', 'SW6']);
const CUSTOM_SWITCHES = Object.freeze({
    gx12: Object.freeze(['SA', 'SD', ...FUNCTION_BUTTONS]),
    ...Object.fromEntries(['tx16smk3', 'tx15', 't15', 't15pro', 't15h7'].map((board) => [board, FUNCTION_BUTTONS])),
});

const STICKS = Object.freeze(['Rud', 'Ele', 'Thr', 'Ail']);

// Widgets of the radio itself (gui/colorlcd/widgets/*.cpp); any other name is a Lua script
const OWN_WIDGETS = Object.freeze(['ModelBmp', 'Outputs', 'Text', 'Timer', 'Value', 'Gauge', 'Radio Info', 'Date Time', 'Internal GPS']);

// Sources every radio knows by name, whether they are computed here or not (r_mixSrcRaw :159-303): inputs 0-31,
// logical switches 1-64, channels 0-31, trims 1-4 ...
const ALWAYS_KNOWN = /^(MIN|MAX|I([12]?\d|3[01])|ls\(([1-9]|[1-5]\d|6[0-4])\)|ch\(([12]?\d|3[01])\)|T[1-4]|gv\([0-8]\)|tr\(\d\)|tele\([-+]?\d{1,2}\)|lua\(\d,\d\)|CYC[1-3])$/;

// reason: code of the locale keys auxiliaryRadioCompareReason_<code>; detail: what it is about ("L5", "GV1")
export class Unevaluable extends Error {
    constructor(reason, detail = '') {
        super(`${reason} ${detail}`);
        this.reason = reason;
        this.detail = String(detail).slice(0, 40);
    }
}

const no = (reason, detail) => { throw new Unevaluable(reason, detail); };
const cdiv = (n, d) => Math.trunc(n / d);

// Weight, offset where only a plain number is taken, no source (global variable or any other)
function plainNumber(node, key) {
    const raw = text(node, key, '0');
    if (raw !== null && /^(-?GV?\d|!?gv\()/.test(raw)) no('GVAR', raw);
    const value = int(node, key);
    if (value === null || Math.abs(value) > MIX_NUMBER_MAX) no('UNKNOWN', `${key} ${raw}`);
    return value;
}

// EdgeTX cuts a number to the width of its field without a word (yaml_put_bits): 2 in a one-bit field is 0,
// channel 33 is channel 1. A value outside the field is not guessed.
function field(node, key, min, max) {
    const value = int(node, key);
    if (value === null || value < min || value > max) no('UNKNOWN', key);
    return value;
}

const flag = (node, key) => field(node, key, 0, 1) === 1;

// Fields whose meaning hangs on another one are read with what stands above them in the file
function follows(node, key, earlier) {
    const keys = isMap(node) ? [...node.keys()] : [];
    return !keys.includes(key) || (keys.includes(earlier) && keys.indexOf(earlier) < keys.indexOf(key));
}

// Trim of an input line: 0 = the trim of its stick, 1 = none, -n = trim n (applyExpos :226-233). Older files call
// it carryTrim; that goes into the same field (r_carryTrim, yaml_datastructs_funcs.cpp:2545-2550).
function trimSource(line) {
    const values = ['trimSource', 'carryTrim'].filter((key) => line.has(key)).map((key) => field(line, key, -8, 1));
    if (values.length > 1 && values[0] !== values[1]) no('UNKNOWN', 'trimSource');
    return values.length ? values[0] : 0;
}

function noCurve(node) {
    const curve = isMap(node) ? node.get('curve') : undefined;
    if (curve === undefined || curve === '') return;
    if (isMap(curve) && int(curve, 'value') === 0) return;
    no('CURVE');
}

// { SA: '3POS' } of radio.yml (read by parseEdgetxYaml)
function switchTypes(radio) {
    const config = radio.get('switchConfig');
    const out = {};
    if (isMap(config)) {
        config.forEach((entry, name) => { out[name] = { type: String(text(entry, 'type', 'NONE')).toUpperCase(), group: int(entry, 'group') }; });
    }
    return out;
}

const THREE = Object.freeze([{ pos: 0, value: -RESX, label: 'Up' }, { pos: 1, value: 0, label: 'Mid' }, { pos: 2, value: RESX, label: 'Down' }]);
const TWO = Object.freeze([{ pos: 0, value: -RESX, label: 'Up' }, { pos: 2, value: RESX, label: 'Down' }]);
const BUTTON = Object.freeze([{ pos: 0, value: -RESX, label: 'Released' }, { pos: 2, value: RESX, label: 'Pressed' }]);
const SWITCH_POSITIONS = Object.freeze({ '3POS': THREE, '2POS': TWO, TOGGLE: BUTTON });

// Evaluator of one model on one radio.
//   model, radio: parseEdgetxYaml() of the model file and of RADIO/radio.yml;  board: "board" of radio.yml
//   start: first model channel of the RF module (moduleLink)
// channel(n) (1-based) -> { controls, fed, output(state) }; throws Unevaluable. state: { control id: index in
//   its positions, or the value of a knob }. output: -1024..1024 and beyond with wider limits; throws Unevaluable
//   for a single state.
// control(id) -> { id, type, positions } (type 'knob': no positions, KNOB_MIN..KNOB_MAX).
// feeds(n): there is a mix line for channel n.
export function createEvaluator({ model, radio, board, start = 0 }) {
    const boardId = String(board || '').toLowerCase();
    const types = switchTypes(radio);
    const boardInfo = Object.hasOwn(BOARDS, boardId) ? BOARDS[boardId] : null;
    const legacy = boardInfo ? boardInfo.legacy : {};
    const customNames = CUSTOM_SWITCHES[boardId] || [];
    const mixes = listed(model, 'mixData');
    const expos = listed(model, 'expoData');
    const limits = indexed(model, 'limitData');
    const logical = indexed(model, 'logicalSw');
    const flightModes = indexed(model, 'flightModeData');
    const functions = [indexed(radio, 'customFn'), indexed(model, 'customFn')];      // in the order they run, mixer.cpp:1236-1243
    if (!mixes || !expos || !limits || !logical || !flightModes || functions.includes(null) || mixes.length > MAX_MIXES || expos.length > MAX_MIXES
        || !mixes.concat(expos).every(isMap)) {
        no('UNKNOWN', 'file layout');
    }
    mixes.forEach((line) => field(line, 'destCh', 0, 31));       // MixData, ExpoData x10:490-539
    expos.forEach((line) => { field(line, 'chn', 0, 31); field(line, 'mode', 0, 3); });

    // Entry of a knob in a block of radio.yml
    const ofKnob = (block, name) => {
        const config = radio.get(block);
        const key = isMap(config) ? [...config.keys()].find((k) => k === name || (Object.hasOwn(legacy, k) && legacy[k] === name)) : undefined;
        return key === undefined ? undefined : config.get(key);
    };
    const potConfig = (name) => ofKnob('potsConfig', name);
    // On a board not looked up only the knobs its own radio.yml lists
    const hasKnob = (name) => (boardInfo ? boardInfo.knobs.includes(name) : isMap(potConfig(name)));

    // A name the radio does not know is loaded as "no source" (end of r_mixSrcRaw). Without a colour display,
    // and on a board not looked up, the mixer stops there: every line from that one on is lost. Loading sorts
    // the lines by channel (storage_common.cpp:128-164), so a higher channel is lost wherever it stands in the file.
    const isSource = (raw) => {
        const name = String(raw).replace(/^!/, '');
        return ALWAYS_KNOWN.test(name) || STICKS.includes(name) || Object.hasOwn(types, name) || customNames.includes(name)
            || (customNames.length > 0 && /^GR[1-3]$/.test(name)) || Object.hasOwn(legacy, name) || hasKnob(name);
    };
    const sourceless = (line) => !isSource(text(line, 'srcRaw', 'NONE'));
    const mixEnd = boardInfo && boardInfo.color ? -1 : mixes.findIndex(sourceless);
    const lostFrom = mixEnd < 0 ? Infinity : Math.min(...mixes.filter(sourceless).map((line) => int(line, 'destCh')));

    const controls = new Map();
    const nodes = new Map();
    let used = null;       // controls of the channel being built
    let run = 0;           // number of the evaluation; every node is computed once per run
    let env = null;

    const activeFunctions = functions.flatMap((list, own) => [...list].sort(([a], [b]) => a - b)
        .filter(([, fn]) => !['NONE', undefined].includes(text(fn, 'swtch', 'NONE')))
        .map(([index, fn]) => ({
            own: own === 1, index, swtch: text(fn, 'swtch', 'NONE'), func: text(fn, 'func', 'OVERRIDE_CHANNEL'),
            def: follows(fn, 'def', 'func') || !fn.has('func') ? String(text(fn, 'def', '')).split(',') : ['?'],
        })));
    // func 0 is OVERRIDE_CHANNEL (x10:62-63); "<channel>,<value>,<on>" r_customFn :1778-1786, 2005-2009
    const overrides = activeFunctions.filter((fn) => fn.func === 'OVERRIDE_CHANNEL' && !(fn.def.length === 3 && fn.def[2] === '0')).map((fn) => fn.def[0]);
    const trainer = activeFunctions.filter((fn) => fn.func === 'TRAINER').map((fn) => fn.def[0]);
    const pushesCustom = activeFunctions.some((fn) => fn.func === 'PUSH_CUST_SWITCH');

    // Flight modes that can be active: 0, and those with a switch
    const usedModes = FLIGHT_MODES.filter((i) => i === 0 || text(flightModes.get(i), 'swtch', 'NONE') !== 'NONE');
    const onlyMode0 = usedModes.length === 1;
    const fades = usedModes.find((i) => !onlyMode0 && ['fadeIn', 'fadeOut'].some((key) => int(flightModes.get(i), key) !== 0));

    // Flight modes a line works in: true = all that can be active, false = none, else the list
    function modesOf(line) {
        const mask = text(line, 'flightModes', '0');
        if (mask === null || !/^[01]+$/.test(mask)) no('UNKNOWN', 'flightModes');
        const on = usedModes.filter((i) => mask[i] !== '1');      // first character = flight mode 0, r_flightModes :1728-1739
        return on.length === usedModes.length || (on.length > 0 && on);
    }

    // ---- controls ----------------------------------------------------------------------------------

    function addControl(id, type, positions) {
        if (!controls.has(id)) controls.set(id, { id, type, positions });
        if (used) used.add(id);
        return controls.get(id);
    }

    function customSwitch(name) {
        const block = model.get('customSwitches');
        const entry = isMap(block) ? block.get(name) : undefined;
        const type = String(text(entry, 'type', '')).toUpperCase();
        if (pushesCustom || !type) no('CUSTOM_SWITCH', name);
        if (type === 'GLOBAL') return { type: types[name] ? types[name].type : '', group: types[name] ? types[name].group : null };
        return { type, group: entry.has('group') ? int(entry, 'group') : null, start: text(entry, 'start', '') };
    }

    // Group of custom function switches, "always on" or not (mixer.cpp:460-481). One of them is on; none
    // can be on without "always on" and before the first press when none starts on.
    function groupControl(group) {
        const id = `GR${group}`;
        const known = controls.get(id);
        if (known) return addControl(id);
        const members = customNames.map((name) => ({ name, ...customSwitch(name) }));
        const own = members.filter((m) => m.group === group);
        const on = model.get('cfsGroupOn');
        const always = isMap(on) && isMap(on.get(String(group))) && int(on.get(String(group)), 'v') === 1;
        if (members.some((m) => m.group === null) || own.length < 2 || own.some((m) => m.type !== '2POS' || !m.name.startsWith('SW'))) no('CUSTOM_SWITCH', id);
        const values = edgetxFunctionGroupValues(own.length, always);
        const positions = own.map((m, i) => ({ pos: i, value: values[i], label: m.name.slice(2), name: m.name }));
        if (!always || !own.some((m) => m.start === 'START_ON')) positions.push({ pos: own.length, value: -RESX, label: 'Off', name: null });
        return addControl(id, 'group', positions);
    }

    function switchControl(name) {
        let entry = types[name];
        if (customNames.includes(name)) {
            entry = customSwitch(name);
            if (entry.group > 0) return groupControl(entry.group);
            if (entry.group === null) no('CUSTOM_SWITCH', name);
            if (entry.type === '3POS') no('CUSTOM_SWITCH', name);
        } else if (name.startsWith('SW') || (entry && entry.group !== 0) || (isMap(model.get('customSwitches')) && model.get('customSwitches').has(name))) {
            no('CUSTOM_SWITCH', name);      // a board whose function switches are not looked up
        }
        const positions = entry && SWITCH_POSITIONS[entry.type];
        if (!positions) no('SWITCH_TYPE', name);
        return addControl(name, entry.type, positions);
    }

    // Knob with detents: every step has its value (ranges.js edgetxMultiposValues). How many there are is in its
    // calibration, which shares its bytes with that of a knob: the lowest byte of "mid" is the number of steps - 1
    // (StepsCalibData datastructs_private.h:953-956, yaml_datastructs_x10.cpp:272-278). Not calibrated
    // (edgetx.h:122-123) it gives its raw reading; an entry of zeros is not written (yaml_tree_walker.cpp:378-399).
    function multiposControl(name) {
        const count = ((int(ofKnob('calib', name), 'mid') || 0) & 0xff) + 1;
        if (count < 2 || count > 6) no('SWITCH_TYPE', name);
        return addControl(name, 'multipos', edgetxMultiposValues(count).map((value, pos) => ({ pos, value, label: String(pos + 1) })));
    }

    // Knobs give their calibrated travel whatever type radio.yml names, also none (mixer.cpp:378-385,
    // hal/adc_driver.cpp:431-437), except as knob with detents, stick axis or switch.
    function knobControl(name) {
        if (!hasKnob(name)) no('SOURCE', name);
        const type = text(potConfig(name), 'type', 'none');
        if (type === 'multipos_switch') return multiposControl(name);
        if (!['none', 'without_detent', 'with_detent', 'slider'].includes(type)) no('SOURCE', name);
        // The 6-position switch of the x10 family only travels like a knob where radio.yml says it is one
        if (type === 'none' && legacy['6POS'] === name) no('SOURCE', name);
        return addControl(name, 'knob', null);
    }

    function control(id) {
        if (/^GR[1-3]$/.test(id)) return customNames.length ? groupControl(Number(id[2])) : no('SOURCE', id);
        if (/^S([A-Z]|W\d)$/.test(id)) return switchControl(id);
        return knobControl(id);
    }

    // ---- nodes: built once (a node met again while it is being built is a loop), computed once per run

    function node(key, build) {
        const known = nodes.get(key);
        if (known) {
            if (known.error) throw known.error;
            if (!known.compute) no('LOOP', key);
            known.controls.forEach((id) => used.add(id));
            return known;
        }
        const entry = { compute: null, run: -1, value: 0, controls: null, depth: 0, trimmed: false, error: null };
        nodes.set(key, entry);
        const outer = used;
        used = new Set();
        try {
            Object.assign(entry, build());
            entry.controls = used;
        } catch (e) {
            if (!(e instanceof Unevaluable)) throw e;
            entry.error = e;
            throw e;
        } finally {
            used = outer;
        }
        entry.controls.forEach((id) => used.add(id));
        return entry;
    }

    const valueOf = (n) => {
        if (n.run !== run) {
            n.value = n.compute();
            n.run = run;
        }
        return n.value;
    };

    // The active flight mode
    function flightMode() {
        return node('FM', () => {
            if (fades !== undefined) no('TIME', `FM${fades}`);
            const switched = usedModes.slice(1).map((i) => ({ i, on: condition(text(flightModes.get(i), 'swtch', 'NONE')) }));
            return { compute: () => (switched.find((mode) => mode.on()) || { i: 0 }).i };
        });
    }

    // Line -> () => boolean
    function inFlightMode(line) {
        const on = modesOf(line);
        if (typeof on === 'boolean') return () => on;
        const mode = flightMode();
        return () => on.includes(valueOf(mode));
    }

    // Is a tab of special functions switched on? (FEATURE_ENABLED edgetx.cpp:2000, names x10:223-228; the old
    // noGlobalFunctions storage_common.cpp:205-211)
    function functionsOn(own) {
        if (!own && flag(model, 'noGlobalFunctions')) return false;
        const key = own ? 'modelSFDisabled' : 'radioGFDisabled';
        const choice = text(model, key, 'GLOBAL');
        if (!['GLOBAL', 'ON', 'OFF'].includes(choice)) no('UNKNOWN', key);
        return choice === 'GLOBAL' ? !flag(radio, key) : choice === 'ON';
    }

    // Name of a Lua script that runs with this model, null = none: mixer scripts, function scripts, telemetry
    // screens, widgets. Each can call model.setGlobalVariable (lua/api_model.cpp:1638-1648).
    function luaScript() {
        const within = (tree, key) => (isMap(tree) || Array.isArray(tree) ? [...tree.entries()] : [])
            .flatMap(([k, v]) => (k === key ? [v] : within(v, key)));
        const names = [
            ...within(model.get('scriptsData'), 'file'),
            ...activeFunctions.filter((fn) => ['PLAY_SCRIPT', 'RGB_LED'].includes(fn.func)).map((fn) => fn.def[0] || fn.func),
            ...within(model.get('screens'), 'type').filter((type) => !['NONE', 'VALUES', 'BARS'].includes(type)),
            ...['screenData', 'topbarData'].flatMap((key) => within(model.get(key), 'widgetName')).filter((name) => !OWN_WIDGETS.includes(name)),
        ];
        return names.find((name) => name !== '') || null;
    }

    // Global variable -> node with its whole number; scale: tenths of a percent per unit as weight or offset
    // (getSourceNumFieldValue mixer.cpp:65-82).
    //   - One value per flight mode; above GVAR_MAX it is a link to another mode's (getGVarFlightMode gvars.cpp:27-38).
    //     Missing in the file: 0 in mode 0, a link to mode 0 in the others (sdcard_yaml.cpp:343-363).
    //   - ADJUST_GVAR "<variable>,Cst,<value>,<on>" (r_customFn :1932-2009) writes its value again every 10 ms while
    //     its switch is on, unlimited, to the place the active mode reads (functions.cpp:189-286, gvars.cpp:60-71).
    //     The radio's functions run before the model's, each in the order of their numbers (mixer.cpp:1229-1245), and
    //     the mixes before both: the last active one counts.
    //   - No function on: the place keeps what is there. That is the stored value only when nothing ever writes
    //     there. The flight mode follows a logical switch one run late (mixer.cpp:1170, 1223), so a function on
    //     a logical switch or a switch can hit the place of every mode; only "FM<n>" names the mode itself.
    //   - Steps, a source, another variable, a trim (functions.cpp:287-322, edgetx.cpp:969-1019), Lua: not computed.
    //   - The radio's menu pulls a value outside the variable's limits back in as soon as it is shown
    //     (validateSFGV edgetx.cpp:2151-2166): not computed.
    function gvar(index) {
        return node(`GV${index + 1}`, () => {
            const name = `GV${index + 1}`;
            const script = luaScript();
            if (script) no('LUA', script);
            const info = indexed(model, 'gvars');
            if (!info) no('UNKNOWN', name);
            const data = info.get(index);
            const min = field(data, 'min', 0, 2 * GVAR_MAX) - GVAR_MAX;          // myeeprom.h:67-70
            const max = GVAR_MAX - field(data, 'max', 0, 2 * GVAR_MAX);
            const inside = (value) => (value === null || value < min || value > max ? no('GVAR_LIMITS', name) : value);

            const adjusting = activeFunctions.filter((fn) => fn.func === 'ADJUST_GVAR' && !['OFF', '!ON'].includes(fn.swtch)
                && !(fn.def.length > 3 && fn.def[fn.def.length - 1] === '0') && (!/^[0-8]$/.test(fn.def[0]) || Number(fn.def[0]) === index)
                && functionsOn(fn.own));
            // The wizard's parameter choice of the in-flight tuning: taken as "none chosen" (see tuningChoice)
            if (min <= 0 && max >= 0 && tuningChoice(adjusting)) return { compute: () => 0, scale: flag(data, 'prec') ? 1 : 10 };
            const writers = adjusting.map((fn) => {
                if (fn.index >= MAX_FUNCTIONS || !/^[0-8]$/.test(fn.def[0])) no('UNKNOWN', 'ADJUST_GVAR');
                if (fn.def[1] !== 'Cst') no('GVAR_CHANGED', name);
                if (!/^-?\d{1,4}$/.test(fn.def[2]) || fn.def.length > 4 || (fn.def.length === 4 && fn.def[3] !== '1')) no('UNKNOWN', 'ADJUST_GVAR');
                return { on: condition(fn.swtch), value: inside(Number(fn.def[2])), mode: /^FM\d$/.test(fn.swtch) ? Number(fn.swtch[2]) : null };
            }).reverse();
            // A fade can leave the logical switches of the new mode standing until it ends (mixer.cpp:1207-1220)
            if (writers.length && fades !== undefined) no('TIME', `FM${fades}`);

            const stored = FLIGHT_MODES.map((i) => {
                const list = isMap(flightModes.get(i)) ? indexed(flightModes.get(i), 'gvars') : new Map();
                if (!list) no('UNKNOWN', name);
                if (!list.has(index)) return i ? GVAR_MAX + 1 : 0;
                if (!text(list.get(index), 'val', '')) no('UNKNOWN', name);
                return field(list.get(index), 'val', -GVAR_MAX, i ? GVAR_MAX + FLIGHT_MODES.length - 1 : GVAR_MAX);
            });
            const placeOf = (mode) => {
                let at = mode;
                for (let i = 0; i < FLIGHT_MODES.length && at > 0 && stored[at] > GVAR_MAX; i++) {
                    const link = stored[at] - GVAR_MAX - 1;
                    at = link >= at ? link + 1 : link;
                }
                return stored[at] > GVAR_MAX ? 0 : at;       // a circle of links ends at mode 0
            };
            const places = new Map(usedModes.map((i) => [i, placeOf(i)]));
            const written = new Set(writers.flatMap((fn) => usedModes.filter((i) => fn.mode === null || fn.mode === i)).map((i) => places.get(i)));
            const mode = new Set(places.values()).size > 1 ? flightMode() : null;
            const hold = new Unevaluable('GVAR_HOLD', name);        // once, it can be thrown for thousands of positions
            const compute = () => {
                const last = writers.find((fn) => fn.on());
                if (last) return last.value;
                const place = places.get(mode ? valueOf(mode) : 0);
                if (written.has(place)) throw hold;
                return inside(stored[place]);
            };
            return { compute, scale: flag(data, 'prec') ? 1 : 10 };
        });
    }

    // The parameter choice of the wizard's in-flight tuning (presets.js, IFWG stage 2), exactly these three functions of
    // the model on the variable:
    //   ADJUST_GVAR "<g>,IncDec,1,1" on L<a>,  L<a> AND <tuning>, TrimThrUp     (either order)
    //   ADJUST_GVAR "<g>,IncDec,-1,1" on L<b>, L<b> AND <tuning>, TrimThrDown
    //   ADJUST_GVAR "<g>,Cst,0,1" on "!<tuning>"                               <tuning> a logical switch
    // none of the two ANDs with an AND switch, delay or duration. Outside tuning the variable is 0; inside, the trim
    // buttons count it. Like the arm lock (armLockPosition) it is taken as the pilot is taken to use it: no parameter
    // chosen, the value 0, the channels that follow it at their level of "none". Every other IncDec stays not computed.
    function tuningChoice(list) {
        if (list.length !== 3 || list.some((fn) => !fn.own || fn.def.length !== 4 || fn.def[3] !== '1')) return false;
        const hold = list.filter((fn) => fn.def[1] === 'Cst' && fn.def[2] === '0' && /^!L\d{1,2}$/.test(fn.swtch));
        if (hold.length !== 1) return false;
        const tuning = hold[0].swtch.slice(1);
        const andOf = (name) => {
            const m = /^L(\d{1,2})$/.exec(name || '');
            const ls = m ? logical.get(Number(m[1]) - 1) : undefined;
            if (!isMap(ls) || text(ls, 'func', '') !== 'FUNC_AND' || text(ls, 'andsw', 'NONE') !== 'NONE' || int(ls, 'delay') !== 0
                || int(ls, 'duration') !== 0 || !follows(ls, 'def', 'func')) return null;
            const d = /^([^,]+),([^,]+)$/.exec(text(ls, 'def', '') || '');
            return d ? [d[1], d[2]] : null;
        };
        const counts = (step, trim) => list.filter((fn) => fn.def[1] === 'IncDec' && fn.def[2] === step).filter((fn) => {
            const p = andOf(fn.swtch);
            return Boolean(p) && ((p[0] === tuning && p[1] === trim) || (p[1] === tuning && p[0] === trim));
        }).length === 1;
        return counts('1', 'TrimThrUp') && counts('-1', 'TrimThrDown');
    }

    // Weight, offset -> () => tenths of a percent, limited to +-max percent: a plain number or a global variable,
    // "GV3", "-GV3" (older files), "gv(2)", "!gv(2)" (r_sourceNumVal :470-489)
    function tenths(line, key, max) {
        const m = /^(-?)GV([1-9])$|^(!?)gv\(([0-8])\)$/.exec(text(line, key, '0') || '');
        if (!m) {
            const value = constrain(plainNumber(line, key), -max, max) * 10;
            return () => value;
        }
        const variable = gvar(m[2] ? Number(m[2]) - 1 : Number(m[4]));
        const scale = m[1] || m[3] ? -variable.scale : variable.scale;
        return () => constrain(valueOf(variable) * scale, -max * 10, max * 10);
    }

    // Switch source -> () => boolean
    function condition(raw) {
        if (raw === null) no('UNKNOWN', 'switch');
        const inverted = raw.startsWith('!');
        const name = inverted ? raw.slice(1) : raw;
        let on = null;
        let m;
        if (name === 'NONE') {
            if (inverted) no('UNKNOWN', raw);
            return () => true;
        } else if (name === 'ON') {
            on = () => true;
        } else if (name === 'OFF') {
            on = () => false;
        } else if ((m = /^(S(?:[A-Z]|W\d))([0-2])$/.exec(name))) {
            const pos = Number(m[2]);
            const c = switchControl(m[1]);
            if (c.type === 'group') {
                on = () => pos !== 1 && (c.positions[env[c.id]].name === m[1]) === (pos === 2);
            } else {
                // Position 1 of a 2-position switch depends on its wiring (switches.cpp:702-708)
                if (pos === 1 && c.type !== '3POS') no('SWITCH_TYPE', name);
                on = () => c.positions[env[c.id]].pos === pos;
            }
        } else if ((m = /^6P(\d)([0-5])$/.exec(name))) {
            // "6P13": second knob of the radio, fourth step, both counted from 0 (r_swtchSrc :1329-1338)
            const knob = boardInfo && boardInfo.knobs[Number(m[1])];
            const c = knob ? knobControl(knob) : no('SOURCE', name);
            if (c.type !== 'multipos') no('SWITCH_TYPE', name);
            const pos = Number(m[2]);
            on = () => env[c.id] === pos;
        } else if ((m = /^L(\d{1,2})$/.exec(name))) {
            const n = logicalSwitch(Number(m[1]));
            on = () => valueOf(n);
        } else if ((m = /^FM([0-8])$/.exec(name))) {
            const number = Number(m[1]);
            const mode = onlyMode0 ? null : flightMode();
            on = () => (mode ? valueOf(mode) : 0) === number;
        } else if (/^T(rim|R\d)/.test(name)) {
            no('TRIM', name);
        } else if (/^T\d|^TELEMETRY/.test(name)) {
            no('TELEMETRY', name);
        } else {
            no('SOURCE', name);
        }
        return inverted ? () => !on() : on;
    }

    // Mix source -> { get: () => number, trimmed, depth }. use: 'mix' (chans >> 8 instead of
    // chans / 256), 'input' or 'logic'.
    function source(raw, use) {
        if (!raw) no('UNKNOWN', 'source');
        const inverted = raw.startsWith('!');
        const name = inverted ? raw.slice(1) : raw;
        let get = null;
        let trimmed = false;
        let depth = 0;
        let m;
        if (name === 'MAX') {
            get = () => RESX;
        } else if (name === 'MIN') {
            get = () => -RESX;
        } else if ((m = /^I(\d|[12]\d|3[01])$/.exec(name))) {
            const n = input(Number(m[1]));
            get = () => valueOf(n);
            trimmed = n.trimmed;
        } else if ((m = /^ls\((\d{1,2})\)$/.exec(name))) {
            const n = logicalSwitch(Number(m[1]));
            get = () => (valueOf(n) ? RESX : -RESX);
        } else if ((m = /^ch\((\d|[12]\d|3[01])\)$/.exec(name))) {
            // The mixer takes the other channel's own value and drops the "!" on the way (mixer.cpp:924-941)
            if (inverted && use === 'mix') no('SOURCE', raw);
            const n = mixer(Number(m[1]));
            get = use === 'mix' ? () => Math.floor(valueOf(n) / 256) : () => cdiv(valueOf(n), 256);
            depth = n.depth;
        } else if (STICKS.includes(name)) {
            no('STICK', name);
        } else if (/^T\d$/.test(name)) {
            no('TRIM', name);
        } else if ((m = /^gv\(([0-8])\)$/.exec(name))) {
            const n = gvar(Number(m[1]));         // its number as it is, whatever its decimals (mixer.cpp:498-500)
            get = () => valueOf(n);
        } else if (/^lua\(/.test(name)) {
            no('LUA', name);
        } else if (/^tele\(/.test(name)) {
            no('TELEMETRY', name);
        } else if (/^tr\(/.test(name)) {
            no('TRAINER', name);
        } else if (/^(S([A-Z]|W\d)|GR[1-3]|P\d|SL\d|EXT\d)$/.test(name) || Object.hasOwn(legacy, name)) {
            const c = control(Object.hasOwn(legacy, name) ? legacy[name] : name);
            if (c.type === 'group' && !name.startsWith('GR')) get = () => (c.positions[env[c.id]].name === name ? RESX : -RESX);
            else get = c.type === 'knob' ? () => env[c.id] : () => c.positions[env[c.id]].value;
        } else {
            no('SOURCE', name);
        }
        return { get: inverted ? () => -get() : get, trimmed, depth };
    }

    // Switch position "SF2" when logical switch <number> is the "armed" output of the arm lock earlier versions of the wizard
    // wrote for a switch (armLockSwitch reads today's), else null:
    //   armed  AND latch, ARM;  latch STICKY go, !ARM;  go AND ARM, primed  or  AND ARM, (OR primed, rescue);
    //   primed STICKY ready, !ok;  ready AND !ARM, ok;  ok VNEG <stick>, n  or  AND <that>, !L<n>;
    //   rescue STICKY (AND !ARM, <window>), <any>   the re-arm window after a disarm in flight: it also needs the
    //                                                switch seen off before ARM
    // AND in either order, none of them with an AND switch, delay or duration (a duration would drop the latch,
    // switches.cpp:636-643). Every other use of STICKY stays a memory that is not computed.
    // The two operands of logical switch <name> ("L5") with this function, null for anything else or one with an AND
    // switch, or a delay or duration (0.1 s) outside [min, max]
    const lockParts = (name, func, delay = [0, 0], duration = [0, 0]) => {
        const m = /^L(\d{1,2})$/.exec(name || '');
        const ls = m ? logical.get(Number(m[1]) - 1) : undefined;
        const within = (key, [min, max]) => int(ls, key) >= min && int(ls, key) <= max;
        if (!isMap(ls) || text(ls, 'func', '') !== func || text(ls, 'andsw', 'NONE') !== 'NONE' || !within('delay', delay)
            || !within('duration', duration) || !follows(ls, 'def', 'func')) return null;
        const d = /^([^,]+),([^,]+)$/.exec(text(ls, 'def', '') || '');
        return d ? [d[1], d[2]] : null;
    };
    const lockEither = (p, test) => Boolean(p) && (test(p[0], p[1]) || test(p[1], p[0]));
    const lockStickDown = (name) => {
        const p = lockParts(name, 'FUNC_VNEG');
        return p && STICKS.includes(p[0]) && /^-\d{1,3}$/.test(p[1]) ? p : null;
    };
    // [stick, n] of "ok", null = none
    const lockThrottleLow = (name) => {
        const [a, b] = lockParts(name, 'FUNC_AND') || [];
        return lockStickDown(name) || (/^!L\d{1,2}$/.test(b) && lockStickDown(a)) || (/^!L\d{1,2}$/.test(a) && lockStickDown(b)) || null;
    };
    const lockThrottleOk = (name) => lockThrottleLow(name) !== null;

    // Borders of a step of an analog input as edgetxBasics.js writes them (stepWindow(), innerWindow()): { src, lo, hi } in %,
    // null = none, for logical switch <name>, else null
    function stepBorders(name) {
        const m = /^L(\d{1,2})$/.exec(name || '');
        const ls = m ? logical.get(Number(m[1]) - 1) : undefined;
        if (!isMap(ls) || int(ls, 'delay') !== 0 || int(ls, 'duration') !== 0 || !follows(ls, 'def', 'func')) return null;
        const func = text(ls, 'func', '');
        const and = text(ls, 'andsw', 'NONE');
        const d = /^([^,]+),([^,]+)$/.exec(text(ls, 'def', '') || '');
        if (!d) return null;
        // the upper border: "not above it" as a switch of its own, or named twice where there is no lower one
        const above = (raw) => {
            const upper = /^!L\d{1,2}$/.test(raw) ? stepBorders(raw.slice(1)) : null;
            return upper && upper.hi === null ? { src: upper.src, lo: null, hi: upper.lo } : null;
        };
        if (func === 'FUNC_AND') return and === 'NONE' && d[1] === d[2] ? above(d[1]) : null;
        if (!['FUNC_VPOS', 'FUNC_VNEG'].includes(func) || !/^-?\d{1,3}$/.test(d[2])) return null;
        const own = { src: d[1], lo: func === 'FUNC_VPOS' ? Number(d[2]) : null, hi: func === 'FUNC_VNEG' ? Number(d[2]) : null };
        if (and === 'NONE') return own;
        const upper = above(and) || stepBorders(and);
        return func === 'FUNC_VPOS' && upper && upper.src === own.src && upper.lo === null ? { ...own, hi: upper.hi } : null;
    }

    // { set, while } of a logical switch that holds itself: AND (OR set, itself), while; null for anything else
    function holdOf(name) {
        const kept = lockParts(name, 'FUNC_AND');
        const either = kept && lockParts(kept[0], 'FUNC_OR');
        return either && either[1] === name ? { set: either[0], while: kept[1] } : null;
    }

    // { position: "SC0", armed: "L22" } when logical switch <number> is the memory "position left in flight" of the presets
    // (presets.js LEFT), else null:
    //   left OR !<position>, left  with the AND switch AND flying, armed;  armed the output of the wizard's arm lock;
    //   flying STICKY (AND armed, <throttle above n>), <any>   (edgetxBasics.js, the memory behind the flight timer)
    // The pilot is taken to have launched: in flight counts as armed.
    // With NAV LAUNCH and a navigation mode on one position it tells which of them is on. It counts as a control of its own,
    // positions off and on (leftControl), that only matters armed and in that position.
    function leftMemory(number) {
        const ls = logical.get(number - 1);
        const m = /^L(\d{1,2})$/.exec(text(ls, 'andsw', 'NONE'));
        const position = /^!(S(?:[A-Z]|W\d)[0-2]),L(\d{1,2})$/.exec(text(ls, 'def', ''));
        if (text(ls, 'func', '') !== 'FUNC_OR' || !m || !position || Number(position[2]) !== number) return null;
        const [flying, armed] = lockParts(m[0], 'FUNC_AND') || [];
        const set = lockParts(flying, 'FUNC_STICKY');
        const airborne = set && lockParts(set[0], 'FUNC_AND', [0, 2]);
        const run = airborne && airborne[0] === armed && lockParts(airborne[1], 'FUNC_VPOS');
        if (!run || !STICKS.includes(run[0]) || !/^L\d{1,2}$/.test(armed)) return null;
        const lock = Number(armed.slice(1));
        return armLockSwitch(lock) || armLockStep(lock) || armPairLock(lock) ? { position: position[1], armed } : null;
    }

    const leftControl = (position) => addControl(`${position} left`, 'left', [{ pos: 0, value: -RESX, label: 'Off' }, { pos: 1, value: RESX, label: 'On' }]);

    // Whether <name> is "armed <self> and throttle given" beside ok <okName>, its stick and above its value
    function lockAirborne(name, self, okName) {
        const airborne = lockParts(name, 'FUNC_AND', [0, 2]);
        const [low, run] = [lockThrottleLow(okName), airborne && lockParts(airborne[1], 'FUNC_VPOS')];
        return Boolean(low && run) && airborne[0] === self && run[0] === low[0] && /^-?\d{1,3}$/.test(run[1]) && Number(run[1]) > Number(low[1]);
    }

    // Switch position "SF2" when logical switch <number> is the "armed" output of the wizard's arm lock on a switch
    // (edgetxBasics.js), else null:
    //   armed  AND (OR may, armed), ARM;  may OR primed, flown;  primed AND (OR !ARM, primed), ok;  ok as for
    //   armLockPosition;  flown STICKY (AND armed, <throttle above n>), (OR !armed, primed)
    //   (delay, at most REARM_WINDOW)
    // "armed" counts as the switch position, the pilot is taken to arm the way the lock wants it.
    function armLockSwitch(number) {
        const self = `L${number}`;
        const armed = holdOf(self);
        if (!armed || !/^S([A-Z]|W\d)[0-2]$/.test(armed.while)) return null;
        const may = lockParts(armed.set, 'FUNC_OR');
        const primed = may && holdOf(may[0]);
        const flown = may && lockParts(may[1], 'FUNC_STICKY');
        if (!primed || !flown || primed.set !== `!${armed.while}` || !lockThrottleOk(primed.while)) return null;
        const ended = lockParts(flown[1], 'FUNC_OR', [1, REARM_WINDOW]);
        return lockAirborne(flown[0], self, primed.while) && ended && ended[0] === `!${self}` && ended[1] === may[0] ? armed.while : null;
    }

    // Name of the switch "the element is in its ARM step" when logical switch <number> is the "armed" output of the wizard's
    // arm lock on a step (edgetxBasics.js, "ARM on a step"), else null:
    //   armed  AND (OR go, armed), outer;  go OR stands, again;  stands AND inner, (OR primed, <window>) (delay);
    //   again AND inner, flying;  primed AND (OR away, primed), ok;  away AND !outer, ok (delay);  ok as for
    //   armLockPosition;  flying STICKY (AND armed, <throttle above n>), (AND !armed, !armed);  <window> AND flying,
    //   !armed (duration, at most REARM_WINDOW): both end with armed;  inner the same button as outer, or the same input with borders inside those of outer
    // "armed" counts as the step, the pilot is taken to arm the way the lock wants it.
    function armLockStep(number) {
        const self = `L${number}`;
        const armed = holdOf(self);
        if (!armed) return null;
        const outer = armed.while;
        const go = lockParts(armed.set, 'FUNC_OR');
        const stands = go && lockParts(go[0], 'FUNC_AND', [ARM_STEP_DELAY, Infinity]);
        const again = go && lockParts(go[1], 'FUNC_AND');
        if (!stands || !again || again[0] !== stands[0]) return null;
        const window = lockParts(stands[1], 'FUNC_OR');
        const primed = window && holdOf(window[0]);
        if (!primed || !lockThrottleOk(primed.while)) return null;
        const away = lockParts(primed.set, 'FUNC_AND', [1, Infinity]);
        if (!away || away[0] !== `!${outer}` || away[1] !== primed.while) return null;
        const flying = lockParts(again[1], 'FUNC_STICKY');
        const landed = flying && lockParts(flying[1], 'FUNC_AND', [0, 1]);
        const fell = lockParts(window[1], 'FUNC_AND', [0, 0], [1, REARM_WINDOW]);
        if (!flying || !lockAirborne(flying[0], self, primed.while) || !landed || landed.some((name) => name !== `!${self}`) || !fell || fell[0] !== again[1] || fell[1] !== `!${self}`) return null;
        const step = stands[0];
        if (step === outer) return /^SW\d2$/.test(outer) ? outer : null;
        const [wide, narrow] = [stepBorders(outer), stepBorders(step)];
        const inside = Boolean(wide && narrow) && wide.src === narrow.src && (wide.lo === null) === (narrow.lo === null)
            && (wide.hi === null) === (narrow.hi === null) && (wide.lo === null || narrow.lo >= wide.lo) && (wide.hi === null || narrow.hi <= wide.hi)
            && (narrow.lo === null || narrow.hi === null || narrow.lo < narrow.hi);
        return inside ? outer : null;
    }

    function armLockPosition(number) {
        const parts = lockParts;
        const either = lockEither;
        const throttleOk = lockThrottleOk;
        let found = null;
        either(parts(`L${number}`, 'FUNC_AND'), (latchName, on) => {
            if (!/^S([A-Z]|W\d)[0-2]$/.test(on)) return false;
            const latch = parts(latchName, 'FUNC_STICKY');
            if (!latch || latch[1] !== `!${on}`) return false;
            return either(parts(latch[0], 'FUNC_AND'), (arm, primeName) => {
                // with the re-arm window: OR of primed and rescue, in either order
                let primedName = primeName;
                const both = parts(primeName, 'FUNC_OR');
                if (both) {
                    const rescueOk = (name) => {
                        const rescue = parts(name, 'FUNC_STICKY');
                        return Boolean(rescue) && either(parts(rescue[0], 'FUNC_AND'), (off) => off === `!${on}`);
                    };
                    primedName = rescueOk(both[1]) ? both[0] : rescueOk(both[0]) ? both[1] : null;
                }
                const primed = parts(primedName, 'FUNC_STICKY');
                if (arm !== on || !primed || !primed[1].startsWith('!')) return false;
                const ok = primed[1].slice(1);
                if (!either(parts(primed[0], 'FUNC_AND'), (off, cond) => off === `!${on}` && cond === ok) || !throttleOk(ok)) return false;
                found = on;
                return true;
            });
        });
        return found;
    }

    // [a, b] (switch names) when logical switch <number> is the "armed" toggle of the wizard's arm lock on a pair of push
    // buttons (edgetxBasics.js, "ARM on a pair of push buttons"), else null:
    //   armed  STICKY go, both;  go AND both, primed  or  AND both, (OR primed, rescue);  primed STICKY ready, !ok;
    //   ready AND !both, ok;  ok as for armLockPosition;  both AND <a>2, <b>2 of two different push buttons (TOGGLE);
    //   rescue STICKY (AND !both, <window>), <any>
    // AND and OR in either order, none with an AND switch, delay or duration. Taken as the pilot is taken to use it: the
    // toggle counts as a control of its own with the positions off and on (pairControl), as "armed" of armLockPosition
    // counts as the ARM switch position.
    function armPairLock(number) {
        const armed = lockParts(`L${number}`, 'FUNC_STICKY');
        if (!armed) return null;
        const both = armed[1];
        const members = lockParts(both, 'FUNC_AND');
        const pressed = (name) => /^S[A-Z]2$/.test(name);
        if (!members || !members.every(pressed) || members[0] === members[1]) return null;
        let found = null;
        lockEither(lockParts(armed[0], 'FUNC_AND'), (pressedBoth, primeName) => {
            if (pressedBoth !== both) return false;
            let primedName = primeName;
            const any = lockParts(primeName, 'FUNC_OR');
            if (any) {
                const rescueOk = (name) => {
                    const rescue = lockParts(name, 'FUNC_STICKY');
                    return Boolean(rescue) && lockEither(lockParts(rescue[0], 'FUNC_AND'), (off) => off === `!${both}`);
                };
                primedName = rescueOk(any[1]) ? any[0] : rescueOk(any[0]) ? any[1] : null;
            }
            const primed = lockParts(primedName, 'FUNC_STICKY');
            if (!primed || !primed[1].startsWith('!')) return false;
            const ok = primed[1].slice(1);
            if (!lockEither(lockParts(primed[0], 'FUNC_AND'), (off, cond) => off === `!${both}` && cond === ok) || !lockThrottleOk(ok)) return false;
            found = members.map((m) => m.slice(0, -1));
            return true;
        });
        return found;
    }

    // The toggle of a button pair as a control: positions off / on. Only for two push buttons (TOGGLE on the radio): on
    // any other kind the toggle is not what the wizard writes, and stays a memory that is not computed.
    function pairControl([a, b]) {
        const outer = used;
        used = new Set();
        let kinds;
        try {
            kinds = [a, b].map((name) => switchControl(name).type);
        } finally {
            used = outer;
        }
        if (kinds.some((type) => type !== 'TOGGLE')) return null;
        const control = addControl(`${a}+${b}`, 'pair', [{ pos: 0, value: -RESX, label: 'Off' }, { pos: 1, value: RESX, label: 'On' }]);
        control.members = [a, b];
        return control;
    }

    function logicalSwitch(number) {
        return node(`L${number}`, () => {
            const name = `L${number}`;
            const ls = logical.get(number - 1);
            if (number < 1 || number > 64) no('UNKNOWN', name);          // x10:923
            const func = text(ls, 'func', 'FUNC_NONE');
            if (func === 'FUNC_NONE') return { compute: () => false };
            // The wizard's arm lock on a button pair: "armed" counts as the pair's toggle (armPairLock)
            const pair = func === 'FUNC_STICKY' ? armPairLock(number) : null;
            const toggle = pair ? pairControl(pair) : null;
            if (toggle) return { compute: () => toggle.positions[env[toggle.id]].pos === 1 };
            if (['FUNC_EDGE', 'FUNC_STICKY', 'FUNC_TIMER', 'FUNC_DIFFEGREATER', 'FUNC_ADIFFEGREATER'].includes(func)) no('MEMORY', name);
            if (int(ls, 'delay') !== 0 || int(ls, 'duration') !== 0) no('TIME', name);
            // before its AND switch, the memory behind the flight timer, which is not computed
            const memory = func === 'FUNC_OR' && follows(ls, 'def', 'func') ? leftMemory(number) : null;
            if (memory) {
                const [armed, within] = [condition(memory.armed), condition(memory.position)];
                const control = leftControl(memory.position);
                return { compute: () => armed() && (!within() || control.positions[env[control.id]].pos === 1) };
            }
            const and = condition(text(ls, 'andsw', 'NONE'));
            const def = text(ls, 'def', '');
            if (!follows(ls, 'def', 'func')) no('UNKNOWN', name);        // read by the func known so far, r_logicSw :2215-2275
            // find_sep :137-154: the comma inside "lua(0,1)" does not count; such sources are refused anyway
            const m = /^([^,]+),([^,]+)$/.exec(def || '');
            if (!m) no(/lua\(/.test(def || '') ? 'LUA' : 'UNKNOWN', name);
            // The wizard's arm lock (edgetxBasics.js): "armed" counts as its switch position, the pilot is taken to
            // arm the way the lock wants it (switch off, throttle down, no tuning mode, then on).
            const lockOn = func === 'FUNC_AND' ? armLockSwitch(number) || armLockPosition(number) || armLockStep(number) : null;
            if (lockOn) return { compute: condition(lockOn) };
            const combine = { FUNC_AND: (a, b) => a && b, FUNC_OR: (a, b) => a || b, FUNC_XOR: (a, b) => a !== b }[func];
            if (combine) {
                const a = condition(m[1]);
                const b = condition(m[2]);
                return { compute: () => and() && combine(a(), b()) };
            }
            const operand = (raw) => {
                const s = source(raw, 'logic');
                if (s.trimmed) no('TRIM', name);
                return s.get;
            };
            const x = operand(m[1]);
            const compare = { FUNC_EQUAL: (a, b) => a === b, FUNC_GREATER: (a, b) => a > b, FUNC_LESS: (a, b) => a < b }[func];
            if (compare) {
                const y = operand(m[2]);
                return { compute: () => and() && compare(x(), y()) };
            }
            const test = {
                FUNC_VEQUAL: (a, b) => a === b, FUNC_VALMOSTEQUAL: (a, b) => Math.abs(a - b) < ALMOST_EQUAL,
                FUNC_VPOS: (a, b) => a > b, FUNC_VNEG: (a, b) => a < b,
                FUNC_APOS: (a, b) => Math.abs(a) > b, FUNC_ANEG: (a, b) => Math.abs(a) < b,
            }[func];
            if (!test || !/^-?\d{1,4}$/.test(m[2])) no('UNKNOWN', name);
            // A global variable is compared with the number itself, "almost" means equal (switches.cpp:556-573); with "!" it is not
            if (/^!gv/.test(m[1])) no('UNKNOWN', name);
            const isGvar = /^gv/.test(m[1]);
            const y = isGvar ? Number(m[2]) : calc100toRESX(Number(m[2]));
            const check = isGvar && func === 'FUNC_VALMOSTEQUAL' ? (a, b) => a === b : test;
            return { compute: () => and() && check(x(), y) };
        });
    }

    // Lines of one destination; they must stand together, the radio relies on it (mixer.cpp:876, 1070)
    function linesOf(list, key, number, what) {
        const own = [];
        list.forEach((line, i) => { if (int(line, key) === number) own.push(i); });
        if (own.length && own[own.length - 1] - own[0] !== own.length - 1) no('UNKNOWN', what);
        return own.map((i) => list[i]);
    }

    function mixLines(index) {
        if (mixEnd >= 0 && mixes.some((line, i) => (i >= mixEnd || index >= lostFrom) && int(line, 'destCh') === index)) no('MIX_END', text(mixes[mixEnd], 'srcRaw', 'NONE'));
        return linesOf(mixes, 'destCh', index, `CH${index + 1}`);
    }

    function input(number) {
        return node(`I${number}`, () => {
            const name = `I${number}`;
            // Mode 0 ends the list (EXPO_VALID, mixer.cpp:187)
            const end = expos.findIndex((line) => int(line, 'mode') === 0);
            const lines = linesOf(end < 0 ? expos : expos.slice(0, end), 'chn', number, name).map((line) => {
                const never = modesOf(line) === false;
                const active = inFlightMode(line);
                const swtch = condition(text(line, 'swtch', 'NONE'));
                const { get } = source(text(line, 'srcRaw', 'NONE'), 'input');
                noCurve(line);
                // Only a stick brings its own trim (applyExpos :226-233)
                const trimmed = trimSource(line) < 0;
                return { never, active, swtch, get, mode: int(line, 'mode'), weight: tenths(line, 'weight', 100), offset: tenths(line, 'offset', 100), trimmed };
            }).filter((line) => !line.never);
            const hold = new Unevaluable('INPUT_HOLD', name);
            const compute = () => {
                let off = true;
                for (const line of lines) {
                    if (!line.active() || !line.swtch()) continue;
                    const v = constrain(line.get(), -RESX, RESX);
                    off = false;
                    if (v < 0 ? line.mode & 1 : line.mode & 2) return roundedQuotient(v * line.weight(), 1000) + roundedQuotient(calc100toRESX(line.offset()), 10);
                }
                if (off) throw hold;
                return 0;
            };
            return { compute, trimmed: lines.some((line) => line.trimmed) };
        });
    }

    // chans[] of a channel, 256-fold, before the limits
    function mixer(index) {
        return node(`CH${index + 1}`, () => {
            let depth = 1;
            const lines = mixLines(index).map((line) => {
                const active = inFlightMode(line);
                const swtch = condition(text(line, 'swtch', 'NONE'));
                const s = source(text(line, 'srcRaw', 'NONE'), 'mix');
                depth = Math.max(depth, s.depth + 1);
                noCurve(line);
                if (['delayUp', 'delayDown', 'speedUp', 'speedDown'].some((key) => int(line, key) !== 0)) no('TIME', `CH${index + 1}`);
                if (!flag(line, 'carryTrim') && s.trimmed) no('TRIM', `CH${index + 1}`);
                const mltpx = text(line, 'mltpx', 'ADD');
                if (!['ADD', 'MUL', 'REPL'].includes(mltpx)) no('UNKNOWN', String(mltpx));
                return { active, swtch, get: s.get, mltpx, weight: tenths(line, 'weight', RESX), offset: tenths(line, 'offset', RESX) };
            });
            if (depth > MAX_CHANNEL_CHAIN) no('LOOP', `CH${index + 1}`);
            const compute = () => {
                let sum = 0;
                lines.forEach((line, i) => {
                    if (!line.active() || !line.swtch()) return;
                    const weight = roundedQuotient(line.weight() * 256, 100);
                    const dv = roundedQuotient(line.get() * weight, 10) + roundedQuotient(calc100toRESX(line.offset()), 10) * 256;
                    if (i === 0 || line.mltpx === 'REPL') {
                        sum = dv;
                    } else if (line.mltpx === 'MUL') {
                        const product = Math.floor(dv / 256) * sum;
                        if (Math.abs(product) > MAX_INT32) no('UNKNOWN', 'MUL');
                        sum = Math.floor(product / 1024);
                    } else {
                        sum += dv;
                    }
                });
                if (Math.abs(sum) > 2 ** 23) no('UNKNOWN', `CH${index + 1}`);   // beyond ex_chans (int16)
                return sum;
            };
            return { compute, depth };
        });
    }

    // Output of the limits for a chans[] value
    function limiter(index) {
        const lim = limits.get(index);
        const name = `CH${index + 1}`;
        const stored = (key) => {
            const raw = text(lim, key, '0');
            if (raw !== null && /^-?G/.test(raw)) no('GVAR', raw);
            const value = int(lim, key);
            if (value === null) no('UNKNOWN', key);
            const signed = ((value % 2048) + 3072) % 2048 - 1024;                // int32_t :11
            if (signed > GV_FIRST || signed < -GV_FIRST - 1) no('GVAR', name);
            return signed;
        };
        const min = stored('min') - LIMIT_STD_MAX;
        const max = stored('max') + LIMIT_STD_MAX;
        const offset = stored('offset');
        if (min < -LIMIT_EXT_MAX || max > LIMIT_EXT_MAX || min > max || Math.abs(offset) > LIMIT_STD_MAX) no('LIMITS', name);
        if (int(lim, 'curve') !== 0) no('CURVE', name);
        // Moves the CRSF centre, by the position in the link, not by the model's channel (crossfire.cpp:38, 116;
        // pulses.cpp:570-575 hands over the outputs from channelsStart on)
        if (int(limits.get(index - start), 'ppmCenter') !== 0) no('LIMITS', `CH${index - start + 1}`);
        const resx = (v) => roundedQuotient(v * RESX, 1000);
        const high = resx(max);
        const low = resx(min);
        const center = constrain(resx(offset), low, high);
        const symmetrical = flag(lim, 'symetrical');
        if (symmetrical && offset !== 0 && !boardInfo) no('LIMITS', name);   // build option, see above
        const revert = flag(lim, 'revert');
        return (chans) => {
            const value = constrain(chans, -RESX * 256, RESX * 256);
            let out = center;
            if (value) {
                const from = symmetrical ? 0 : center;
                const scaled = value * (value > 0 ? high - from : from - low);
                out += roundedQuotient(scaled, 2 ** 18);
            }
            out = constrain(out, low, high);
            return revert ? 0 - out : out;
        };
    }

    function notReplaced(index) {
        if (overrides.some((channel) => !/^\d+$/.test(channel) || Number(channel) === index)) no('OVERRIDE', `CH${index + 1}`);
    }

    function channel(number) {
        const index = number - 1;
        notReplaced(index);
        if (trainer.some((what) => what !== 'sticks' && !STICKS.includes(what))) no('TRAINER');
        const limit = limiter(index);
        used = new Set();
        let n;
        let ids;
        try {
            n = mixer(index);
            ids = [...used];
        } finally {
            used = null;
        }
        return {
            controls: ids.map((id) => controls.get(id)),
            fed: feeds(index + 1),
            output: (state) => {
                run++;
                env = state;
                return limit(valueOf(n));
            },
        };
    }

    const feeds = (number) => mixes.some((line) => int(line, 'destCh') === number - 1);

    return { channel, control, feeds };
}

// First channel and protocol of the RF module(s) (moduleData, x10:721-732): channel k of the link is model
// channel start + k (pulses/pulses.cpp:570-575). Only Crossfire (CRSF, so ExpressLRS too) is computed; a
// model without a module counts as one for CRSF, as the wizard writes it.
//   armSwitch: ExpressLRS takes ARM from a switch set at the module instead of channel 5
//   (crsfArmingMode x10:696, dataconstants.h:196-200; crossfire.cpp:130-138; ExpressLRS OTA.cpp:130-135, 352)
export function moduleLink(model) {
    const modules = indexed(model, 'moduleData');
    if (!modules) no('UNKNOWN', 'moduleData');
    const active = [...modules.values()].filter((m) => text(m, 'type', 'TYPE_NONE') !== 'TYPE_NONE');
    const starts = new Set();
    let armSwitch = false;
    active.forEach((m) => {
        const type = text(m, 'type', '');
        const start = int(m, 'channelsStart');
        if (type !== 'TYPE_CROSSFIRE') no('MODULE', String(type).replace(/^TYPE_/, ''));
        if (start === null || start < 0 || start > 16) no('UNKNOWN', 'channelsStart');
        starts.add(start);
        const crsf = isMap(m.get('mod')) ? m.get('mod').get('crsf') : undefined;
        if (int(crsf, 'crsfArmingMode') !== 0) armSwitch = true;
    });
    if (starts.size > 1) no('MODULE', 'channelsStart');
    return { start: starts.size ? [...starts][0] : 0, armSwitch };
}

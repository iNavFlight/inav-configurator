'use strict';

// EdgeTX model file generator for the Modes & Radio Wizard: resolved radio setup -> text of an
// EdgeTX model .yml (x10 family incl. TX16S, GX12, RadioMaster Pocket; the beta transmitters see
// EDGETX_BOARDS). Pure: no DOM, no file
// system, no MSP. The caller writes the text to <SD root>/<path> later; nothing here touches the radio.
//
// Every key and encoding below is taken from the EdgeTX v2.12.5 source (radio/src/...):
//   schema x10:  storage/yaml/yaml_datastructs_x10.cpp   schema gx12: .../yaml_datastructs_gx12.cpp
//   schema 128x64 (Pocket): .../yaml_datastructs_128x64.cpp, chosen in yaml_datastructs.cpp:75-85
//   - header.name           x10:462-463 (max 15 chars)    gx12:419-420 (max 10 chars)
//                           128x64:395-397 (max 10 chars)
//   - mixData list          x10:918, 490-510              gx12:869, 445-465
//                           128x64:831, 421-441
//       destCh (0-based channel) x10:491 / gx12:446 / 128x64:422, srcRaw x10:492 / gx12:447 /
//       128x64:423, weight x10:500 / gx12:455 / 128x64:431. MixData has no YAML_IDX -> "-" list.
//   - limitData map by index x10:919, 511-523 (name max 6) gx12:870, 466-478 (name max 4)
//                           128x64:832, 442-454 (name max 4)
//       only `name` is emitted; YAML_IDX -> written as "<index>:" keys.
//   Text layout copies EdgeTX's own writer (storage/yaml/yaml_tree_walker.cpp generate(), :477):
//   3 spaces per level (:610, :655), list element marker " -" on its own line (:645), index
//   keys "<n>:" (:623), CRLF line ends (:202); strings quoted (yaml_output_string, :115-139),
//   srcRaw quoted (yaml_datastructs_funcs.cpp:463-468).
//   Source names: sticks "Rud" "Ele" "Thr" "Ail" = EdgeTX MAIN_CONTROL_LUT labels
//   (radio/util/hw_defs/generator.py, read on GitHub at tag v2.12.5; parsed by
//   analogLookupCanonicalIdx, yaml_datastructs_funcs.cpp:290-291); switches by their default
//   name "SA".. (yaml_datastructs_funcs.cpp:296-297 -> switchLookupIdx, radio/src/switches.cpp:292-303).
//   Knobs and sliders: names and logical switches see knobs.js; logicalSw keys see presets.js.
//
// Why everything else is left out: readModelYaml() zeroes the whole model before parsing
// (storage/sdcard_yaml.cpp:343), and zero is the wanted default for every omitted key:
//   - limits min/max/offset 0 = -100 % / +100 % / 0 (myeeprom.h:120-133), extendedLimits 0
//     -> mixer value -1024..+1024 = 988..2012 us, inside INAV's 900..2100 mode window
//   - mix offset 0, mltpx 0 = ADD, flightModes 0 = all (mixer.cpp:885), swtch 0 = always on,
//     curve value 0 = no curve (mixer.cpp:1051, 1066)
//   - carryTrim 0 = trim on, but trims only exist for stick/input sources
//     (getSourceTrimOrigin, mixer.cpp:722-730): switch channels never get a trim.
//   - no expoData (inputs): the mixer reads the sticks directly; no special functions, no curves;
//     logical switches for a knob or slider that selects steps and for the basic functions (edgetxBasics.js:
//     arm lock with one more CH5 line, flight timer, trims only in MANUAL, switch warning).
//   - moduleData is NOT written (module unknown): it stays 0 = TYPE_NONE
//     (yaml_datastructs_x10.cpp:23) -> the radio transmits nothing until the module is set.
//     Reported as finding MODULE_NOT_SET; the UI must handle it.
//   - semver: write-only in EdgeTX (YAML_CUSTOM with null reader, x10:897 / gx12:848).
//
// Never produces models.yml: EdgeTX maintains its model list itself and moves models not listed
// there to MODELS/UNUSED (storage/modelslist.cpp:1131-1193).

import { isSwitch, findElement } from './templates.js';
import { PROFILES } from './profiles.js';
import { channelMap, buildModeRanges, coreSwitches, ARM_CHANNEL_KEY } from './radioSetup.js';
import { basics, timersLines, flightModeLines, switchWarningLines } from './edgetxBasics.js';
import { NON_AUX_CHANNEL_COUNT } from './ranges.js';
import { TEMPLATE_RADIO_BOARDS } from './radioSd.js';
import { EOL, INDENT } from './edgetxRead.js';

export const EDGETX_BOARDS = Object.freeze({
    x10: Object.freeze({
        schema: 'radio/src/storage/yaml/yaml_datastructs_x10.cpp',
        modelNameMax: 15,      // x10:463
        channelNameMax: 6,     // x10:521
        ...basicsLimits(10, 8, 6),     // EdgeTX v2.12.6 x10: flightModeData.name :587, timers.name :482, trim[6] :586
        // Colour radio, STORAGE_MODELSLIST (targets/horus/CMakeLists.txt:15): free file name.
        storage: 'list',
    }),
    gx12: Object.freeze({
        schema: 'radio/src/storage/yaml/yaml_datastructs_gx12.cpp',
        modelNameMax: 10,      // gx12:420
        channelNameMax: 4,     // gx12:476
        ...basicsLimits(6, 3, 6),      // v2.12.6 gx12: flightModeData.name :542, timers.name :437, trim[6] :541
        // B&W radio without STORAGE_MODELSLIST: fixed slots MODELS/model00..59.yml
        // (getModelNumberStr, storage/sdcard_yaml.cpp:400-406; MAX_MODELS 60, dataconstants.h:76-77).
        storage: 'slots',
        slots: 60,
        // Custom function switches (FUNCTION_SWITCHES, targets/taranis/CMakeLists.txt:325). Their
        // per-model config lives in the model file (customSwitches gx12:909, cfsGroupOn gx12:910).
        // Since EdgeTX 2.12.5 readModelYaml zeroes the model and then calls initCustomSwitches()
        // before parsing (storage/sdcard_yaml.cpp:343-349), so an omitted block would already get
        // these defaults. Without that call (older firmware, not checked per version) the zeroed
        // model leaves every switch at type NONE (enum 0, gx12:93): the six front buttons and SA/SD
        // dead, GR1 at 1500 us. The block is therefore kept; it writes the EdgeTX default of a new model
        // (initCustomSwitches, model_init.cpp:105-131): SW1..SW6 2POS, group 1, SW1 starts on,
        // the others off, on colour white, off colour black; group 1 always on; SA (custom index 7,
        // hal.h:648) and SD (index 6, hal.h:906) GLOBAL = radio setting, start previous.
        customSwitches: Object.freeze([
            ...['SW1', 'SW2', 'SW3', 'SW4', 'SW5', 'SW6'].map((sw) => Object.freeze({
                sw, type: '2POS', group: 1, start: sw === 'SW1' ? 'START_ON' : 'START_OFF', onColor: [255, 255, 255],
            })),
            Object.freeze({ sw: 'SD', type: 'GLOBAL', group: 0, start: 'START_PREVIOUS', onColor: [255, 255, 255] }),
            Object.freeze({ sw: 'SA', type: 'GLOBAL', group: 0, start: 'START_PREVIOUS', onColor: [255, 255, 255] }),
        ]),
        cfsGroupsAlwaysOn: Object.freeze([1]),
    }),
    // RadioMaster Pocket: PCB X7, PCBREV POCKET (targets/taranis/CMakeLists.txt:99-108, 342-356),
    // no RADIO_* exception -> schema 128x64 (yaml_datastructs.cpp:75-85).
    pocket: Object.freeze({
        schema: 'radio/src/storage/yaml/yaml_datastructs_128x64.cpp',
        modelNameMax: 10,      // 128x64:396
        channelNameMax: 4,     // 128x64:452
        ...basicsLimits(6, 3, 6),      // v2.12.6 128x64: flightModeData.name :518, timers.name :413, trim[6] :517
        // B&W radio without STORAGE_MODELSLIST (only colour targets set it, e.g.
        // targets/horus/CMakeLists.txt:15; not the taranis targets): slots MODELS/model00..59.yml
        // (getModelNumberStr, storage/sdcard_yaml.cpp:396-406; MAX_MODELS 60 for PCBTARANIS,
        // dataconstants.h:76-77; PCBTARANIS from targets/taranis/CMakeLists.txt:20).
        storage: 'slots',
        slots: 60,
        // No customSwitches block: the Pocket has no FUNCTION_SWITCHES (not set for POCKET,
        // CMakeLists.txt:342-356; defined only at :563-565) and the 128x64 model schema has no such
        // key (struct_ModelData 128x64:809-878). The switch type comes from the radio settings
        // (ModelData::getSwitchType -> g_eeGeneral.switchType, datastructs_model.cpp:25-32), so
        // a zeroed model leaves SA-SE working with the types of radio.yml (factory default
        // generalDefaultSwitches, edgetx.cpp:305-308: SA/SD 2POS, SB/SC 3POS, SE TOGGLE,
        // radio/util/hw_defs/switch_config.py:754-762).
    }),
    // --- Beta transmitters, EdgeTX v2.12.6. Colour radios with
    // STORAGE_MODELSLIST (targets/tx16smk3/CMakeLists.txt:20, tx15/:21, horus/:15 for the T15, t15pro/:18, t15h7/:17):
    // free file name. Six function buttons SW1..SW6 and nothing else as custom switch (customSwitches arrays of 6,
    // e.g. yaml_datastructs_tx16smk3.cpp:999), written with the defaults of initCustomSwitches (see gx12); the on
    // colour only where the build has FUNCTION_SWITCHES_RGB_LEDS (CMakeLists.txt above; the T15 has none, its schema
    // has no colour fields, yaml_datastructs_t15.cpp:896-903).
    // Flight mode name 10, timer name 8 on all five; trims per flight mode 8 (trim arrays tx16smk3 :612, tx15 :611,
    // t15pro/t15h7 :610), the T15 6 (:595).
    tx16smk3: functionSwitchBoard('yaml_datastructs_tx16smk3.cpp', true, 8),    // header.name :489, limitData.name :547
    tx15: functionSwitchBoard('yaml_datastructs_tx15.cpp', true, 8),            // :488, :546
    t15: functionSwitchBoard('yaml_datastructs_t15.cpp', false, 6),             // :472, :530
    t15pro: functionSwitchBoard('yaml_datastructs_t15pro.cpp', true, 8),        // :487, :545
    t15h7: functionSwitchBoard('yaml_datastructs_t15h7.cpp', true, 8),          // :487, :545
    // RadioMaster Boxer: PCB X7, PCBREV BOXER (targets/taranis/CMakeLists.txt:290-298), schema 128x64 and slots as
    // the Pocket, no function switches.
    boxer: Object.freeze({
        schema: 'radio/src/storage/yaml/yaml_datastructs_128x64.cpp',
        modelNameMax: 10,      // 128x64:396
        channelNameMax: 4,     // 128x64:452
        ...basicsLimits(6, 3, 6),
        storage: 'slots',
        slots: 60,
    }),
});

// Lengths and sizes the basic functions (edgetxBasics.js) need: flightModeData.name, timers.name, trims per flight mode
function basicsLimits(flightModeNameMax, timerNameMax, trimsPerFlightMode) {
    return { flightModeNameMax, timerNameMax, trimsPerFlightMode };
}

function functionSwitchBoard(schema, colours, trims) {
    return Object.freeze({
        schema: `radio/src/storage/yaml/${schema}`,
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

// EDGETX_BOARDS key of the model file for a radio of the template. radioBoard: "board" of RADIO/radio.yml or of
// the chosen row of the dropdown; null = the template's own. A board with an entry of its own gets its own file
// (the T15 without, the T15 Pro and H7 with colours); the others of a template share the template's (x10,
// x10express and tx16s all read the x10 schema). Throws for a board the template is not made for.
export function modelBoard(template, radioBoard = null) {
    if (radioBoard === null || radioBoard === undefined) return template.edgetxBoard;
    const board = String(radioBoard).trim().toLowerCase();
    if (!(TEMPLATE_RADIO_BOARDS[template.id] || []).includes(board)) {
        throw new Error(`Board "${radioBoard}" is no radio of the template ${template.id}`);
    }
    return EDGETX_BOARDS[board] ? board : template.edgetxBoard;
}

// Boards of RADIO/radio.yml that read the model file made for the EDGETX_BOARDS entry board: the same entry, or
// one that writes the same file (everything but the schema reference equal; the T15 Pro and the T15-H7). A file
// made for one of them may go to each of them, to no other one.
export function modelRadioBoards(template, board) {
    const file = (key) => JSON.stringify({ ...EDGETX_BOARDS[key], schema: null });
    return (TEMPLATE_RADIO_BOARDS[template.id] || []).filter((b) => file(modelBoard(template, b)) === file(board));
}

// INAV rcmap letter -> EdgeTX stick source (canonical label, see header).
export const EDGETX_STICK_SOURCES = Object.freeze({ A: 'Ail', E: 'Ele', T: 'Thr', R: 'Rud' });

export const DEFAULT_RCMAP = 'AETR';
export const DEFAULT_MODEL_NAME = 'INAV';
export const MODELS_DIR = 'MODELS';

// storage/sdcard_common.h:27 MODEL_FILENAME_PREFIX, dataconstants.h:267 LEN_MODEL_FILENAME 16.
const MODEL_PREFIX = 'model';
const YAML_EXT = '.yml';
const LEN_MODEL_FILENAME = 16;
const MIX_WEIGHT = 100;
const DEST_CH_MAX = 31;              // destCh is 5 bits (x10:491, gx12:446)
export const MAX_LOGICAL_SWITCHES = 64;     // logicalSw array of 64 (x10:923)
const NAME_CHARS = /[^A-Za-z0-9 _.+#-]/g;

function baseName(name) {
    const s = String(name);
    return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1).toLowerCase();
}

// Next free model file for the board. existingFiles: names (or paths) of the files already in
// MODELS/ on the radio's SD card. Compared case-insensitively (FAT). Returns 'MODELS/<file>'.
//   x10:  model<N>.yml with the smallest N >= 1 not taken - the same rule EdgeTX uses for a new
//         model (createModel -> findNextFileIndex, storage/sdcard_common.cpp:154-170,
//         radio/src/sdcard.cpp:163-182).
//   gx12: first free slot model00.yml .. model59.yml; throws when all 60 are taken.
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

// Characters of a text that cleanName() would replace, each once, in order of appearance.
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

// customSwitches / cfsGroupOn block of a board with custom function switches (GX12), [] otherwise.
// Keys and enums: struct_customSwitch gx12:824-836 (key = default switch name via
// cfs_idx_write, yaml_datastructs_funcs.cpp:2734-2741; written as "<name>:" by
// yaml_tree_walker.cpp:606-620), enum_SwitchConfig gx12:92-100, enum_fsStartPositionType
// gx12:104-108, struct_RGBLedColor gx12:289-294, struct_cfsGroupOn funcs.cpp:2743-2747.
// offColor (0,0,0), state 0 and the Lua overrides 0 are the zero default and left out; onColor only
// on a board whose entries have one (the T15 schema has no colour fields).
export function customSwitchesLines(def) {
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

// Mix lines of an assigned knob or slider (knobs.js planKnobs().mixes) as [key, value] pairs.
//   { channel, source }                       proportional: the source itself at 100 %
//   { channel, source, weights, thresholds }  steps: the preset technique (presets.js), "MAX x weight"
//       lines with multiplex REPLACE. Line k is on while source > thresholds[k - 1], the last active
//       line wins, so the steps are cut on the radio and every step sends one constant value.
// addLogicalSwitch([[key, value], ...]) stores a logical switch and returns its name ("L1"..).
export function knobMixes({ channel, source, weights = null, thresholds = [] }, addLogicalSwitch) {
    const destCh = ['destCh', channel - 1];
    if (!weights) return [[destCh, ['srcRaw', `"${source}"`], ['weight', MIX_WEIGHT]]];
    return weights.map((weight, k) => {
        if (k === 0) return [destCh, ['srcRaw', '"MAX"'], ['weight', weight]];
        const on = addLogicalSwitch([['func', 'FUNC_VPOS'], ['def', `"${source},${thresholds[k - 1]}"`]]);
        return [destCh, ['srcRaw', '"MAX"'], ['mltpx', 'REPL'], ['weight', weight], ['swtch', `"${on}"`]];
    });
}

// EdgeTX switch-position name for a template position (r_swtchSrc, yaml_datastructs_funcs.cpp:1300-1330;
// getSwitch switches.cpp:686-713): 3-pos "SA0/1/2"; 2-pos and push buttons use 0 (up / released)
// and 2 (down / pressed, also matched for 2POS/TOGGLE in a 3POS slot, switches.cpp:702-708);
// a GX12 front button group position p = custom switch SW<n> of that group "on" = "SW<n>2"
// (custom switch state rem 2 = on, switches.cpp:688-693).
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

// ARM on an element with steps (radioSetup.js armPlace() stepped) as input of basics(): a button of a group by its switch
// position; an analog input (a knob or slider with the borders of its steps, a detented knob with those halfway between
// its positions) by the borders of the ARM step in %, null = end of the travel.
export function armStep(template, place) {
    if (!place || !place.stepped) return null;
    const element = findElement(template, place.sw);
    const source = place.source || element.edgetxSource;
    if (!source) return { on: edgetxSwitchPosition(template, place.sw, place.pos) };
    const borders = place.thresholds || element.edgetxValues.slice(1).map((value, k) => Math.round((element.edgetxValues[k] + value) / 20.48));
    return { source, lo: borders[place.pos - 1] ?? null, hi: borders[place.pos] ?? null };
}

// Readable channel names: the core roles by name, every other switch by its own name. roles: coreSwitches(), where the
// cells have the core (the pilot may move it).
function switchChannelNames(roles) {
    const names = {};
    [[roles.stepped ? null : roles.arm, 'ARM'], [roles.stab, 'STAB'], [roles.rth, 'RTH']].forEach(([sw, role]) => {
        if (sw && !names[sw]) names[sw] = role;
    });
    return names;
}

// generateEdgetxModel({ template, profile?, stage, overrides?, modelName?, rcmap?, existingFiles? })
//   template:      TEMPLATES entry (its edgetxBoard selects the schema, EDGETX_BOARDS)
//   profile:       defaults to PROFILES[template.id]
//   stage:         without a layout checked for existence only (channelMap looks at every stage);
//                  with a layout (the Custom model, a preset's knobs) its switches decide the channels
//   overrides:     user cell overrides as for channelMap()
//   modelName:     header name, default 'INAV'
//   rcmap:         INAV stick channel order (default 'AETR'): letter k = source of CH(k+1)
//   existingFiles: file names already in MODELS/ (for the path)
//   layout:        as for channelMap()
//   knobs:         assigned knobs and sliders (knobs.js planKnobs().mixes)
//   board:         radio board the file is for (modelBoard()), default the template's
// Returns { path, yaml, findings }. path is null when no slot is free (finding NO_FREE_SLOT).
// Findings: { level: 'error' | 'warn' | 'info', code, text }; do not write the file while an
// error finding is present. Throws on invalid arguments (unknown board, bad rcmap, no profile).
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

    // channel (1-based) -> { source, name }
    const channels = [];
    sticks.forEach((letter, k) => {
        const source = EDGETX_STICK_SOURCES[letter];
        channels.push({ channel: k + 1, source, name: source });
    });

    const map = channelMap(template, prof, overrides, layout);
    // Basic functions (edgetxBasics.js) below, from the cells and the ranges the FC gets with this model: the switches'
    // (buildModeRanges() with the same channels as above) and the stepped knobs' (planKnobs()).
    const built = buildModeRanges(template, prof, stage, overrides, layout);
    const knobArm = (layout && layout.knobArm) || [];
    const roles = coreSwitches(template, prof, built.assignment.cells, knobArm);
    const roleNames = switchChannelNames(roles);
    // ARM on a button pair (radioSetup.js armPlace(), wherever the pilot put it): the channel is the arm lock's, MAX at
    // the disarm value and one line MAX REPL to ARM on "armed" (below); no switch feeds it
    const pair = roles.pair;
    // ... and with ARM on an element with steps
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
    // the extra CH5 line: behind the switch line the disarm value while not armed; with a pair or a step ARM while armed
    const armLine = extra.arm && (extra.arm.mix
        || (extra.armed ? [['destCh', extra.arm.channel - 1], ['srcRaw', '"MAX"'], ['mltpx', 'REPL'], ['weight', MIX_WEIGHT], ['swtch', `"${extra.armed}"`]] : null));
    if (armLine) {
        const at = mixes.map((m) => m[0][1]).lastIndexOf(extra.arm.channel - 1);
        mixes.splice(at + 1, 0, armLine);
    }
    if (logical.length > MAX_LOGICAL_SWITCHES) findings.push({ level: 'error', code: 'TOO_MANY_LOGICAL_SWITCHES', text: `${logical.length} logical switches, EdgeTX holds ${MAX_LOGICAL_SWITCHES}` });

    // Top-level order of the schema (struct_ModelData x10:896-975, gx12, 128x64 and the beta boards the same):
    // header, timers, mixData, limitData, logicalSw, flightModeData, switchWarning, customSwitches, cfsGroupOn.
    const lines = [];
    const name = cleanName(modelName, def.modelNameMax, 'Model name', findings);
    lines.push('header:', `${INDENT}name: "${name}"`);
    lines.push(...timersLines(extra.timers));
    lines.push('mixData:');
    mixes.forEach((mix) => lines.push(' -', ...mix.map(([k, v]) => `${INDENT}${k}: ${v}`)));
    lines.push('limitData:');
    channels.forEach((c) => {
        const chName = cleanName(c.name, def.channelNameMax, `CH${c.channel} name`, findings);
        lines.push(`${INDENT}${c.channel - 1}:`, `${INDENT}${INDENT}name: "${chName}"`);
    });
    if (logical.length) lines.push('logicalSw:');
    logical.forEach((entry, i) => lines.push(`${INDENT}${i}:`, ...entry.map(([k, v]) => `${INDENT}${INDENT}${k}: ${v}`)));
    lines.push(...flightModeLines(extra.flightModes), ...switchWarningLines(extra.switchWarning));
    lines.push(...customSwitchesLines(def));

    findings.push({ level: 'warn', code: 'MODULE_NOT_SET', text: 'No RF module settings in the file: the model transmits nothing until the module is set up (copy it from an existing model or set it on the radio)' });

    let path = null;
    try {
        path = nextModelPath(board, existingFiles);
    } catch (e) {
        findings.push({ level: 'error', code: 'NO_FREE_SLOT', text: e.message });
    }

    return { path, yaml: lines.join(EOL) + EOL, findings, name };
}

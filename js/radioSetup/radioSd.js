'use strict';

// Radio SD card of the Modes & Radio Wizard: reading RADIO/radio.yml, comparing the radio with the
// chosen template, and the gate in front of "Apply Settings to Radio". Pure: no DOM, no file system, no
// imports (the main process uses parseRadioYaml as well). File access is js/main/radioSd.js.
//
// RADIO/radio.yml (EdgeTX v2.12.5, radio/src/...):
//   - path: RADIO_SETTINGS_YAML_PATH = RADIO/radio.yml (sdcard.h:37, :71)
//   - "board": write-only, the build's FLAVOUR string (YAML_CUSTOM("board", nullptr, w_board),
//     storage/yaml/yaml_datastructs_x10.cpp:346, gx12:313, 128x64:289; w_board writes FLAVOUR,
//     yaml_datastructs_funcs.cpp:64-68; -DFLAVOUR, CMakeLists.txt:183). Values: x10, x10express,
//     tx16s, t16, t18, v16 (targets/horus/CMakeLists.txt:47-104), gx12, pocket
//     (targets/taranis/CMakeLists.txt:310, :346).
//   - "semver": write-only, firmware VERSION (x10:345, funcs.cpp:58-62).
//   - "switchConfig": one entry per switch of the radio, key = default switch name ("SA"..)
//     (YAML_ARRAY("switchConfig", ..., struct_switchDef, switchIsActive) x10:417, gx12:386,
//     128x64:362; key from sw_idx_write -> switchGetDefaultName, funcs.cpp:1165-1174;
//     switchIsActive writes every switch index < switchGetMaxAllSwitches, funcs.cpp:2804-2809),
//     attributes "name" and "type" (struct_switchDef x10:328-334); type enum NONE, TOGGLE, 2POS,
//     3POS (gx12 also GLOBAL), lower-case spellings accepted on read (enum_SwitchConfig x10:92-102,
//     gx12:92-103).
//   Writer layout: 3 spaces per level, "key: value" (storage/yaml/yaml_tree_walker.cpp).

// Boards each template is made for (FLAVOUR values above). A radio with another board is refused:
// a model file of a foreign schema could load with wrong switches or not at all.
// The pilot's own radios are added and removed by customRadios.js registerCustomRadios(); the built-in lists are frozen.
export const TEMPLATE_RADIO_BOARDS = {
    horus: Object.freeze(['x10', 'x10express', 'tx16s']),
    gx12: Object.freeze(['gx12']),
    pocket: Object.freeze(['pocket']),
    // FLAVOUR of the beta transmitters, EdgeTX v2.12.6: targets/tx16smk3/CMakeLists.txt:66, tx15/:62,
    // horus/:61-62 (t15), t15pro/:49, t15h7/:48, taranis/:290-293 (boxer)
    tx16smk3: Object.freeze(['tx16smk3']),
    tx15: Object.freeze(['tx15']),
    t15: Object.freeze(['t15', 't15pro', 't15h7']),
    boxer: Object.freeze(['boxer']),
};

// Template switch type -> EdgeTX switchConfig type. 6-position elements (6POS pot, GX12 group
// GR1) are no switchConfig entries; a 6POS element (edgetxSource) is compared with potsConfig.
export const EDGETX_SWITCH_TYPES = Object.freeze({ '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' });

// switchConfig types a template switch may have on the radio: its own, or those of element.edgetxTypes (the
// TX16S Mark III's SH, a push button EdgeTX sets up as 2POS: both send the same two values).
export function acceptedSwitchTypes(element) {
    if (!element) return [];
    if (Array.isArray(element.edgetxTypes)) return element.edgetxTypes.slice();
    return EDGETX_SWITCH_TYPES[element.type] ? [EDGETX_SWITCH_TYPES[element.type]] : [];
}

// Values a switch of a switchConfig type sends (mixer.cpp:335-345, 447-457; NONE gives 0 whatever the switch
// does). A radio type whose values are not all among the template's own would send what the model does not
// expect: a 3POS module where the template has a 2-position switch or a button sends 0 = 1500 us in the middle,
// which is the edge of the "Down" range.
const TYPE_VALUES = Object.freeze({ TOGGLE: [-1024, 1024], '2POS': [-1024, 1024], '3POS': [-1024, 0, 1024], NONE: [0] });
// A switch that is NONE on the radio counts as well: it is dead. Unknown types are only confirmed.
function sendsForeignValues(expectedTypes, actual) {
    const own = new Set(expectedTypes.flatMap((t) => TYPE_VALUES[t] || []));
    const sent = TYPE_VALUES[actual];
    return actual === 'NONE' || (Boolean(sent) && sent.some((v) => !own.has(v)));
}

function unquote(value) {
    const v = value.trim();
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
        return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return v;
}

// radio.yml text -> { ok, board, semver, switches: { SA: { type, name } }, hasSwitchConfig }.
// Reads only the keys above; everything else is skipped. ok false when the text has no YAML
// mapping at all (empty or binary).
export function parseRadioYaml(text) {
    const result = { ok: false, board: null, semver: null, switches: {}, hasSwitchConfig: false };
    if (typeof text !== 'string' || text.trim() === '') return result;
    const lines = text.split(/\r?\n/);
    let inSwitches = false;
    let swIndent = null;
    let attrIndent = null;
    let current = null;
    let mappings = 0;
    for (const raw of lines) {
        if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
        const m = /^( *)([^:\s][^:]*):(?:\s+(.*))?\s*$/.exec(raw);
        if (!m) continue;
        mappings++;
        const indent = m[1].length;
        const key = m[2].trim();
        const value = m[3] === undefined ? '' : unquote(m[3]);
        if (indent === 0) {
            inSwitches = key === 'switchConfig';
            if (inSwitches) result.hasSwitchConfig = true;
            swIndent = null;
            attrIndent = null;
            current = null;
            if (key === 'board') result.board = value || null;
            if (key === 'semver') result.semver = value || null;
            continue;
        }
        if (!inSwitches) continue;
        if (swIndent === null) swIndent = indent;
        if (indent === swIndent) {
            current = { type: null, name: '' };
            result.switches[key] = current;
            attrIndent = null;
            continue;
        }
        if (!current || indent < swIndent) continue;
        if (attrIndent === null) attrIndent = indent;
        if (indent !== attrIndent) continue; // deeper levels (GX12 colours) are not needed
        if (key === 'type') current.type = value.toUpperCase();
        if (key === 'name') current.name = value;
    }
    result.ok = mappings > 0;
    return result;
}

function finding(level, code, text, key, params) {
    return { level, code, text, i18n: { key, params } };
}

// Radio (parseRadioYaml) against the template.
//   usedSwitches: switches that get a channel in the model (a differing type there changes what
//   the pilot flies; on unused switches it is only reported).
//   latchSwitches: of these, the ones with a mode that needs a switch that stays where it is put (ARM, NAV RTH, ...)
//   modelBoards:  radio boards the model file is made for (edgetxModel.js modelRadioBoards()); null = every
//                 board of the template. A card of another board is refused (T15 file on a T15 Pro and back).
// Returns { blocked, needsConfirm, findings, mismatches: [{ sw, expected, actual, used }] }.
//   blocked:      board unknown, not the template's or not the model's, or a used switch would send values the
//                 model does not expect (a 3POS type where the template has two positions, a switch set to NONE),
//                 or one of latchSwitches is a push button (TOGGLE): letting go of it would switch back
//                 -> no write. 6POS elements are not checked: their setup on the radio is the pilot's
//   needsConfirm: a used switch differs otherwise or is missing, or radio.yml has no switchConfig -> write only
//                 after the pilot confirmed the listed differences
export function compareRadioWithTemplate(template, radio, { usedSwitches = [], latchSwitches = [], modelBoards = null } = {}) {
    const findings = [];
    const mismatches = [];
    if (!radio || !radio.ok) {
        findings.push(finding('error', 'RADIO_YML_UNREADABLE', 'RADIO/radio.yml could not be read', 'auxiliaryRadioWizardSdRadioUnreadable', []));
        return { blocked: true, needsConfirm: false, findings, mismatches };
    }
    const boards = TEMPLATE_RADIO_BOARDS[template.id] || [];
    const expectedBoards = boards.join(', ');
    if (!radio.board) {
        findings.push(finding('error', 'BOARD_MISSING', `radio.yml names no board; expected ${expectedBoards}`,
            'auxiliaryRadioWizardSdBoardMissing', [expectedBoards]));
        return { blocked: true, needsConfirm: false, findings, mismatches };
    }
    const board = radio.board.toLowerCase();
    if (!boards.includes(board)) {
        findings.push(finding('error', 'BOARD_MISMATCH', `The radio is a "${radio.board}", the template "${template.name}" is for ${expectedBoards}`,
            'auxiliaryRadioWizardSdBoardMismatch', [radio.board, template.name, expectedBoards]));
        return { blocked: true, needsConfirm: false, findings, mismatches };
    }
    if (Array.isArray(modelBoards) && !modelBoards.includes(board)) {
        findings.push(finding('error', 'MODEL_BOARD_MISMATCH', `The radio is a "${radio.board}", the model is made for ${modelBoards.join(', ')}`,
            'auxiliaryRadioWizardSdModelBoardMismatch', [radio.board, modelBoards.join(', ')]));
        return { blocked: true, needsConfirm: false, findings, mismatches };
    }
    findings.push(finding('info', 'BOARD_OK', `Radio ${radio.board}, EdgeTX ${radio.semver || '?'}`,
        'auxiliaryRadioWizardSdBoardOk', [radio.board, radio.semver || '?']));

    let needsConfirm = false;
    let blocked = false;
    if (!radio.hasSwitchConfig) {
        needsConfirm = true;
        findings.push(finding('warn', 'SWITCHES_UNKNOWN', 'radio.yml lists no switch types; they cannot be compared with the template',
            'auxiliaryRadioWizardSdSwitchesUnknown', []));
        return { blocked: false, needsConfirm, findings, mismatches };
    }
    const used = new Set(usedSwitches);
    template.inventory.forEach((element) => {
        const accepted = acceptedSwitchTypes(element);
        if (!accepted.length) return;
        const expected = accepted.join('/');
        const entry = radio.switches[element.name];
        const actual = entry && entry.type ? entry.type : null;
        if (accepted.includes(actual)) return;
        const isUsed = used.has(element.name);
        mismatches.push({ sw: element.name, expected, actual, used: isUsed });
        if (isUsed && actual !== null && sendsForeignValues(accepted, actual)) {
            blocked = true;
            findings.push(finding('error', 'SWITCH_VALUES_DIFFER', `${element.name}: radio ${actual}, template ${expected}; it would send values the model does not expect`,
                'auxiliaryRadioWizardSdSwitchValuesDiffer', [element.name, actual, expected]));
            return;
        }
        if (actual === 'TOGGLE' && latchSwitches.includes(element.name)) {
            blocked = true;
            findings.push(finding('error', 'SWITCH_NOT_LATCHING', `${element.name}: a push button on the radio, its mode needs a switch that stays where it is put`,
                'auxiliaryRadioWizardSdSwitchNotLatching', [element.name]));
            return;
        }
        if (isUsed) needsConfirm = true;
        const level = isUsed ? 'warn' : 'info';
        if (actual === null) {
            findings.push(finding(level, 'SWITCH_MISSING', `${element.name}: not in radio.yml (template ${expected})`,
                'auxiliaryRadioWizardSdSwitchMissing', [element.name, expected]));
        } else {
            findings.push(finding(level, 'SWITCH_TYPE_DIFFERS', `${element.name}: radio ${actual}, template ${expected}`,
                isUsed ? 'auxiliaryRadioWizardSdSwitchDiffersUsed' : 'auxiliaryRadioWizardSdSwitchDiffers', [element.name, actual, expected]));
        }
    });
    return { blocked, needsConfirm, findings, mismatches };
}

// Gate of "Apply Settings to Radio".
//   sd:      result of the main process inspect (null = no card chosen)
//   compare: compareRadioWithTemplate result (null while unknown)
//   edgetx:  edgetxExport result computed with the card's MODELS/ listing
// Returns { canWrite, reasons, needsConfirm, target }. reasons (in this order): NO_SD,
// SD_UNAVAILABLE, NOT_SD_ROOT, NOT_EDGETX, RADIO_MISMATCH, MODEL_NOT_READY, TARGET_EXISTS.
export function sdWritePlan({ sd, compare, edgetx }) {
    const reasons = [];
    if (!sd) {
        reasons.push('NO_SD');
    } else if (!sd.ok) {
        reasons.push(sd.code === 'NOT_SD_ROOT' || sd.code === 'NOT_EDGETX' ? sd.code : 'SD_UNAVAILABLE');
    } else if (!compare || compare.blocked) {
        reasons.push('RADIO_MISMATCH');
    }
    if (!edgetx || !edgetx.ok || !edgetx.path) {
        reasons.push('MODEL_NOT_READY');
    } else if (sd && sd.ok) {
        const file = edgetx.path.slice(edgetx.path.lastIndexOf('/') + 1).toLowerCase();
        if ((sd.modelFiles || []).some((name) => String(name).toLowerCase() === file)) reasons.push('TARGET_EXISTS');
    }
    return {
        canWrite: reasons.length === 0,
        reasons,
        needsConfirm: Boolean(compare && compare.needsConfirm),
        target: edgetx && edgetx.path ? edgetx.path : null,
    };
}

// Where the new model shows up on the radio. storage: EDGETX_BOARDS[board].storage.
//   'list'  (colour radios, STORAGE_MODELSLIST): after unplugging EdgeTX rescans MODELS/ for
//           model<digits>.yml and adds every file missing from labels.yml to the model list itself
//           (edgeTxResume -> storageReadAll -> modelslist.load(), main.cpp:199-203,
//           storage/sdcard_common.cpp:231-233, storage/modelslist.cpp:1083-1127, 1240-1268).
//   'slots' (B&W radios): EdgeTX reads the headers of model00..59.yml (loadModelHeaders,
//           sdcard_common.cpp:214-217, storage_common.cpp:375-380); slot k is shown as
//           number k+1 in the model select (gui/128x64/model_select.cpp:271).
// Returns { storage, file, position } (position only for slots).
export function modelPlacement(storage, modelPath) {
    const file = String(modelPath || '').slice(String(modelPath || '').lastIndexOf('/') + 1);
    if (storage === 'slots') {
        const m = /^model([0-9]{2})\.yml$/i.exec(file);
        return { storage, file, position: m ? Number(m[1]) + 1 : null };
    }
    return { storage: 'list', file, position: null };
}

'use strict';

// Compares RADIO/radio.yml of an EdgeTX card with the chosen transmitter and decides whether a model may be written. File
// access is js/main/radioSd.js, which uses parseRadioYaml() too: no imports here.
//
// radio.yml, EdgeTX v2.12.5: "board" is the FLAVOUR of the build and "semver" its version, both written only
// (yaml_datastructs_funcs.cpp:58-68); "switchConfig" has one entry per switch of the radio, keyed by its default name.

// A radio with another board is refused: a model file of a foreign schema could load with wrong switches or not at all
export const TEMPLATE_RADIO_BOARDS = {
    horus: Object.freeze(['x10', 'x10express', 'tx16s']),
    gx12: Object.freeze(['gx12']),
    pocket: Object.freeze(['pocket']),
    tx16smk3: Object.freeze(['tx16smk3']),
    tx15: Object.freeze(['tx15']),
    t15: Object.freeze(['t15', 't15pro', 't15h7']),
    boxer: Object.freeze(['boxer']),
};

// 6-position elements are no switchConfig entries
export const EDGETX_SWITCH_TYPES = Object.freeze({ '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' });

export function acceptedSwitchTypes(element) {
    if (!element) return [];
    if (Array.isArray(element.edgetxTypes)) return element.edgetxTypes.slice();
    return EDGETX_SWITCH_TYPES[element.type] ? [EDGETX_SWITCH_TYPES[element.type]] : [];
}

// Values a switch sends (mixer.cpp:335-345, 447-457). A 3POS module where the template has a 2-position switch sends 0 =
// 1500 us in the middle, which is the edge of the "Down" range.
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

// blocked, no write: a board the model is not made for, a used switch that would send values the model does not expect, or a
// push button for a mode that needs a switch that stays (latchSwitches): letting go of it would switch back.
// needsConfirm: any other difference on a used switch. 6POS elements are not checked.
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
//   'list'  (colour radios): EdgeTX adds every new model<digits>.yml to its model list (storage/modelslist.cpp:1083-1127)
//   'slots' (B&W radios): slot k is shown as number k+1 (gui/128x64/model_select.cpp:271)
export function modelPlacement(storage, modelPath) {
    const file = String(modelPath || '').slice(String(modelPath || '').lastIndexOf('/') + 1);
    if (storage === 'slots') {
        const m = /^model([0-9]{2})\.yml$/i.exec(file);
        return { storage, file, position: m ? Number(m[1]) + 1 : null };
    }
    return { storage: 'list', file, position: null };
}

'use strict';

// Transmitters the pilot adds: a saved one becomes a template and a profile like the built-in ones
// (registerCustomRadios()), without presets.
//
// Stored per radio:
//   id        never reused: it is the key of the radio's models in the other stores
//   elements  name: for a switch read from radio.yml its EdgeTX name, which the model file uses; type 'latching': a
//             2-position switch to EdgeTX; source: the key in radio.yml, null = placed by hand
//   core      ARM is always set, STAB and RTH may be null
//   edgetx    null = no radio.yml: only the flight controller is written. family: the schema the pilot chose for a board
//             whose own is not checked

import { BOX, LATCH_REQUIRED } from './modes.js';
import { TEMPLATES, SIX_EDGES, isSwitch, isLatching } from './templates.js';
import { PROFILES, STAB_MODES } from './profiles.js';
import { TEMPLATE_RADIO_BOARDS, parseRadioYaml } from './radioSd.js';
import { EDGETX_BOARDS, modelBoard, invalidNameChars } from './edgetxModel.js';
import { radioForBoard, setCustomRadioRows } from './radios.js';
import { KNOB_FORBIDDEN_MODES, isKnob } from './knobs.js';
import { edgetxMultiposValues, positionRanges } from './ranges.js';
import { parseEdgetxYaml, isMap } from './edgetxRead.js';
import { isObject, clamp01, deepFreeze, normalizeName, nameKey } from './util.js';

export const CUSTOM_RADIO_STORE_KEY = 'radioWizardCustomRadios';
// The radio being made or edited, so it survives leaving the tab: { draft, savedId } (js/radioWizardRadio.js)
export const CUSTOM_RADIO_DRAFT_STORE_KEY = 'radioWizardCustomRadioDraft';
const CUSTOM_RADIO_ID_PREFIX = 'own-';
const CUSTOM_RADIO_FORMAT = 1;
export const RADIO_NAME_MAX = 32;
// Names become channel names (EDGETX_BOARDS channelNameMax)
const ELEMENT_NAME_MAX = 6;

export const ELEMENT_TYPES = Object.freeze(['2pos', '3pos', 'momentary', 'latching', 'pot', 'slider', '6pos']);
export const ELEMENT_FACES = Object.freeze(['front', 'top']);
export const CORE_ROLES = Object.freeze(['ARM', 'STAB', 'RTH']);
// EDGETX_BOARDS keys for a board whose schema is not checked: colour radios and 128x64 radios
export const SCHEMA_FAMILIES = Object.freeze(['x10', 'pocket']);
// Gives the model name length of a radio without radio.yml, which gets no file
const NO_FILE_BOARD = 'x10';

const POSITIONS = Object.freeze({
    '2pos': Object.freeze(['Up', 'Down']),
    latching: Object.freeze(['Up', 'Down']),
    '3pos': Object.freeze(['Up', 'Mid', 'Down']),
    momentary: Object.freeze(['Released', 'Pressed']),
    '6pos': Object.freeze(['1', '2', '3', '4', '5', '6']),
});
// Types of radio.yml, switchConfig in capitals, potsConfig in lower case
const EDGETX_TYPES = Object.freeze({
    '2POS': Object.freeze(['2pos', 'latching']),
    '3POS': Object.freeze(['3pos']),
    TOGGLE: Object.freeze(['momentary']),
    with_detent: Object.freeze(['pot']),
    without_detent: Object.freeze(['pot']),
    pot: Object.freeze(['pot']),
    pot_center: Object.freeze(['pot']),
    slider: Object.freeze(['slider']),
    multipos_switch: Object.freeze(['6pos']),
    multipos: Object.freeze(['6pos']),
});
const TRIM_LAYOUT = Object.freeze({
    T1: Object.freeze({ face: 'front', side: 'left', x: 0.24, y: 0.86, orient: 'h' }),
    T2: Object.freeze({ face: 'front', side: 'left', x: 0.08, y: 0.62, orient: 'v' }),
    T3: Object.freeze({ face: 'front', side: 'right', x: 0.92, y: 0.62, orient: 'v' }),
    T4: Object.freeze({ face: 'front', side: 'right', x: 0.76, y: 0.86, orient: 'h' }),
});
const ASPECT = 0.67;
const SLIDER_LEN = 0.28;

export function isCustomRadioId(id) {
    return typeof id === 'string' && new RegExp(`^${CUSTOM_RADIO_ID_PREFIX}[a-z0-9]+$`).test(id);
}

export function isCustomRadio(id) {
    return isCustomRadioId(id) && Boolean(TEMPLATES[id]) && TEMPLATES[id].custom === true;
}

export function allowedTypes(element) {
    return element && element.edgetxType && EDGETX_TYPES[element.edgetxType] ? EDGETX_TYPES[element.edgetxType].slice() : ELEMENT_TYPES.slice();
}

export const isSwitchType = (type) => Boolean(POSITIONS[type]);

// Texts: auxiliaryRadioWizardName_<code>. edgetxChars: the name goes into a radio file as it is, so it may hold only
// characters EdgeTX keeps.
export const NAME_PROBLEMS = Object.freeze(['EMPTY', 'TOO_LONG', 'CHARS']);
export function nameProblem(name, max, edgetxChars = true) {
    if (!name) return { code: 'EMPTY', params: [] };
    if (name.length > max) return { code: 'TOO_LONG', params: [String(max)] };
    const chars = edgetxChars ? invalidNameChars(name) : [];
    if (chars.length) return { code: 'CHARS', params: [chars.join(' ')] };
    return null;
}

export function elementNameProblem(raw, others = []) {
    const name = String(raw ?? '').trim();
    const problem = nameProblem(name, ELEMENT_NAME_MAX);
    if (problem) return problem;
    if (others.includes(name) || Object.hasOwn(TRIM_LAYOUT, name)) return { code: 'TAKEN', params: [name] };
    return null;
}

function normalizeElement(raw) {
    if (!isObject(raw) || !ELEMENT_TYPES.includes(raw.type) || !ELEMENT_FACES.includes(raw.face)) return null;
    if (![raw.x, raw.y].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const source = typeof raw.source === 'string' && raw.source ? raw.source : null;
    const edgetxType = source && typeof raw.edgetxType === 'string' && EDGETX_TYPES[raw.edgetxType] ? raw.edgetxType : null;
    const element = { name, type: raw.type, face: raw.face, x: clamp01(raw.x), y: clamp01(raw.y), source, edgetxType };
    if (!allowedTypes(element).includes(element.type)) return null;
    return element;
}

export function normalizeElements(list) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach((raw) => {
        const element = normalizeElement(raw);
        if (element && !elementNameProblem(element.name, out.map((e) => e.name))) out.push(element);
    });
    return out;
}

// withFile: the radio has a radio.yml. A switch that is not in it is not verified: the model file must not name it.
function inventoryElement(e, withFile) {
    const out = { name: e.name };
    if (e.type === 'pot' || e.type === 'slider') {
        out.type = e.type;
        if (e.source) out.edgetxSource = e.source;
        return out;
    }
    out.type = e.type === 'latching' ? '2pos' : e.type;
    out.positions = POSITIONS[e.type];
    if (e.type === '6pos') {
        Object.assign(out, { holds: true, edgetxValues: edgetxMultiposValues(6), edges: SIX_EDGES });
        if (e.source) out.edgetxSource = e.source;
    }
    if (withFile && !e.source) {
        out.verified = false;
        out.verifyNote = 'not in the radio.yml read from this radio';
    }
    return out;
}

function layoutElement(e) {
    const out = { face: e.face, side: e.x < 0.5 ? 'left' : 'right', x: e.x, y: e.y };
    if (e.type === 'slider') Object.assign(out, { orient: 'v', len: SLIDER_LEN });
    if (e.type === 'latching') out.form = 'button';
    return out;
}

// checked: the board has an EDGETX_BOARDS entry or belongs to a built-in template. Otherwise family is a proposal the
// pilot confirms, from the radio list; null = nothing known.
export function boardSchema(board) {
    const b = String(board ?? '').trim().toLowerCase();
    if (!b) return null;
    if (EDGETX_BOARDS[b]) return { modelBoard: b, checked: true, family: null };
    // The schema of a generated template (rowTemplates.js) is not checked either
    const builtin = Object.keys(TEMPLATE_RADIO_BOARDS).find((id) => !isCustomRadioId(id) && !(TEMPLATES[id] && TEMPLATES[id].generated)
        && TEMPLATE_RADIO_BOARDS[id].includes(b));
    if (builtin) return { modelBoard: modelBoard(TEMPLATES[builtin], b), checked: true, family: null };
    const row = radioForBoard(b);
    let family = null;
    if (row && row.family === 'x10') family = 'x10';
    else if (row && row.family === '128x64') family = 'pocket';
    else if (row) family = row.color ? 'x10' : 'pocket';
    return { modelBoard: null, checked: false, family };
}

export function edgetxModelBoard(edgetx) {
    if (!edgetx) return null;
    const schema = boardSchema(edgetx.board);
    if (!schema) return null;
    if (schema.checked) return schema.modelBoard;
    return SCHEMA_FAMILIES.includes(edgetx.family) ? edgetx.family : null;
}

export function normalizeEdgetx(raw) {
    if (!isObject(raw) || typeof raw.board !== 'string' || !raw.board.trim()) return null;
    return {
        board: raw.board.trim().toLowerCase(),
        semver: typeof raw.semver === 'string' ? raw.semver : null,
        family: SCHEMA_FAMILIES.includes(raw.family) ? raw.family : null,
    };
}

// A switch is named by its key, which EdgeTX writes and the radio prints; a pot by its "name", else by its key. Types
// that are not in EDGETX_TYPES (GLOBAL of the GX12, none, axis) are left out.
export function importRadioYaml(text) {
    const radio = parseRadioYaml(text);
    if (!radio.ok) return { ok: false, code: 'UNREADABLE' };
    if (!radio.board) return { ok: false, code: 'NO_BOARD' };
    const elements = [];
    const taken = [];
    const add = (name, type, source, edgetxType) => {
        const shown = elementNameProblem(name, taken) ? source : name;
        if (elementNameProblem(shown, taken)) return;
        taken.push(shown);
        elements.push({ name: shown, type, source, edgetxType });
    };
    Object.entries(radio.switches).forEach(([key, sw]) => {
        const types = EDGETX_TYPES[sw.type];
        if (types && ['2POS', '3POS', 'TOGGLE'].includes(sw.type)) add(key, types[0], key, sw.type);
    });
    let pots = null;
    try {
        const root = parseEdgetxYaml(text);
        pots = root.get('potsConfig');
    } catch {
        pots = null;   // the switches are read; pots of a file the strict reader refuses are left out
    }
    if (isMap(pots)) {
        pots.forEach((node, key) => {
            if (!isMap(node)) return;
            const type = String(node.get('type') || '').toLowerCase();
            const name = typeof node.get('name') === 'string' ? node.get('name').trim() : '';
            if (EDGETX_TYPES[type] && !['2POS', '3POS', 'TOGGLE'].includes(type)) add(name || key, EDGETX_TYPES[type][0], key, type);
        });
    }
    return { ok: true, board: radio.board.toLowerCase(), semver: radio.semver, elements };
}

const ROLE_MODES = Object.freeze({ ARM: [BOX.ARM], STAB: [BOX.ANGLE, BOX.MANUAL], RTH: [BOX.NAV_RTH] });

// ARM is proposed on a latching switch only; on an element with steps it is the pilot's own choice in the assignment. RTH
// needs a latching switch too: a 6-position element holds its position, but the arm lock has no EdgeTX position for it.
export function coreCandidate(role, element) {
    if (!element || !ROLE_MODES[role]) return false;
    if (role === 'ARM') return isLatching(element);
    if (isKnob(element)) return ROLE_MODES[role].every((id) => !KNOB_FORBIDDEN_MODES.includes(id));
    if (!isSwitch(element)) return false;
    if (role === 'STAB') return element.type === '3pos';
    return ROLE_MODES[role].every((id) => !LATCH_REQUIRED.includes(id)) || isLatching(element);
}

const byName = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });

export function coreCandidates(role, elements) {
    return elements.filter((e) => coreCandidate(role, inventoryElement(e, false))).sort(byName).map((e) => e.name);
}

// The pilot's choices where they still fit, the rest proposed, each element once; a role without a candidate stays null
export function effectiveCore(elements, chosen = {}) {
    const out = { ARM: null, STAB: null, RTH: null };
    const taken = new Set();
    const set = (role, name) => { out[role] = name; taken.add(name); };
    CORE_ROLES.forEach((role) => {
        const name = chosen && chosen[role];
        if (typeof name === 'string' && !taken.has(name) && coreCandidates(role, elements).includes(name)) set(role, name);
    });
    const typeOf = (name) => elements.find((e) => e.name === name).type;
    const pick = (role, types) => {
        if (out[role]) return;
        const found = coreCandidates(role, elements).find((name) => !taken.has(name) && (!types || types.includes(typeOf(name))));
        if (found) set(role, found);
    };
    pick('ARM', ['2pos']);
    pick('ARM', ['3pos']);
    pick('ARM', null);
    pick('STAB', null);
    pick('RTH', ['3pos']);
    pick('RTH', null);
    return out;
}

// Only a radio without a switch for ARM cannot be saved. Without one for stabilisation or RTH the pilot puts these modes
// elsewhere, and validate.js warns (NO_STAB, NO_RTH).
export function coreProblems(elements, chosen = {}) {
    return effectiveCore(elements, chosen).ARM ? [] : [{ code: 'NO_ARM', params: [] }];
}

export function customRadioTemplate(entry) {
    const withFile = Boolean(entry.edgetx);
    const fileBoard = edgetxModelBoard(entry.edgetx);
    const schema = withFile ? boardSchema(entry.edgetx.board) : null;
    const layout = { aspect: ASPECT, elements: { ...TRIM_LAYOUT } };
    entry.elements.forEach((e) => { layout.elements[e.name] = layoutElement(e); });
    return deepFreeze({
        id: entry.id,
        name: entry.name,
        custom: true,
        edgetxBoard: fileBoard || NO_FILE_BOARD,
        edgetxRadioBoard: withFile ? entry.edgetx.board : null,
        noModelFile: !withFile || !fileBoard,
        schemaUnchecked: Boolean(schema && !schema.checked),
        inventory: entry.elements.map((e) => inventoryElement(e, withFile))
            .concat(Object.keys(TRIM_LAYOUT).map((name) => ({ name, type: 'trim' }))),
        layout,
    });
}

// ARM and RTH on the last position (Down) as on the built-in transmitters
export function customRadioProfile(entry) {
    const core = effectiveCore(entry.elements, entry.core);
    const last = (name) => POSITIONS[entry.elements.find((e) => e.name === name).type].length - 1;
    return deepFreeze({
        core: {
            ARM: { sw: core.ARM, pos: last(core.ARM) },
            RTH: core.RTH ? { sw: core.RTH, pos: last(core.RTH) } : null,
            STAB: core.STAB ? { sw: core.STAB, modes: STAB_MODES } : null,
        },
        stages: { none: {} },
    });
}

function normalizeRadio(raw) {
    if (!isObject(raw) || !isCustomRadioId(raw.id) || typeof raw.name !== 'string') return null;
    if (raw.formatVersion !== undefined && raw.formatVersion !== CUSTOM_RADIO_FORMAT) return null;
    const name = normalizeName(raw.name.slice(0, RADIO_NAME_MAX));
    if (!name) return null;
    const elements = normalizeElements(raw.elements);
    const chosen = isObject(raw.core) ? raw.core : {};
    if (coreProblems(elements, chosen).length) return null;
    const edgetx = raw.edgetx === null || raw.edgetx === undefined ? null : normalizeEdgetx(raw.edgetx);
    if (raw.edgetx && !edgetx) return null;
    return { formatVersion: CUSTOM_RADIO_FORMAT, id: raw.id, name, elements, core: effectiveCore(elements, chosen), edgetx };
}

export function normalizeCustomRadios(stored) {
    const out = [];
    (Array.isArray(stored) ? stored : []).forEach((raw) => {
        const radio = normalizeRadio(raw);
        if (radio && !out.some((r) => r.id === radio.id || nameKey(r.name) === nameKey(radio.name))) out.push(radio);
    });
    return out;
}

// Entries of a newer format stay in the store untouched
export function customRadioStoreValue(radios, stored) {
    const newer = (Array.isArray(stored) ? stored : []).filter((raw) => isObject(raw) && typeof raw.formatVersion === 'number' && raw.formatVersion > CUSTOM_RADIO_FORMAT);
    return radios.map((r) => structuredClone(r)).concat(newer);
}

export function moveRadioElement(radios, id, name, place) {
    const radio = radios.find((r) => r.id === id);
    const element = radio && radio.elements.find((e) => e.name === name);
    if (!element || !isObject(place) || !ELEMENT_FACES.includes(place.face)) return radios;
    if (![place.x, place.y].every((v) => typeof v === 'number' && Number.isFinite(v))) return radios;
    const moved = { ...element, face: place.face, x: clamp01(place.x), y: clamp01(place.y) };
    return radios.map((r) => (r === radio ? { ...r, elements: r.elements.map((e) => (e === element ? moved : e)) } : r));
}

export function findRadio(radios, name) {
    return radios.find((r) => nameKey(r.name) === nameKey(name)) || null;
}

// The name stays in the Configurator: any characters
export function radioNameProblem(raw) {
    return nameProblem(normalizeName(raw), RADIO_NAME_MAX, false);
}

export function newRadioId(radios, now = Date.now()) {
    let n = Math.max(0, Math.trunc(now));
    while (radios.some((r) => r.id === `${CUSTOM_RADIO_ID_PREFIX}${n.toString(36)}`)) n++;
    return `${CUSTOM_RADIO_ID_PREFIX}${n.toString(36)}`;
}

let registered = [];

// Call before the stores of the wizard are read: they keep only what belongs to a template
export function registerCustomRadios(radios) {
    registered.forEach((id) => {
        delete TEMPLATES[id];
        delete PROFILES[id];
        delete TEMPLATE_RADIO_BOARDS[id];
    });
    registered = [];
    const rows = [];
    radios.forEach((entry) => {
        if (TEMPLATES[entry.id]) return;
        TEMPLATES[entry.id] = customRadioTemplate(entry);
        PROFILES[entry.id] = customRadioProfile(entry);
        if (entry.edgetx && edgetxModelBoard(entry.edgetx)) TEMPLATE_RADIO_BOARDS[entry.id] = Object.freeze([entry.edgetx.board]);
        registered.push(entry.id);
        const variants = TEMPLATE_RADIO_BOARDS[entry.id] ? [{ board: entry.edgetx.board, label: entry.name }] : [];
        rows.push({ id: entry.id, maker: '', label: entry.name, template: entry.id, family: null, color: null, variants, switches: [], pots: [], custom: true });
    });
    setCustomRadioRows(rows);
}

// What the pilot sets up by hand on a radio without a model file, with the ranges the flight controller gets
export function transcribeRows(template, view) {
    return view.rows.filter((row) => row.channel).sort((a, b) => a.channel - b.channel).map((row) => {
        const ranges = positionRanges(template.inventory.find((e) => e.name === row.sw));
        return {
            sw: row.sw,
            channel: row.channel,
            type: row.type,
            positions: row.cells.map((cell, pos) => ({ label: cell.label, text: cell.text, start: ranges[pos].start, end: ranges[pos].end })),
        };
    });
}

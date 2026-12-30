'use strict';

// Radios of the pilot's own in the Modes & Radio Wizard: a transmitter that is not in the dropdown (radios.js),
// made by the pilot on a bare avatar. Pure: no DOM, no store, no file system; the tab (tabs/auxiliary.js) and the
// editor (js/radioWizardRadio.js) keep the state and ask before anything is overwritten, removed or discarded.
//
// A saved radio becomes a template like the built-in ones (registerCustomRadios()): its elements are the inventory
// (templates.js), its places the layout the plain body of js/radioAvatar.js genericDrawing() is drawn with, its core
// a profile (profiles.js) with the empty stage only. From then on the Custom model, the channels after the Servo
// Wizard, the arm lock and the basic functions, the ELRS checks and the SD card work on it as on the built-in
// transmitters. There are no presets for it (their switches are laid out by hand per transmitter).
//
// Store (CUSTOM_RADIO_STORE_KEY): [{ formatVersion, id, name, elements, core, edgetx }]
//   id        CUSTOM_RADIO_ID_PREFIX + letters/digits, never reused; the key of the radio's Custom models, knobs and
//             cells in the other stores, as a template id is
//   name      as the pilot named it (shown in the dropdown only)
//   elements  [{ name, type, face, x, y, source, edgetxType }]
//               name        as on the radio; for a switch read from radio.yml its EdgeTX name (the model file, the arm
//                           lock and the SD card check address the switch by it)
//               type        ELEMENT_TYPES ('latching' = latching push button, a 2-position switch to EdgeTX)
//               face, x, y  'front' or 'top' (shoulder), x / y 0..1 on that face as templates.js layout
//               source      EdgeTX name read from radio.yml (switchConfig or potsConfig key), null = placed from the
//                           element bar without one
//               edgetxType  the type radio.yml gave it (2POS, 3POS, TOGGLE, with_detent ...), null without
//   core      { ARM, STAB, RTH }: element names (ARM and STAB always set in the store, RTH may be null; see coreProblems())
//   edgetx    null = no radio.yml: the wizard writes the flight controller only and shows a table to set the radio
//             up by hand (transcribeRows()); else { board, semver, family } read from radio.yml, family = the
//             EDGETX_BOARDS entry the pilot chose for a board whose schema is not checked (boardSchema())

import { BOX, LATCH_REQUIRED } from './modes.js';
import { TEMPLATES, isSwitch, isLatching } from './templates.js';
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
export const CUSTOM_RADIO_ID_PREFIX = 'own-';
export const CUSTOM_RADIO_FORMAT = 1;
export const RADIO_NAME_MAX = 32;
// Names stand inside the switch symbol and become channel names (6 on colour radios, EDGETX_BOARDS channelNameMax)
export const ELEMENT_NAME_MAX = 6;

// Element bar: 2-position switch, 3-position switch, momentary button, latching button, pot, slider, 6-position
export const ELEMENT_TYPES = Object.freeze(['2pos', '3pos', 'momentary', 'latching', 'pot', 'slider', '6pos']);
export const ELEMENT_FACES = Object.freeze(['front', 'top']);
export const CORE_ROLES = Object.freeze(['ARM', 'STAB', 'RTH']);
// Schema families for a board whose schema is not checked: colour radios as the X10 / TX16S, 128x64 radios as the
// Pocket / Boxer (EDGETX_BOARDS keys)
export const SCHEMA_FAMILIES = Object.freeze(['x10', 'pocket']);
// Model name length of a radio without radio.yml: there is no file, the name is only the configurator's
const NO_FILE_BOARD = 'x10';

const POSITIONS = Object.freeze({
    '2pos': Object.freeze(['Up', 'Down']),
    latching: Object.freeze(['Up', 'Down']),
    '3pos': Object.freeze(['Up', 'Mid', 'Down']),
    momentary: Object.freeze(['Released', 'Pressed']),
    '6pos': Object.freeze(['1', '2', '3', '4', '5', '6']),
});
// Values and edges of a 6-position element as the Horus and Boxer 6POS (templates.js)
const SIX_EDGES = Object.freeze([900, 1100, 1325, 1500, 1675, 1900, 2100]);
// Element types that fit a radio.yml type (switchConfig and potsConfig; potsConfig spellings lower case)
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
// Sticks and trims of the bare avatar (the places of the Horus template's plain layout); names kept from the pilot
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

// A registered radio of the pilot's own
export function isCustomRadio(id) {
    return isCustomRadioId(id) && Boolean(TEMPLATES[id]) && TEMPLATES[id].custom === true;
}

// ---- elements ---------------------------------------------------------------------------------------

// Types an element may take: those that fit its radio.yml type, every type without one.
export function allowedTypes(element) {
    return element && element.edgetxType && EDGETX_TYPES[element.edgetxType] ? EDGETX_TYPES[element.edgetxType].slice() : ELEMENT_TYPES.slice();
}

export const isSwitchType = (type) => Boolean(POSITIONS[type]);

// Why a name (of a model, a radio or an element) cannot be taken, null when it can: { code, params }, text
// auxiliaryRadioWizardName_<code>. The caller hands it in as it is kept (normalizeName() or trimmed).
//   EMPTY     nothing
//   TOO_LONG  longer than max ($1 = max)
//   CHARS     characters EdgeTX does not keep ($1 = those characters); checked only with edgetxChars, for a name that
//             goes into a radio file exactly as it is
export const NAME_PROBLEMS = Object.freeze(['EMPTY', 'TOO_LONG', 'CHARS']);
export function nameProblem(name, max, edgetxChars = true) {
    if (!name) return { code: 'EMPTY', params: [] };
    if (name.length > max) return { code: 'TOO_LONG', params: [String(max)] };
    const chars = edgetxChars ? invalidNameChars(name) : [];
    if (chars.length) return { code: 'CHARS', params: [chars.join(' ')] };
    return null;
}

// Why an element name cannot be taken, null when it can: { code, params }, nameProblem() or TAKEN (another element or
// a trim, text auxiliaryRadioWizardRadioElement_TAKEN). others: names of the other elements.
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

// Elements of a store or a draft: broken ones and second ones of a name left out.
export function normalizeElements(list) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach((raw) => {
        const element = normalizeElement(raw);
        if (element && !elementNameProblem(element.name, out.map((e) => e.name))) out.push(element);
    });
    return out;
}

// Template inventory element. withFile: the radio has a radio.yml; a switch the pilot placed without one is then
// not verified (it is no source the model file may name; js/radioSetup/validate.js, edgetxModel.js).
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

// ---- EdgeTX board -------------------------------------------------------------------------------------

// Schema of the model file for a board of radio.yml: { modelBoard, checked, family }.
//   checked true:  the board has an EDGETX_BOARDS entry or belongs to a built-in template (TEMPLATE_RADIO_BOARDS),
//                  modelBoard is that entry
//   checked false: modelBoard null, family: proposal for the pilot's choice (SCHEMA_FAMILIES) from the dropdown row of
//                  the board (its schema family, else its screen), null = nothing known, the pilot chooses
// null for no board.
export function boardSchema(board) {
    const b = String(board ?? '').trim().toLowerCase();
    if (!b) return null;
    if (EDGETX_BOARDS[b]) return { modelBoard: b, checked: true, family: null };
    // Not the templates made for rows without one (rowTemplates.js): their boards are no more checked than before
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

// EDGETX_BOARDS key the model file of a radio is made for: the checked one of its board, else the family the pilot
// chose; null = none (no family chosen yet).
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

// radio.yml -> { ok: true, board, semver, elements: [{ name, type, source, edgetxType }] } in the order of the file,
// switches first, or { ok: false, code } (UNREADABLE: no YAML, NO_BOARD: no board named).
//   switchConfig: every switch that is not NONE, named by its key (the name EdgeTX writes and the radio prints);
//                 2POS a 2-position switch (the pilot may make it a latching button), 3POS, TOGGLE a momentary button.
//                 Other types (GX12 GLOBAL) are left out.
//   potsConfig:   with_detent / without_detent pots, slider, multipos_switch 6-position elements; named by their
//                 "name" if they have one, else by the key, which stays their source. Other types (none, axis) left out.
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

// ---- core ------------------------------------------------------------------------------------------

const ROLE_MODES = Object.freeze({ ARM: [BOX.ARM], STAB: [BOX.ANGLE, BOX.MANUAL], RTH: [BOX.NAV_RTH] });

// May the element (inventory element) carry the role? The rules of the wizard, where they are:
//   knobs.js KNOB_FORBIDDEN_MODES  RTH, MANUAL, FAILSAFE never on a pot or slider
//   ARM                             proposed on a latching 2- or 3-position switch only; an element with steps is the
//                                   pilot's own choice in the assignment
//   validate.js STAB_NOT_3POS       the stabilisation switch has three positions
//   modes.js LATCH_REQUIRED         RTH on a switch that holds its position; a 6-position element would hold, but the
//                                   arm lock and the basic functions have no EdgeTX position for it, so latching only
export function coreCandidate(role, element) {
    if (!element || !ROLE_MODES[role]) return false;
    if (role === 'ARM') return isLatching(element);
    if (isKnob(element)) return ROLE_MODES[role].every((id) => !KNOB_FORBIDDEN_MODES.includes(id));
    if (!isSwitch(element)) return false;
    if (role === 'STAB') return element.type === '3pos';
    return ROLE_MODES[role].every((id) => !LATCH_REQUIRED.includes(id)) || isLatching(element);
}

const byName = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });

// Elements that may carry a role, by name.
export function coreCandidates(role, elements) {
    return elements.filter((e) => coreCandidate(role, inventoryElement(e, false))).sort(byName).map((e) => e.name);
}

// The core of a set of elements: the pilot's choices (chosen) where they still fit, the rest proposed, each element
// once. Proposal: ARM the first latching 2-position switch, else a 3-position one, else a latching push button;
// stabilisation and RTH each a 3-position switch, RTH else another latching switch. "First" = by name. A role without
// a candidate stays null.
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

// Why the core cannot be saved: [{ code, params }], text auxiliaryRadioWizardRadioCore_<code>; NO_ARM: no latching
// switch for ARM at all, NO_STAB: no element left for stabilisation. RTH is optional as everywhere else (the core is only
// a proposal); a radio without an RTH element gets RTH null and validate.js NO_RTH warns.
const REQUIRED_ROLES = Object.freeze(['ARM', 'STAB']);
export function coreProblems(elements, chosen = {}) {
    const core = effectiveCore(elements, chosen);
    return REQUIRED_ROLES.filter((role) => !core[role]).map((role) => ({ code: `NO_${role}`, params: [] }));
}

// ---- template ----------------------------------------------------------------------------------------

// Template of a radio (store entry or draft with id, name, elements, edgetx); the core is not part of it.
export function customRadioTemplate(entry) {
    const withFile = Boolean(entry.edgetx);
    const fileBoard = edgetxModelBoard(entry.edgetx);
    const schema = withFile ? boardSchema(entry.edgetx.board) : null;
    const layout = { aspect: ASPECT, elements: { ...TRIM_LAYOUT } };
    entry.elements.forEach((e) => { layout.elements[e.name] = layoutElement(e); });
    return deepFreeze({
        formatVersion: 1,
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
        sources: { inventory: 'The pilot\'s own radio', layout: 'Placed by the pilot' },
    });
}

// Profile of a radio with ARM and stabilisation in its core (effectiveCore()): ARM and RTH on the last position (Down) as
// on the built-in transmitters, the stabilisation switch Up ANGLE / Mid ACRO / Down MANUAL; only the empty stage. No
// element left for RTH (a generated row template, rowTemplates.js): RTH null, the proposal leaves it out as for an FC
// without NAV RTH (profiles.js platformProfile()), and validate.js NO_RTH warns.
export function customRadioProfile(entry) {
    const core = effectiveCore(entry.elements, entry.core);
    const last = (name) => POSITIONS[entry.elements.find((e) => e.name === name).type].length - 1;
    return deepFreeze({
        core: {
            ARM: { sw: core.ARM, pos: last(core.ARM) },
            RTH: core.RTH ? { sw: core.RTH, pos: last(core.RTH) } : null,
            STAB: { sw: core.STAB, modes: STAB_MODES },
        },
        stages: { none: {} },
        explain: '',
    });
}

// ---- store -------------------------------------------------------------------------------------------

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

// Radios of the store, in the stored order. Broken entries, an id or a name that is already there (case, white space)
// and entries of a newer format are left out (customRadioStoreValue() keeps the latter).
export function normalizeCustomRadios(stored) {
    const out = [];
    (Array.isArray(stored) ? stored : []).forEach((raw) => {
        const radio = normalizeRadio(raw);
        if (radio && !out.some((r) => r.id === radio.id || nameKey(r.name) === nameKey(radio.name))) out.push(radio);
    });
    return out;
}

// What goes into the store: the radios, then what the store holds of a newer format, untouched.
export function customRadioStoreValue(radios, stored) {
    const newer = (Array.isArray(stored) ? stored : []).filter((raw) => isObject(raw) && typeof raw.formatVersion === 'number' && raw.formatVersion > CUSTOM_RADIO_FORMAT);
    return radios.map((r) => structuredClone(r)).concat(newer);
}

// The radios with one element of one of them at another place: place { face, x, y } (x / y 0..1 on that face, kept on
// it), from the mode "Edit Physical Switch Positions" of the wizard (js/radioAvatarPositions.js dragPlace()). The same
// face / x / y the editor sets (js/radioWizardRadio.js moveElement()), so the editor and the model file carry it. An
// unknown radio or element or an invalid place: the list as it is.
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

// Why a radio name cannot be saved, null when it can (nameProblem()). It stays in the Configurator: any characters.
export function radioNameProblem(raw) {
    return nameProblem(normalizeName(raw), RADIO_NAME_MAX, false);
}

// A new id: prefix + now in base 36, counted up while it is taken.
export function newRadioId(radios, now = Date.now()) {
    let n = Math.max(0, Math.trunc(now));
    while (radios.some((r) => r.id === `${CUSTOM_RADIO_ID_PREFIX}${n.toString(36)}`)) n++;
    return `${CUSTOM_RADIO_ID_PREFIX}${n.toString(36)}`;
}

// ---- registry ----------------------------------------------------------------------------------------

let registered = [];

// Makes the radios templates of the wizard: TEMPLATES, PROFILES, TEMPLATE_RADIO_BOARDS (radio.yml board) and a row
// of radioById() each; those registered before are removed first. Call before the stores of the wizard are read
// (they keep only what belongs to a template).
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

// ---- radio without radio.yml -------------------------------------------------------------------------

// What the pilot sets up on the radio by hand when there is no model file: per switch with a channel (by channel) its
// channel, type and positions, each with the modes on it and the range of the channel that position must send into
// (positionRanges(), the ranges the flight controller gets).
//   view: buildWizardView() / assignmentModel().view of that radio
// Returns [{ sw, channel, type, positions: [{ label, text, start, end }] }].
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

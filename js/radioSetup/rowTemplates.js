'use strict';

// Templates generated for the rows of radios.js that have none of their own, made like a radio of the pilot's own
// (customRadioTemplate()): without presets and for the schema family of the board, which is not checked.
//
// A switch keeps its EdgeTX name, which the model file, the arm lock and the SD card check use; a pot takes the name the
// drawing prints. Function buttons are drawn but cannot be assigned: their model file block belongs to a checked schema.
// A variant (variantOf) keeps the hand-made template of the other row with its own switches, without the presets, which
// are laid out for the switches the radio is delivered with. Ethos rows get no EdgeTX model file.

import { TEMPLATES, POS_3 } from './templates.js';
import { PROFILES } from './profiles.js';
import { TEMPLATE_RADIO_BOARDS, compareRadioWithTemplate } from './radioSd.js';
import { RADIOS, ETHOS_RADIOS, radioTemplateId, setGeneratedTemplateIds } from './radios.js';
import { knobSource } from './knobs.js';
import { PRESET_DEFS } from './presets.js';
import { isCustomRadioId, customRadioTemplate, customRadioProfile, boardSchema, elementNameProblem, normalizeElements } from './customRadios.js';
import { radioDrawing } from './drawings/index.js';
import { deepFreeze } from './util.js';

const ROW_TYPES = Object.freeze({
    '2POS': ['2pos', '2POS'],
    '3POS': ['3pos', '3POS'],
    TOGGLE: ['momentary', 'TOGGLE'],
    POT: ['pot', 'pot'],
    POT_CENTER: ['pot', 'pot_center'],
    SLIDER: ['slider', 'slider'],
    MULTIPOS: ['6pos', 'multipos_switch'],
});
const SWITCH_ROW_TYPES = Object.freeze(['2POS', '3POS', 'TOGGLE']);

// Rows on the upper front for elements without a place: PER_ROW per row from the left, 0..1 of the front face
const ROW_PLACES = Object.freeze({ perRow: 6, x0: 0.14, dx: 0.144, y0: 0.08, dy: 0.14 });

function rowPlace(index) {
    const { perRow, x0, dx, y0, dy } = ROW_PLACES;
    return { face: 'front', x: x0 + (index % perRow) * dx, y: y0 + Math.floor(index / perRow) * dy };
}

function rowElements(row, drawing = radioDrawing(row.id)) {
    const controls = (drawing && drawing.controls) || {};
    const out = [];
    row.switches.concat(row.pots).forEach((entry) => {
        const [key, rowType] = entry.split(':');
        const types = ROW_TYPES[rowType];
        if (!types) return;   // FS function buttons
        const label = controls[key] && controls[key].label;
        const taken = out.map((e) => e.name);
        const name = !SWITCH_ROW_TYPES.includes(rowType) && label && !elementNameProblem(label, taken) ? label : key;
        out.push({ name, type: types[0], ...rowPlace(out.length), source: key, edgetxType: types[1] });
    });
    return normalizeElements(out);
}

function rowEntry(row, drawing) {
    const board = row.variants[0].board;
    const schema = boardSchema(board);
    return {
        id: row.id,
        name: row.label,
        elements: rowElements(row, drawing),
        core: {},
        edgetx: { board, semver: null, family: schema && !schema.checked ? schema.family : null },
    };
}

function rowFunctionButtons(row) {
    return row.switches.map((entry) => entry.split(':')).filter(([, type]) => type === 'FS').map(([key]) => key);
}

function rowTemplate(row, drawing = radioDrawing(row.id)) {
    if (!row.variants.length) return null;
    return generatedTemplate(row, rowEntry(row, drawing));
}

function variantTemplate(row) {
    const base = row && row.variantOf ? TEMPLATES[radioTemplateId(row.variantOf)] : null;
    if (!base) return null;
    const types = Object.fromEntries(row.switches.map((entry) => entry.split(':')));
    return deepFreeze({
        ...base,
        id: row.id,
        name: row.label,
        custom: true,
        generated: true,
        inventory: base.inventory.map((e) => {
            if (types[e.name] === '3POS') return { name: e.name, type: '3pos', positions: POS_3 };
            const source = knobSource(base, e);
            return source ? { ...e, edgetxSource: source } : e;
        }),
    });
}

// Of several templates for one board (variantOf) the one whose switches fit the types in radio.yml best, in doubt the radio
// as delivered
export function templateForCard(radio) {
    const board = String((radio && radio.board) || '').toLowerCase();
    const fits = Object.keys(TEMPLATES).filter((id) => (TEMPLATE_RADIO_BOARDS[id] || []).includes(board) && !isCustomRadioId(id));
    if (fits.length < 2) return fits[0] || null;
    const rank = (id) => {
        const { findings, mismatches } = compareRadioWithTemplate(TEMPLATES[id], radio, { usedSwitches: TEMPLATES[id].inventory.map((e) => e.name) });
        return 1000 * findings.filter((f) => f.level === 'error').length + mismatches.length;
    };
    return fits.map((id) => [id, rank(id)]).sort((a, b) => a[1] - b[1])[0][0];
}

// With layoutOf the presets rest on the profile of that template; a Custom model keeps the proposal every row has
function rowProfile(row) {
    const own = customRadioProfile({ elements: rowElements(row), core: {} });
    return row.layoutOf ? deepFreeze({ ...own, presets: PROFILES[row.layoutOf] }) : own;
}

export function ethosTemplate(row, drawing = radioDrawing(row.id)) {
    if (!row || row.system !== 'ethos') return null;
    const entry = { id: row.id, name: row.label, elements: rowElements(row, drawing), core: {}, edgetx: null };
    return generatedTemplate(row, entry, { ethos: true });
}

function generatedTemplate(row, entry, extra = {}) {
    return deepFreeze({
        ...customRadioTemplate(entry),
        generated: true,
        ...extra,
        shownButtons: rowFunctionButtons(row),
    });
}

let registered = [];

// Call before registerCustomRadios() and before the stores of the wizard are read: they keep only what belongs to a template
export function registerRowTemplates() {
    unregisterRowTemplates();
    RADIOS.concat(ETHOS_RADIOS).forEach((row) => {
        if (row.template || TEMPLATES[row.id]) return;
        const template = row.system === 'ethos' ? ethosTemplate(row) : variantTemplate(row) || rowTemplate(row);
        if (!template) return;
        TEMPLATES[row.id] = template;
        PROFILES[row.id] = row.variantOf ? deepFreeze({ core: PROFILES[radioTemplateId(row.variantOf)].core, stages: { none: {} } })
            : rowProfile(row);
        if (row.variants.length) TEMPLATE_RADIO_BOARDS[row.id] = Object.freeze(row.variants.map((v) => v.board));
        registered.push(row.id);
    });
    setGeneratedTemplateIds(registered);
    return registered.slice();
}

export function unregisterRowTemplates() {
    registered.forEach((id) => {
        delete TEMPLATES[id];
        delete PROFILES[id];
        delete TEMPLATE_RADIO_BOARDS[id];
    });
    registered = [];
    setGeneratedTemplateIds([]);
}

export function templateWithoutPresets(id) {
    return Boolean(id && TEMPLATES[id] && !PRESET_DEFS[id]);
}

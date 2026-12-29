'use strict';

// Templates the Modes & Radio Wizard makes itself for the rows of the dropdown (radios.js) that have no template of
// their own (column template null), so that every transmitter of the list gets the avatar, the Model dropdown with the
// Custom model and saved Custom models, the model file and Load like the hand-made templates. Pure apart from the
// registry below; no DOM, no store.
//
// A row becomes a template as a radio of the pilot's own does (customRadios.js customRadioTemplate()):
//   elements   the row's switches and pots with their EdgeTX names as source (radios.js: the keys of switch_config.py
//              and pot_config.py, which are also the keys of RADIO/radio.yml); 2POS -> '2pos', 3POS -> '3pos',
//              TOGGLE -> 'momentary', POT / POT_CENTER -> 'pot', SLIDER -> 'slider', MULTIPOS -> '6pos'. A pot, slider
//              or 6-position element is named as the drawing prints it (label, e.g. S1 for P1), else by its EdgeTX
//              name; a switch always by its EdgeTX name (the model file, the arm lock and the SD card check address
//              it by it). Function buttons (SWn:FS) are no elements: their model file block (customSwitches) belongs
//              to a checked board schema, which none of these rows has (boardSchema() checked false for every one).
//              They are drawn all the same, as the drawing places them, but cannot be assigned (shownButtons, the
//              avatar says so: js/radioAvatar.js buildAvatarModel()).
//   places     where the drawing of the row (drawings/) shows the control the avatar draws it; an element the drawing
//              has no place for, and every element of a row without a drawing, stands in rows on the upper front
//              (layout of the template, ROW_PLACES), for the pilot to move it to its place in the mode "Edit Physical
//              Switch Positions" (js/radioAvatar.js, js/radioAvatarPositions.js).
//   edgetx     the board of the row's first variant; its schema is checked only through a hand-made template, so the
//              file is written for the family boardSchema() proposes (x10 or pocket) with the warning
//              SCHEMA_UNCHECKED, as for a radio of the pilot's own (js/radioWizardPanel.js edgetxExport()). The SD card
//              check accepts every variant board of the row.
//   core       the proposal of customRadios.js effectiveCore(); the profile has the empty stage only and the template
//              has no presets (custom: true). A row without a latching switch for ARM or a 3-position switch for the
//              stabilisation gets no template (rowTemplateProblems()). Without a latching switch left for RTH it gets
//              one all the same: core.RTH null, no RTH proposed, validate.js NO_RTH warns (RTH is only a warning;
//              e.g. Jumper T-Pro: SA ARM, SB stabilisation, SC / SD are push buttons).
// A row that is another one with other switches fitted (radios.js variantOf) keeps that row's hand-made template with its
// checked board schema, function buttons and core instead (variantTemplate()), also without presets: they are laid out
// for the switches the radio is delivered with.
// The Ethos rows (radios.js ETHOS_RADIOS) get such a template as well (ethosTemplate()), for the avatar, the switch table
// and the Model dropdown, but edgetx null: no model file, no board, no SD card (customRadios.js noModelFile).

import { TEMPLATES, POS_3 } from './templates.js';
import { PROFILES } from './profiles.js';
import { TEMPLATE_RADIO_BOARDS, compareRadioWithTemplate } from './radioSd.js';
import { RADIOS, ETHOS_RADIOS, radioTemplateId, setGeneratedTemplateIds } from './radios.js';
import { knobSource } from './knobs.js';
import { isCustomRadioId, customRadioTemplate, customRadioProfile, coreProblems, boardSchema, elementNameProblem, normalizeElements } from './customRadios.js';
import { radioDrawing } from './drawings/index.js';
import { deepFreeze } from './util.js';

// radios.js type -> element type and the radio.yml type it stands for (customRadios.js EDGETX_TYPES)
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
export const ROW_PLACES = Object.freeze({ perRow: 6, x0: 0.14, dx: 0.144, y0: 0.08, dy: 0.14 });

export function rowPlace(index) {
    const { perRow, x0, dx, y0, dy } = ROW_PLACES;
    return { face: 'front', x: x0 + (index % perRow) * dx, y: y0 + Math.floor(index / perRow) * dy };
}

// Elements of a row as customRadios.js keeps them ({ name, type, face, x, y, source, edgetxType }), in the order of the
// row, all in rows on the upper front. drawing: the row's drawing (names of pots as printed), null = none.
export function rowElements(row, drawing = radioDrawing(row.id)) {
    const controls = (drawing && drawing.controls) || {};
    const out = [];
    row.switches.concat(row.pots).forEach((entry) => {
        const [key, rowType] = entry.split(':');
        const types = ROW_TYPES[rowType];
        if (!types) return;   // FS function buttons, see above
        const label = controls[key] && controls[key].label;
        const taken = out.map((e) => e.name);
        const name = !SWITCH_ROW_TYPES.includes(rowType) && label && !elementNameProblem(label, taken) ? label : key;
        out.push({ name, type: types[0], ...rowPlace(out.length), source: key, edgetxType: types[1] });
    });
    return normalizeElements(out);
}

// Store-like entry of a row (customRadios.js), the core left to the proposal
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

// Roles a row cannot do without: no RTH is a warning of the model (validate.js NO_RTH), no reason against a template
const ROW_CORE_PROBLEMS = Object.freeze(['NO_ARM', 'NO_STAB']);
const rowCoreProblems = (elements) => coreProblems(elements, {}).filter((p) => ROW_CORE_PROBLEMS.includes(p.code));

// Function buttons of a row (SWn:FS), by number: their EdgeTX names
export function rowFunctionButtons(row) {
    return row.switches.map((entry) => entry.split(':')).filter(([, type]) => type === 'FS').map(([key]) => key);
}

// Why a row gets no template: [{ code, params }] of customRadios.js coreProblems() (NO_ARM, NO_STAB), [] = it gets one;
// null for a row that has a template of its own or is unknown.
export function rowTemplateProblems(id) {
    const row = RADIOS.find((r) => r.id === id);
    if (!row || row.template || !row.variants.length) return null;
    return rowCoreProblems(rowElements(row));
}

// Template of a row (the format of templates.js plus generated: true, rowPlaced: names standing in the rows of
// ROW_PLACES because the drawing has no place for them, and shownButtons: the EdgeTX names of its function buttons,
// drawn but not assignable), or null when it gets none.
export function rowTemplate(row, drawing = radioDrawing(row.id)) {
    if (!row || row.template || !row.variants.length || row.system === 'ethos') return null;
    return generatedTemplate(row, rowEntry(row, drawing), drawing, {}, 'EdgeTX hw_defs, see there');
}

// Template of a row that is another one with other switches fitted (variantOf): the other row's template with the switches
// of this one, 3-position ones; null for any other row.
export function variantTemplate(row) {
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
        sources: { ...base.sources, inventory: `The template ${base.id} with the switches of the row ${row.id} of radios.js` },
    });
}

// Which of the wizard's own templates (none of the pilot's) a card belongs to: one made for its board; of several (variantOf)
// the one whose switches fit the types of its radio.yml best: the fewest that send values the template does not have, then the
// fewest differences, then the radio as delivered. radio: parseRadioYaml(); null = no template for that board.
export function templateForCard(radio) {
    const board = String((radio && radio.board) || '').toLowerCase();
    const fits = Object.keys(TEMPLATES).filter((id) => (TEMPLATE_RADIO_BOARDS[id] || []).includes(board) && !isCustomRadioId(id));
    if (fits.length < 2) return fits[0] || null;
    const rank = (id) => {
        const { findings, mismatches } = compareRadioWithTemplate(TEMPLATES[id], radio, { usedSwitches: TEMPLATES[id].inventory.map((e) => e.name) });
        return 1000 * findings.filter((f) => f.level === 'error').length + mismatches.length;
    };
    return fits.map((id) => [id, rank(id)]).reduce((best, next) => (next[1] < best[1] ? next : best))[0];
}

// Template of an Ethos row (radios.js ETHOS_RADIOS) as rowTemplate() makes it, but without an EdgeTX model file (edgetx
// null: noModelFile; its model comes from the Ethos simulator, ethosModel.js) and with ethos: true; null for any other row.
export function ethosTemplate(row, drawing = radioDrawing(row.id)) {
    if (!row || row.system !== 'ethos') return null;
    const entry = { id: row.id, name: row.label, elements: rowElements(row, drawing), core: {}, edgetx: null };
    return generatedTemplate(row, entry, drawing, { ethos: true }, 'Ethos, see there');
}

function generatedTemplate(row, entry, drawing, extra, inventorySource) {
    if (rowCoreProblems(entry.elements).length) return null;
    const base = customRadioTemplate(entry);
    const placed = (name) => {
        const control = drawing && Object.entries(drawing.controls).find(([key, c]) => (c.label || key) === name);
        return Boolean(control && control[1].face);
    };
    return deepFreeze({
        ...base,
        generated: true,
        ...extra,
        rowPlaced: entry.elements.map((e) => e.name).filter((name) => !placed(name)),
        // drawn where the drawing has them, never assigned (see above)
        shownButtons: rowFunctionButtons(row),
        sources: {
            inventory: `The row ${row.id} of radios.js (${inventorySource}); function buttons only drawn`,
            layout: drawing ? 'The drawing of the row; elements without a place there in rows' : 'In rows, for the pilot to place',
        },
    });
}

// ---- registry ----------------------------------------------------------------------------------------

let registered = [];

// Makes the templates of every row without one, the EdgeTX rows (RADIOS) first, then the Ethos rows (ETHOS_RADIOS,
// ethosTemplate()): TEMPLATES, PROFILES, TEMPLATE_RADIO_BOARDS (all variant boards; none for an Ethos row, so the SD
// card check accepts no card for it) and radios.js radioTemplateId(). Those registered before are removed first. Call
// before customRadios.js registerCustomRadios() and before the stores of the wizard are read (they keep only what
// belongs to a template). Returns the ids registered.
export function registerRowTemplates() {
    unregisterRowTemplates();
    RADIOS.concat(ETHOS_RADIOS).forEach((row) => {
        if (row.template || TEMPLATES[row.id]) return;
        const template = row.system === 'ethos' ? ethosTemplate(row) : variantTemplate(row) || rowTemplate(row);
        if (!template) return;
        TEMPLATES[row.id] = template;
        PROFILES[row.id] = row.variantOf ? deepFreeze({ core: PROFILES[radioTemplateId(row.variantOf)].core, stages: { none: {} }, explain: '' })
            : customRadioProfile({ elements: rowElements(row), core: {} });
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

// A template of the wizard without presets: a radio of the pilot's own or a row's generated one.
export function templateWithoutPresets(id) {
    return Boolean(id && TEMPLATES[id] && TEMPLATES[id].custom === true);
}

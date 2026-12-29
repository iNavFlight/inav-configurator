'use strict';

// Editor of a radio of the pilot's own in the Modes & Radio Wizard ("New custom radio..." in the Transmitter
// dropdown, "Edit Radio" on a saved one): name, elements placed by drag and drop on the bare avatar, the core,
// radio.yml. Pure: no DOM, no store; every function returns a new draft or list. The tab (tabs/auxiliary.js) asks
// before it overwrites, removes or discards anything, with the rules of the model row (js/radioWizardCustom.js):
// names cleaned and compared without case and white space, a radio of that name only replaced on Yes, Save locked
// while a saved radio being edited has no changes, "(unsaved changes)" on its entry in the dropdown.
// Templates, core rules, radio.yml and the store: js/radioSetup/customRadios.js.
//
// draft: { name, elements, core, edgetx, bar }
//   name, elements, edgetx  as in the store; core: the pilot's choices ({ ARM, STAB, RTH }, null = proposed)
//   bar                     elements read from radio.yml that are not placed yet [{ name, type, source, edgetxType }]
// edit:  { draft, savedId }, savedId = id of the saved radio being edited, null = a new one

import {
    TEMPLATES, PROFILES, ELEMENT_TYPES, ELEMENT_FACES, CORE_ROLES, SCHEMA_FAMILIES, BOX, ACRO, isSwitch, sanitizeKnobs,
    allowedTypes, isSwitchType, elementNameProblem, normalizeElements, effectiveCore, coreProblems, customRadioTemplate,
    radioNameProblem, findRadio, newRadioId, boardSchema, edgetxModelBoard, isCustomRadio,
} from './radioSetup/index.js';
import { isObject, same, normalizeName } from './radioSetup/util.js';
import { buildAvatarModel } from './radioAvatar.js';
import { avatarGeometry } from './radioAvatarSvg.js';
import { encodeCell, cellText, sanitizeOverrides, sanitizeChannelPins, CUSTOM_NAME_STORE_MAX } from './radioWizardPanel.js';
import { RADIO_WIZARD_MODEL_ASSIGNMENT } from './radioWizard.js';

// Option value of "New custom radio..." in the Transmitter dropdown
export const NEW_RADIO_VALUE = 'new-radio';
// Template id of the avatar of a draft (never registered)
export const DRAFT_ID = 'own-draft';

export function newDraft() {
    return { name: '', elements: [], core: { ARM: null, STAB: null, RTH: null }, edgetx: null, bar: [] };
}

// Draft of a saved radio (to edit it)
export function draftOf(radio) {
    return { name: radio.name, elements: structuredClone(radio.elements), core: { ...radio.core }, edgetx: radio.edgetx ? { ...radio.edgetx } : null, bar: [] };
}

function normalizeBar(list, elements) {
    const names = elements.map((e) => e.name);
    return (Array.isArray(list) ? list : []).filter((b) => isObject(b) && ELEMENT_TYPES.includes(b.type) && typeof b.name === 'string'
        && typeof b.source === 'string' && b.source && !names.includes(b.name) && !elements.some((e) => e.source === b.source))
        .map((b) => ({ name: b.name, type: b.type, source: b.source, edgetxType: typeof b.edgetxType === 'string' ? b.edgetxType : null }));
}

// The editor as the store keeps it, null = none open or broken. A savedId whose radio is gone makes it a new one.
export function normalizeEdit(stored, radios) {
    if (!isObject(stored) || !isObject(stored.draft)) return null;
    const raw = stored.draft;
    const elements = normalizeElements(raw.elements);
    const core = {};
    CORE_ROLES.forEach((role) => { core[role] = isObject(raw.core) && typeof raw.core[role] === 'string' ? raw.core[role] : null; });
    let edgetx = null;
    if (isObject(raw.edgetx) && typeof raw.edgetx.board === 'string' && raw.edgetx.board.trim()) {
        edgetx = { board: raw.edgetx.board.trim().toLowerCase(), semver: typeof raw.edgetx.semver === 'string' ? raw.edgetx.semver : null, family: SCHEMA_FAMILIES.includes(raw.edgetx.family) ? raw.edgetx.family : null };
    }
    const draft = { name: typeof raw.name === 'string' ? raw.name.slice(0, CUSTOM_NAME_STORE_MAX) : '', elements, core, edgetx, bar: normalizeBar(raw.bar, elements) };
    const savedId = typeof stored.savedId === 'string' && radios.some((r) => r.id === stored.savedId) ? stored.savedId : null;
    return { draft, savedId };
}

// ---- elements ---------------------------------------------------------------------------------------

const FIRST_NAMES = Object.freeze({ pot: 'S', slider: 'SL', '6pos': '6POS' });

// Name of a new element from the bar: switches SA, SB ... (the EdgeTX way), pots S1, S2 ..., sliders SL1 ...,
// 6-position elements 6POS, 6POS2 ...; the first one no element has.
export function newElementName(draft, type) {
    const names = draft.elements.map((e) => e.name).concat(draft.bar.map((b) => b.name));
    const free = (name) => !elementNameProblem(name, names);
    if (isSwitchType(type) && type !== '6pos') {
        for (let c = 65; c <= 90; c++) if (free(`S${String.fromCharCode(c)}`)) return `S${String.fromCharCode(c)}`;
    }
    const base = FIRST_NAMES[type] || 'SW';
    if (type === '6pos' && free(base)) return base;
    for (let n = type === '6pos' ? 2 : 1; ; n++) if (free(`${base}${n}`)) return `${base}${n}`;
}

const place = (face, x, y) => ({ face: ELEMENT_FACES.includes(face) ? face : 'front', x: Math.min(1, Math.max(0, Number(x) || 0)), y: Math.min(1, Math.max(0, Number(y) || 0)) });

// Puts an element on the avatar: a new one of the bar's type, or the one of the radio.yml list named from (it leaves
// the list). Every element can be dragged to its place in the editor (no position lock). Returns
// { draft, name }; name null when nothing was placed.
export function addElement(draft, { type = null, from = null, face, x, y }) {
    if (from !== null) {
        const item = draft.bar.find((b) => b.name === from);
        if (!item) return { draft, name: null };
        const element = { name: item.name, type: item.type, ...place(face, x, y), source: item.source, edgetxType: item.edgetxType };
        return { draft: { ...draft, elements: draft.elements.concat(element), bar: draft.bar.filter((b) => b !== item) }, name: item.name };
    }
    if (!ELEMENT_TYPES.includes(type)) return { draft, name: null };
    const name = newElementName(draft, type);
    const element = { name, type, ...place(face, x, y), source: null, edgetxType: null };
    return { draft: { ...draft, elements: draft.elements.concat(element) }, name };
}

// Moves an element of the draft (any element: the editor has no position lock).
export function moveElement(draft, name, face, x, y) {
    const element = draft.elements.find((e) => e.name === name);
    if (!element) return draft;
    return { ...draft, elements: draft.elements.map((e) => (e === element ? { ...e, ...place(face, x, y) } : e)) };
}

// May the name of the element be changed? Not that of a switch read from radio.yml: the model file, the arm lock and
// the SD card check address it by its EdgeTX name.
export function nameFixed(element) {
    return Boolean(element && element.source) && isSwitchType(element.type) && element.type !== '6pos';
}

// The element dialog's OK: { ok: true, draft } or { ok: false, code, params } (elementNameProblem(), TYPE: a type that
// does not fit its radio.yml type). The core follows a new name.
export function updateElement(draft, name, { name: raw = name, type }) {
    const element = draft.elements.find((e) => e.name === name);
    if (!element) return { ok: false, code: 'GONE', params: [] };
    const next = String(raw ?? '').trim();
    if (next !== name) {
        if (nameFixed(element)) return { ok: false, code: 'FIXED', params: [name] };
        const problem = elementNameProblem(next, draft.elements.filter((e) => e !== element).map((e) => e.name).concat(draft.bar.map((b) => b.name)));
        if (problem) return { ok: false, ...problem };
    }
    const newType = type === undefined ? element.type : type;
    if (!allowedTypes(element).includes(newType)) return { ok: false, code: 'TYPE', params: [String(newType)] };
    const core = {};
    CORE_ROLES.forEach((role) => { core[role] = draft.core[role] === name ? next : draft.core[role]; });
    return {
        ok: true,
        draft: { ...draft, core, elements: draft.elements.map((e) => (e === element ? { ...e, name: next, type: newType } : e)) },
    };
}

// Removes an element; one read from radio.yml goes back to the list of the bar. A core role on it is proposed anew.
export function removeElement(draft, name) {
    const element = draft.elements.find((e) => e.name === name);
    if (!element) return draft;
    const core = {};
    CORE_ROLES.forEach((role) => { core[role] = draft.core[role] === name ? null : draft.core[role]; });
    const bar = element.source ? draft.bar.concat({ name: element.name, type: element.type, source: element.source, edgetxType: element.edgetxType }) : draft.bar;
    return { ...draft, core, bar, elements: draft.elements.filter((e) => e !== element) };
}

// The pilot's choice of a role, null = proposal
export function setCoreRole(draft, role, name) {
    if (!CORE_ROLES.includes(role)) return draft;
    return { ...draft, core: { ...draft.core, [role]: name || null } };
}

export function setRadioName(draft, text) {
    return { ...draft, name: String(text ?? '').slice(0, CUSTOM_NAME_STORE_MAX) };
}

export function setFamily(draft, family) {
    if (!draft.edgetx || !SCHEMA_FAMILIES.includes(family)) return draft;
    return { ...draft, edgetx: { ...draft.edgetx, family } };
}

// ---- radio.yml -----------------------------------------------------------------------------------------

// The draft after radio.yml was read (importRadioYaml() ok): board, version and the proposed family; a placed element
// of the same source or name takes source, type and EdgeTX name of the file, the rest of the file goes to the bar. A
// placed switch the file does not have stays, not verified (customRadios.js inventoryElement()).
export function applyRadioYaml(draft, imported) {
    const schema = boardSchema(imported.board);
    const left = imported.elements.slice();
    const take = (e) => {
        let at = e.source ? left.findIndex((i) => i.source === e.source) : -1;
        if (at < 0) at = left.findIndex((i) => i.name === e.name || i.source === e.name);
        if (at < 0) return { ...e, source: null, edgetxType: null };
        const item = left.splice(at, 1)[0];
        const type = allowedTypes(item).includes(e.type) ? e.type : item.type;
        return { ...e, name: item.name, type, source: item.source, edgetxType: item.edgetxType };
    };
    const renamed = new Map();
    const elements = draft.elements.map((e) => {
        const next = take(e);
        if (next.name !== e.name) renamed.set(e.name, next.name);
        return next;
    });
    // A placed element named like one of the file that went to another place keeps its name only if it is free
    const names = new Set();
    const unique = elements.map((e) => {
        let { name } = e;
        for (let n = 2; names.has(name) || left.some((i) => i.name === name); n++) name = `${e.name.slice(0, 4)}_${n}`;
        names.add(name);
        if (name !== e.name) renamed.set(e.name, name);
        return { ...e, name };
    });
    const core = {};
    CORE_ROLES.forEach((role) => { core[role] = renamed.get(draft.core[role]) || draft.core[role]; });
    const family = schema && !schema.checked ? (draft.edgetx && draft.edgetx.board === imported.board && draft.edgetx.family) || schema.family : null;
    return {
        ...draft,
        elements: unique,
        core,
        bar: left.map((i) => ({ ...i })),
        edgetx: { board: imported.board, semver: imported.semver || null, family },
    };
}

// ---- checks, save, remove ------------------------------------------------------------------------------

// What keeps the draft from being saved, besides the name: core problems, FAMILY (unchecked board, no family chosen).
export function draftProblems(draft) {
    const out = coreProblems(draft.elements, draft.core);
    if (draft.edgetx && !edgetxModelBoard(draft.edgetx)) out.push({ code: 'FAMILY', params: [draft.edgetx.board] });
    return out;
}

// Save under a name: { ok: false, code, params } (radioNameProblem(), or the first of draftProblems()) or
// { ok: true, name, id, overwrites }: overwrites = the radio of that name it replaces (its id is kept, so its models
// stay with it), null = a new radio with a new id. The radio being edited counts as any other one: saved under its own
// name it is replaced, under a new name it stays and a new one is made, as Save Model does.
export function planRadioSave(radios, draft, now = Date.now()) {
    const problem = radioNameProblem(draft.name);
    if (problem) return { ok: false, ...problem, kind: 'name' };
    const first = draftProblems(draft)[0];
    if (first) return { ok: false, ...first, kind: 'radio' };
    const name = normalizeName(draft.name);
    const existing = findRadio(radios, name);
    return { ok: true, name, id: existing ? existing.id : newRadioId(radios, now), overwrites: existing };
}

function entryOf(draft, id, name) {
    return {
        formatVersion: 1, id, name, elements: structuredClone(draft.elements), core: effectiveCore(draft.elements, draft.core),
        edgetx: draft.edgetx ? { ...draft.edgetx } : null,
    };
}

// Saves an ok plan: { radios, edit } with the editor on the saved radio (no unsaved changes).
export function saveRadio(radios, draft, plan) {
    const entry = entryOf(draft, plan.id, plan.name);
    const at = radios.findIndex((r) => r.id === plan.id);
    const list = radios.slice();
    if (at >= 0) list[at] = entry;
    else list.push(entry);
    return { radios: list, edit: { draft: { ...draftOf(entry), bar: draft.bar.map((b) => ({ ...b })) }, savedId: entry.id } };
}

export function removeRadio(radios, id) {
    return radios.filter((r) => r.id !== id);
}

// Would something be lost if the editor were closed? A saved radio being edited: name, elements, core or radio.yml
// differ; a new one: it has a name or an element.
export function draftUnsaved(edit, radios) {
    if (!edit) return false;
    const { draft } = edit;
    const saved = edit.savedId ? radios.find((r) => r.id === edit.savedId) : null;
    if (!saved) return normalizeName(draft.name) !== '' || draft.elements.length > 0;
    const shown = entryOf(draft, saved.id, normalizeName(draft.name));
    return !same(shown, { ...saved, formatVersion: 1 });
}

// ---- avatar ----------------------------------------------------------------------------------------------

// Avatar of a draft: the bare body with its elements; the core on its cells (locked), nothing else assigned, no
// channels. Switches open their dialog (.editable data-sw), knobs and sliders are found by data-el.
export function draftAvatarModel(draft) {
    const core = effectiveCore(draft.elements, draft.core);
    const template = customRadioTemplate({ id: DRAFT_ID, name: normalizeName(draft.name), elements: draft.elements, edgetx: draft.edgetx });
    const cells = {};
    const putCell = (sw, pos, value) => { cells[`${sw}:${pos}`] = value; };
    if (core.ARM) putCell(core.ARM, positionsOf(template, core.ARM) - 1, BOX.ARM);
    if (core.RTH) putCell(core.RTH, positionsOf(template, core.RTH) - 1, BOX.NAV_RTH);
    if (core.STAB) [BOX.ANGLE, ACRO, BOX.MANUAL].forEach((value, pos) => putCell(core.STAB, pos, value));
    const rows = template.inventory.filter(isSwitch).map((element) => ({
        sw: element.name,
        type: element.type,
        channel: null,
        cells: element.positions.map((label, pos) => {
            const value = cells[`${element.name}:${pos}`] ?? null;
            return { pos, label, value: encodeCell(value), text: cellText(value), src: value === null ? null : 'core', locked: value !== null };
        }),
    }));
    return buildAvatarModel({ transmitter: DRAFT_ID, rows, knobs: [] }, { template, radio: DRAFT_ID, drawing: null });
}

// Place on a face (0..1 as in the store) of a point of the drawn avatar, in units of its SVG (viewBox) of that face;
// the inverse of the geometry the avatar was drawn with. null outside the housing's width or depth.
export function facePlace(model, face, canvasX, canvasY) {
    const { map } = avatarGeometry(model, face);
    const x = (canvasX - map.x(0)) / (map.x(1) - map.x(0));
    const y = (canvasY - map.y(0)) / (map.y(1) - map.y(0));
    const span = face === 'top' ? model.drawing.top.depth : model.drawing.front.height;
    const out = { face, x: x / 100, y: y / span };
    return out.x < 0 || out.x > 1 || out.y < 0 || out.y > 1 ? null : out;
}

function positionsOf(template, name) {
    return template.inventory.find((e) => e.name === name).positions.length;
}

// ---- loading a model of the radio ------------------------------------------------------------------------

// js/radioWizardEdit.js applyLoaded() for a radio of the pilot's own, which is no row of radioForBoard(): a Custom
// result for the radio shown replaces its Custom model, as there (no presets on these radios). null when it does not
// fit.
export function applyLoadedCustom(state, result) {
    const id = state.transmitter;
    if (!isCustomRadio(id) || !result || result.templateId !== id || result.model !== RADIO_WIZARD_MODEL_ASSIGNMENT) return null;
    const name = normalizeName(String(result.name ?? '').slice(0, CUSTOM_NAME_STORE_MAX));
    return {
        ...state,
        model: RADIO_WIZARD_MODEL_ASSIGNMENT,
        knobs: { ...state.knobs, [id]: sanitizeKnobs(TEMPLATES[id], result.knobs) },
        setup: {
            ...state.setup,
            overrides: { ...state.setup.overrides, [id]: sanitizeOverrides(TEMPLATES[id], PROFILES[id], result.overrides) },
            channels: { ...(state.setup.channels || {}), [id]: sanitizeChannelPins(TEMPLATES[id], result.channels) },
            names: { ...state.setup.names, [id]: name },
            saved: { ...state.setup.saved, [id]: null },
        },
    };
}

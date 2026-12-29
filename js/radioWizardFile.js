'use strict';

// A model of the Modes & Radio Wizard as a file on the computer ("Save Model", "Load Model from File"), so it can be
// kept, passed on and loaded on another computer. Nothing here touches the radio or the FC: the radio gets its model
// only through "Apply Settings to Radio". Pure apart from writeModelFile() / readModelFile(), which take the file API
// (window.electronAPI, js/main/preload.js; the browser build's download/upload stand-ins, js/browser/platform.js) as
// a parameter. The tab (tabs/auxiliary.js) asks before it discards changes or adds a radio.
//
// File (JSON, MODEL_FILE_SUFFIX):
// { format: MODEL_FILE_FORMAT, formatVersion: MODEL_FILE_VERSION, configurator: version that wrote it (information only),
//   name,                                   the model name as saved
//   transmitter: { id, template, radio },   id: row of the Transmitter dropdown (radios.js), template: its TEMPLATES key,
//                                           radio: for a radio of the pilot's own its whole definition as its store
//                                           keeps it (js/radioSetup/customRadios.js), else null
//   model: { kind: 'custom', overrides, channels }  the Custom model's cells (radioWizardPanel.js sanitizeOverrides()) and
//                                           its own channels of switches ({ <switch>: channel }, sanitizeChannelPins(),
//                                           {} = all automatic; version 2, missing in version 1 = all automatic)
//        | { kind: 'preset', preset, changes }  a preset (RADIO_WIZARD_MODELS key) and the pilot's switch changes on it
//   knobs,                                  knobs and sliders (js/radioSetup/knobs.js sanitizeKnobs())
//   videoSystem,                            osd_video_system name as the dropdown showed it, null = none known
//   linkChannels,                           an ExpressLRS radio link by its channel count (js/radioWizardLink.js
//                                           ELRS_LINK_IDS), null = none or another link
//   link?,                                  only for another link (FrSky): its id (js/radioWizardLink.js), with linkChannels
//                                           null, so a reader that does not know it keeps its own link; an id it does
//                                           not know counts as none
//   positions }                             version 2: the places the pilot moved the elements of a generated transmitter
//                                           to ({ <element>: { face, x, y } }, js/radioAvatarPositions.js; the tab hands
//                                           in only those of its elements in the rows, movablePositions()), null = none
//                                           moved (and always for a radio of the pilot's own: its places are part of
//                                           transmitter.radio). Places of a built-in transmitter in an older file are
//                                           read over by the tab (a drawing's places are fixed).
// Version 2 added channels and positions; a version 1 file reads as before (all automatic, no places). A
// version 1 reader refuses a version 2 file (NEWER) rather than drop the own channels silently.

import {
    TEMPLATES, PROFILES, RADIOS, radioById, radioTemplateId, sanitizeKnobs, isCustomRadioId, normalizeCustomRadios,
    findRadio, newRadioId, RADIO_NAME_MAX, PRESETS, ETHOS_RADIOS,
} from './radioSetup/index.js';
import { isObject, canonical, same, normalizeName } from './radioSetup/util.js';
import { RADIO_WIZARD_MODEL_ASSIGNMENT, wizardModelPreset } from './radioWizard.js';
import { CUSTOM_NAME_STORE_MAX, sanitizeOverrides, presetCellChanges, sanitizeChannelPins } from './radioWizardPanel.js';
import { ELRS_LINK_IDS, LINK_IDS } from './radioWizardLink.js';
import { withPresetChanges, presetChangesOf } from './radioWizardEdit.js';
import { findCustom } from './radioWizardCustom.js';
import { normalizeAvatarPositions } from './radioAvatarPositions.js';

export const MODEL_FILE_FORMAT = 'inav-radio-wizard-model';
export const MODEL_FILE_VERSION = 2;
export const MODEL_FILE_SUFFIX = '.inavradio.json';
// Dialog filter: the last part of the suffix only, as the save dialogs of Windows, macOS and Linux all take it
export const MODEL_FILE_EXTENSIONS = Object.freeze(['json']);

// File name the save dialog offers: the model name with what Windows, macOS or Linux do not take in a file name
// (< > : " / \ | ? * and control characters) as _, no dot or space at the ends, then MODEL_FILE_SUFFIX; 'model'
// without a name.
export function modelFileName(name) {
    const base = normalizeName(name)
        .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
        .replace(/^[.\s]+|[.\s]+$/g, '');
    return `${base || 'model'}${MODEL_FILE_SUFFIX}`;
}

// The file of the model shown (state as js/radioWizardCustom.js takes it, after saveCustom() under its name), null
// without a template. An Ethos row (radios.js ETHOS_RADIOS) is named by its row id, which is also its template's key.
// radios: the pilot's own radios (store entries); videoSystem, linkChannels (the link's id) as the tab shows them;
// positions: the moved places of this template (js/radioAvatarPositions.js positionsOf()), {} / null = none.
export function modelFileData(state, { radios = [], videoSystem = null, linkChannels = null, version = null, positions = null } = {}) {
    const id = radioTemplateId(state.transmitter);
    if (!id || !TEMPLATES[id]) return null;
    const preset = wizardModelPreset(state.model);
    const own = isCustomRadioId(id) ? radios.find((r) => r.id === id) || null : null;
    const names = preset ? state.setup.presetNames : state.setup.names;
    return {
        format: MODEL_FILE_FORMAT,
        formatVersion: MODEL_FILE_VERSION,
        configurator: version,
        name: normalizeName(names ? names[id] : ''),
        transmitter: { id: state.transmitter, template: id, radio: own ? structuredClone(own) : null },
        model: preset ? { kind: 'preset', preset, changes: structuredClone(presetChangesOf(state, id, preset)) }
            : {
                kind: 'custom',
                overrides: sanitizeOverrides(TEMPLATES[id], PROFILES[id], state.setup.overrides[id]),
                channels: sanitizeChannelPins(TEMPLATES[id], state.setup.channels ? state.setup.channels[id] : null),
            },
        knobs: sanitizeKnobs(TEMPLATES[id], state.knobs[id]),
        videoSystem: typeof videoSystem === 'string' && videoSystem ? videoSystem : null,
        linkChannels: ELRS_LINK_IDS.includes(linkChannels) ? linkChannels : null,
        ...(otherLink(linkChannels) ? { link: linkChannels } : {}),
        positions: own ? null : placesOf(positions),
    };
}

// A link the field linkChannels does not hold
const otherLink = (id) => LINK_IDS.includes(id) && !ELRS_LINK_IDS.includes(id);

// Places as the file keeps them: valid entries only, null when none is left
function placesOf(raw) {
    const kept = normalizeAvatarPositions({ t: raw }).t;
    return kept ? structuredClone(kept) : null;
}

export function serializeModelFile(data) {
    return `${JSON.stringify(data, null, 2)}\n`;
}

const fail = (code, params = []) => ({ ok: false, code, params });

// What a file says, checked: { ok: true, file } with the fields above (optional ones filled in), or
// { ok: false, code, params }, text auxiliaryRadioWizardModelFile_<code>:
//   FOREIGN          no JSON, or no model file of the wizard
//   NEWER            written by a newer configurator ($1 its format version, $2 the newest this one reads)
//   BROKEN           a model file, but a field is missing or of the wrong kind
//   UNKNOWN_PRESET   a preset this configurator does not know ($1)
export function parseModelFile(text) {
    let raw;
    try {
        raw = JSON.parse(String(text ?? '').replace(/^﻿/, ''));
    } catch (_) {
        return fail('FOREIGN');
    }
    if (!isObject(raw) || raw.format !== MODEL_FILE_FORMAT) return fail('FOREIGN');
    if (!Number.isInteger(raw.formatVersion) || raw.formatVersion < 1) return fail('BROKEN');
    if (raw.formatVersion > MODEL_FILE_VERSION) return fail('NEWER', [String(raw.formatVersion), String(MODEL_FILE_VERSION)]);
    const tx = raw.transmitter;
    if (typeof raw.name !== 'string' || !isObject(tx) || typeof tx.id !== 'string' || typeof tx.template !== 'string'
        || !(tx.radio === null || tx.radio === undefined || isObject(tx.radio))) return fail('BROKEN');
    const model = raw.model;
    if (!isObject(model) || !['custom', 'preset'].includes(model.kind)) return fail('BROKEN');
    const cells = model.kind === 'custom' ? model.overrides : model.changes;
    if (!(cells === undefined || isObject(cells))) return fail('BROKEN');
    if (model.kind === 'custom' && !(model.channels === undefined || isObject(model.channels))) return fail('BROKEN');
    if (!(raw.positions === undefined || raw.positions === null || isObject(raw.positions))) return fail('BROKEN');
    if (model.kind === 'preset') {
        if (typeof model.preset !== 'string') return fail('BROKEN');
        if (!PRESETS.includes(model.preset)) return fail('UNKNOWN_PRESET', [model.preset]);
    }
    if (!(raw.knobs === undefined || isObject(raw.knobs))) return fail('BROKEN');
    if (!(raw.videoSystem === undefined || raw.videoSystem === null || typeof raw.videoSystem === 'string')) return fail('BROKEN');
    if (!(raw.linkChannels === undefined || raw.linkChannels === null || ELRS_LINK_IDS.includes(raw.linkChannels))) return fail('BROKEN');
    if (!(raw.link === undefined || raw.link === null || typeof raw.link === 'string')) return fail('BROKEN');
    return {
        ok: true,
        file: {
            name: normalizeName(raw.name.slice(0, CUSTOM_NAME_STORE_MAX)),
            transmitter: { id: tx.id, template: tx.template, radio: tx.radio ?? null },
            model: model.kind === 'custom' ? { kind: 'custom', overrides: cells || {}, channels: model.channels || {} }
                : { kind: 'preset', preset: model.preset, changes: cells || {} },
            knobs: raw.knobs || {},
            videoSystem: raw.videoSystem || null,
            // the link's id
            linkChannels: otherLink(raw.link) ? raw.link : raw.linkChannels ?? null,
            positions: tx.radio ? null : placesOf(raw.positions),
        },
    };
}

// What a radio is for a model: its elements (name, type, EdgeTX name and type), core and radio.yml; not where the
// elements are drawn.
function radioKey(radio) {
    return canonical({
        elements: radio.elements.map((e) => ({ name: e.name, type: e.type, source: e.source, edgetxType: e.edgetxType })),
        core: radio.core,
        edgetx: radio.edgetx,
    });
}

// "<name> 2", "<name> 3" ... until no radio has the name, within RADIO_NAME_MAX
function freeRadioName(radios, name) {
    if (!findRadio(radios, name)) return name;
    for (let n = 2; ; n++) {
        const suffix = ` ${n}`;
        const candidate = `${name.slice(0, RADIO_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
        if (!findRadio(radios, candidate)) return candidate;
    }
}

// Where the model of a file goes: { ok: true, transmitter (row of the dropdown), templateId, addRadio } or
// { ok: false, code, params } (as parseModelFile(), and UNKNOWN_TRANSMITTER $1 = the file's transmitter,
// NO_PRESETS = a preset on a radio of the pilot's own or on a generated template, the Ethos rows' among them).
//   built-in transmitter:  the file's row if it still has that template, else the first row with it (EdgeTX rows, then
//                          the Ethos rows of radios.js ETHOS_RADIOS)
//   radio of the pilot's own: the one with the same elements, core and radio.yml (the file's id first, then any);
//                          none: addRadio = the file's radio to add (its id, or a new one when that is taken; its
//                          name, or "<name> 2" ... when that is taken), templateId its id
export function resolveModelFile(file, radios = [], now = Date.now()) {
    const { id, template, radio } = file.transmitter;
    if (radio) {
        const entry = normalizeCustomRadios([radio])[0];
        if (!entry || entry.id !== template) return fail('BROKEN');
        if (file.model.kind === 'preset') return fail('NO_PRESETS');
        const key = radioKey(entry);
        const match = radios.find((r) => r.id === entry.id && radioKey(r) === key) || radios.find((r) => radioKey(r) === key);
        if (match) return { ok: true, transmitter: match.id, templateId: match.id, addRadio: null };
        const newId = radios.some((r) => r.id === entry.id) ? newRadioId(radios, now) : entry.id;
        const addRadio = { ...entry, id: newId, name: freeRadioName(radios, entry.name) };
        return { ok: true, transmitter: newId, templateId: newId, addRadio };
    }
    // a built-in template or the one made for a row without one (js/radioSetup/rowTemplates.js, custom and generated)
    if (isCustomRadioId(template) || !TEMPLATES[template] || (TEMPLATES[template].custom && !TEMPLATES[template].generated)) {
        return fail('UNKNOWN_TRANSMITTER', [id]);
    }
    if (file.model.kind === 'preset' && TEMPLATES[template].custom) return fail('NO_PRESETS');
    const row = radioById(id);
    const found = row && radioTemplateId(row.id) === template ? row : RADIOS.concat(ETHOS_RADIOS).find((r) => radioTemplateId(r.id) === template);
    if (!found) return fail('UNKNOWN_TRANSMITTER', [id]);
    return { ok: true, transmitter: found.id, templateId: template };
}

// The state after loading the file onto the template resolveModelFile() gave (registered by then): { state, dropped }.
// The transmitter follows the file. A Custom model replaces the Custom model of that template with its own channels, a
// preset the preset's switch changes there (the Custom model stays), and the knobs are the file's. The places of the
// file are not part of it (filePositionsDiffer(), the tab asks). The name is the file's; the model is a
// copy of the saved model of that name when one of the same kind holds exactly the same, else of none (Save Model
// then asks before it overwrites one of that name). dropped: cells or knobs of the file that do not fit the template
// were left out.
export function applyModelFile(state, file, { transmitter, templateId: id }) {
    const knobs = sanitizeKnobs(TEMPLATES[id], file.knobs);
    let dropped = !same(knobs, file.knobs);
    const name = file.name;
    const entry = name ? findCustom(state.customs, id, name) : null;
    if (file.model.kind === 'preset') {
        const preset = file.model.preset;
        const changes = presetCellChanges(id, preset, file.model.changes);
        dropped = dropped || !same(sanitizeOverrides(TEMPLATES[id], PROFILES[id], file.model.changes), file.model.changes);
        const saved = entry && entry.preset === preset && same(entry.changes || {}, changes) && same(entry.knobs, knobs) ? entry.name : null;
        const next = withPresetChanges({
            ...state,
            transmitter,
            model: preset,
            knobs: { ...state.knobs, [id]: knobs },
            setup: {
                ...state.setup,
                presetNames: { ...state.setup.presetNames, [id]: saved || name },
                presetSaved: { ...state.setup.presetSaved, [id]: saved },
            },
        }, id, preset, changes);
        return { state: next, dropped };
    }
    const overrides = sanitizeOverrides(TEMPLATES[id], PROFILES[id], file.model.overrides);
    const channels = sanitizeChannelPins(TEMPLATES[id], file.model.channels);
    dropped = dropped || !same(overrides, file.model.overrides) || !same(channels, file.model.channels || {});
    const saved = entry && !entry.preset && same(entry.overrides, overrides) && same(entry.knobs, knobs) && same(entry.channels || {}, channels) ? entry.name : null;
    return {
        state: {
            ...state,
            transmitter,
            model: RADIO_WIZARD_MODEL_ASSIGNMENT,
            knobs: { ...state.knobs, [id]: knobs },
            setup: {
                ...state.setup,
                overrides: { ...state.setup.overrides, [id]: overrides },
                channels: { ...(state.setup.channels || {}), [id]: channels },
                names: { ...state.setup.names, [id]: saved || name },
                saved: { ...state.setup.saved, [id]: saved },
            },
        },
        dropped,
    };
}

// Does the file bring places of the elements that differ from those set on this computer for the template? stored: the
// places of that template here (positionsOf()). A file without places changes nothing (false).
export function filePositionsDiffer(file, stored) {
    return Boolean(file.positions) && !same(file.positions, placesOf(stored) || {});
}

// ---- the file dialogs ------------------------------------------------------------------------------------

// Save dialog with the file name from the model name (the main process puts it in the folder saved to last,
// js/main/main.js 'dialog.showSaveDialog'), then the file. { status: 'canceled' } (nothing written) |
// { status: 'saved', filePath } | { status: 'failed', error }.
// ready(): asked once the dialog is closed, before anything is written; false = { status: 'stale' }, nothing written.
export async function writeModelFile(api, { name, text, filterName, ready = () => true }) {
    const result = await api.showSaveDialog({
        defaultPath: modelFileName(name),
        filters: [{ name: filterName, extensions: MODEL_FILE_EXTENSIONS.slice() }],
    });
    if (!result || result.canceled || !result.filePath) return { status: 'canceled' };
    if (!ready()) return { status: 'stale' };
    const error = await api.writeFile(result.filePath, text);
    return error ? { status: 'failed', error } : { status: 'saved', filePath: result.filePath };
}

// Open dialog, then the file as text: { status: 'canceled' } | { status: 'read', text, filePath } | { status: 'failed', error }.
export async function readModelFile(api, { filterName, allName }) {
    const result = await api.showOpenDialog({
        filters: [{ name: filterName, extensions: MODEL_FILE_EXTENSIONS.slice() }, { name: allName, extensions: ['*'] }],
        properties: ['openFile'],
    });
    if (!result || result.canceled || !result.filePaths || result.filePaths.length === 0) return { status: 'canceled' };
    const read = await api.readFile(result.filePaths[0]);
    if (!read || read.error) return { status: 'failed', error: read ? read.error : null };
    return { status: 'read', text: String(read.data), filePath: result.filePaths[0] };
}

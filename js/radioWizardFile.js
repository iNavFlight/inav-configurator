'use strict';

// A model of the wizard as a file on the computer ("Save Model", "Load Model from File").
//
// { format, formatVersion, configurator,    configurator: version that wrote it, information only
//   name,
//   transmitter: { id, template, radio },   row of the dropdown, its TEMPLATES key, definition of a custom radio or null
//   model: { kind: 'custom', overrides, channels } | { kind: 'preset', preset, changes },
//   knobs,
//   videoSystem,                            osd_video_system name, null = none known
//   linkChannels,                           ExpressLRS link by its channel count, null = none or another link
//   link? }                                 another link (FrSky); an id the reader does not know counts as none
// Version 2 added channels (missing = all automatic). Unknown fields are ignored.

import {
    TEMPLATES, RADIOS, radioById, radioTemplateId, sanitizeKnobs, isCustomRadioId, templateWithoutPresets, normalizeCustomRadios,
    findRadio, newRadioId, RADIO_NAME_MAX, PRESETS, ETHOS_RADIOS,
} from './radioSetup/index.js';
import { isObject, canonical, same, normalizeName } from './radioSetup/util.js';
import { RADIO_WIZARD_MODEL_ASSIGNMENT, wizardModelPreset } from './radioWizard.js';
import { CUSTOM_NAME_STORE_MAX, sanitizeOverrides, presetCellChanges, sanitizeChannelPins } from './radioWizardPanel.js';
import { ELRS_LINK_IDS, LINK_IDS } from './radioWizardLink.js';
import { findCustom, presetChangesOf, withPresetChanges } from './radioWizardCustom.js';

export const MODEL_FILE_FORMAT = 'inav-radio-wizard-model';
export const MODEL_FILE_VERSION = 2;
const MODEL_FILE_SUFFIX = '.inavradio.json';
// The last part of the suffix only: the save dialogs of Windows, macOS and Linux all take that.
const MODEL_FILE_EXTENSIONS = Object.freeze(['json']);

// Replaces what Windows, macOS or Linux do not take in a file name.
export function modelFileName(name) {
    const base = normalizeName(name)
        .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
        .replace(/^[.\s]+|[.\s]+$/g, '');
    return `${base || 'model'}${MODEL_FILE_SUFFIX}`;
}

// radios: the custom radios of the store; linkChannels: the link's id
export function modelFileData(state, { radios = [], videoSystem = null, linkChannels = null, version = null } = {}) {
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
                overrides: sanitizeOverrides(TEMPLATES[id], state.setup.overrides[id]),
                channels: sanitizeChannelPins(TEMPLATES[id], state.setup.channels[id]),
            },
        knobs: sanitizeKnobs(TEMPLATES[id], state.knobs[id]),
        videoSystem: typeof videoSystem === 'string' && videoSystem ? videoSystem : null,
        linkChannels: ELRS_LINK_IDS.includes(linkChannels) ? linkChannels : null,
        ...(otherLink(linkChannels) ? { link: linkChannels } : {}),
    };
}

// A link the field linkChannels does not hold
const otherLink = (id) => LINK_IDS.includes(id) && !ELRS_LINK_IDS.includes(id);

export function serializeModelFile(data) {
    return `${JSON.stringify(data, null, 2)}\n`;
}

const fail = (code, params = []) => ({ ok: false, code, params });

// code: the message is auxiliaryRadioWizardModelFile_<code>, params its placeholders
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
            linkChannels: otherLink(raw.link) ? raw.link : raw.linkChannels ?? null,
        },
    };
}

// What makes two custom radios the same for a model; where the elements are drawn does not matter.
function radioKey(radio) {
    return canonical({
        elements: radio.elements.map((e) => ({ name: e.name, type: e.type, source: e.source, edgetxType: e.edgetxType })),
        core: radio.core,
        edgetx: radio.edgetx,
    });
}

function freeRadioName(radios, name) {
    if (!findRadio(radios, name)) return name;
    for (let n = 2; ; n++) {
        const suffix = ` ${n}`;
        const candidate = `${name.slice(0, RADIO_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
        if (!findRadio(radios, candidate)) return candidate;
    }
}

// The transmitter a file's model goes to. addRadio: the file's custom radio when there is no same one yet; the caller has
// to add it.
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
    // Templates generated for a radio without a built-in one are custom and generated.
    if (isCustomRadioId(template) || !TEMPLATES[template] || (TEMPLATES[template].custom && !TEMPLATES[template].generated)) {
        return fail('UNKNOWN_TRANSMITTER', [id]);
    }
    if (file.model.kind === 'preset' && templateWithoutPresets(template)) return fail('NO_PRESETS');
    const row = radioById(id);
    const found = row && radioTemplateId(row.id) === template ? row : RADIOS.concat(ETHOS_RADIOS).find((r) => radioTemplateId(r.id) === template);
    if (!found) return fail('UNKNOWN_TRANSMITTER', [id]);
    return { ok: true, transmitter: found.id, templateId: template };
}

// The template resolveModelFile() gave must be registered by now. The model becomes a copy of the saved model of its name
// only when that holds exactly the same, so Save Model asks before it overwrites a different one.
// dropped: cells or knobs of the file that do not fit the template were left out.
export function applyModelFile(state, file, { transmitter, templateId: id }) {
    const knobs = sanitizeKnobs(TEMPLATES[id], file.knobs);
    let dropped = !same(knobs, file.knobs);
    const name = file.name;
    const entry = name ? findCustom(state.customs, id, name) : null;
    if (file.model.kind === 'preset') {
        const preset = file.model.preset;
        const changes = presetCellChanges(id, preset, file.model.changes);
        dropped = dropped || !same(sanitizeOverrides(TEMPLATES[id], file.model.changes), file.model.changes);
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
    const overrides = sanitizeOverrides(TEMPLATES[id], file.model.overrides);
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
                channels: { ...state.setup.channels, [id]: channels },
                names: { ...state.setup.names, [id]: saved || name },
                saved: { ...state.setup.saved, [id]: saved },
            },
        },
        dropped,
    };
}

// ready(): asked once the dialog is closed; false = nothing is written ('stale').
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

'use strict';

// Saved models of the wizard, per transmitter template. Two models are worked on per transmitter: the Custom model and the
// preset. Each has a name as typed (setup.names, setup.presetNames) and the saved model it is a copy of (setup.saved,
// setup.presetSaved); both share the knobs. Choosing a saved model copies it back and replaces the changes made since;
// lostChanges() says when that would lose something.

import { TEMPLATES, EDGETX_BOARDS, PRESETS, radioTemplateId, sanitizeKnobs, nameProblem, cleanName } from './radioSetup/index.js';
import { isObject, same, normalizeName, nameKey } from './radioSetup/util.js';
import { RADIO_WIZARD_MODEL_ASSIGNMENT, wizardModelPreset } from './radioWizard.js';
import { CUSTOM_NAME_STORE_MAX, sanitizeOverrides, presetCellChanges, sanitizeChannelPins } from './radioWizardPanel.js';

// { <TEMPLATES key>: [{ name, overrides, knobs, channels } | { name, preset, knobs, changes }] }: Custom model or preset
// with the user's switch changes. channels: switch channels the user chose, missing = all automatic.
export const RADIO_WIZARD_CUSTOM_STORE_KEY = 'radioWizardCustomModels';

// Option value of a saved model in the Model dropdown: prefix + name
export const CUSTOM_SAVED_PREFIX = 'saved:';

const isPresetEntry = (entry) => Boolean(entry) && typeof entry.preset === 'string';

const withChannels = (entry, channels) => (channels && Object.keys(channels).length ? { ...entry, channels } : entry);

// Longest model name the radio takes, 0 = no template
export function customNameMax(templateId) {
    const template = TEMPLATES[templateId];
    const board = template && EDGETX_BOARDS[template.edgetxBoard];
    return board ? board.modelNameMax : 0;
}

// What the name of a preset starts with, so the models of one aircraft differ on the radio
const PRESET_NAME_PREFIX = Object.freeze({ maidenTuning: 'MT ', flightNav: 'FN ' });

// The craft name of the connected FC, cut to what the radio takes; '' without one. Shown in an empty name field, never
// stored.
export function suggestedModelName(state) {
    const craft = normalizeName(state.craftName);
    const prefix = PRESET_NAME_PREFIX[wizardModelPreset(state.model)] || '';
    const max = customNameMax(templateOf(state)) - prefix.length;
    return craft && max > 0 ? prefix + cleanName(craft, max, 'Model name', []).trimEnd() : '';
}

// A name is refused, never changed: a saved name goes into the radio file exactly as it is.
export function customNameProblem(templateId, raw) {
    return nameProblem(normalizeName(raw), customNameMax(templateId));
}

// An entry whose name the radio would not take stays, so the model can still be used and renamed.
export function normalizeCustomModels(stored) {
    const state = isObject(stored) ? stored : {};
    const out = {};
    Object.keys(TEMPLATES).forEach((id) => {
        out[id] = [];
        (Array.isArray(state[id]) ? state[id] : []).forEach((entry) => {
            if (!isObject(entry) || typeof entry.name !== 'string') return;
            const name = normalizeName(entry.name.slice(0, CUSTOM_NAME_STORE_MAX));
            if (!name || out[id].some((e) => nameKey(e.name) === nameKey(name))) return;
            const knobs = sanitizeKnobs(TEMPLATES[id], entry.knobs);
            if (entry.preset === undefined || entry.preset === null) {
                out[id].push(withChannels({ name, overrides: sanitizeOverrides(TEMPLATES[id], entry.overrides), knobs },
                    sanitizeChannelPins(TEMPLATES[id], entry.channels)));
            } else if (PRESETS.includes(entry.preset)) {
                out[id].push({ name, preset: entry.preset, knobs, changes: presetCellChanges(id, entry.preset, entry.changes) });
            }
        });
    });
    return out;
}

// Keeps what the store holds for a template this version does not know; a newer one may.
export function customStoreValue(customs, stored) {
    const kept = {};
    if (isObject(stored)) {
        Object.keys(stored).filter((id) => !TEMPLATES[id]).forEach((id) => { kept[id] = stored[id]; });
    }
    return { ...kept, ...customs };
}

export function findCustom(customs, templateId, name) {
    return ((customs && customs[templateId]) || []).find((e) => nameKey(e.name) === nameKey(name)) || null;
}

// Drops links to saved models that are gone or of the other kind.
export function linkCustoms(setup, customs) {
    const link = (map, preset) => {
        const out = {};
        Object.keys(map || {}).forEach((id) => {
            const entry = map[id] === null ? null : findCustom(customs, id, map[id]);
            out[id] = entry && isPresetEntry(entry) === preset ? entry.name : null;
        });
        return out;
    };
    const next = { ...setup, saved: link(setup.saved, false) };
    if (setup.presetSaved) next.presetSaved = link(setup.presetSaved, true);
    return next;
}

function templateOf(state) {
    return radioTemplateId(state.transmitter);
}

function linkedOf(state, preset) {
    const id = templateOf(state);
    const map = preset ? state.setup.presetSaved : state.setup.saved;
    const name = id && map ? map[id] : null;
    const entry = name ? findCustom(state.customs, id, name) : null;
    return entry && isPresetEntry(entry) === preset ? entry : null;
}

export function linkedCustom(state) {
    return linkedOf(state, false);
}

export function linkedPreset(state) {
    return linkedOf(state, true);
}

export function linkedModel(state) {
    return linkedOf(state, wizardModelPreset(state.model) !== null);
}

const isEmpty = (value) => Object.keys(value).length === 0;

function ownCustom(state, id) {
    return {
        name: normalizeName(state.setup.names ? state.setup.names[id] : ''),
        overrides: sanitizeOverrides(TEMPLATES[id], state.setup.overrides[id]),
        knobs: sanitizeKnobs(TEMPLATES[id], state.knobs[id]),
        channels: sanitizeChannelPins(TEMPLATES[id], state.setup.channels[id]),
    };
}

const channelsOf = (entry) => (entry && entry.channels) || {};

function ownPresetName(state, id) {
    return normalizeName(state.setup.presetNames ? state.setup.presetNames[id] : '');
}

export function presetChangesOf(state, id, preset) {
    const all = state.setup.presetChanges && state.setup.presetChanges[id];
    return presetCellChanges(id, preset, all ? all[preset] : null);
}

export function withPresetChanges(state, id, preset, changes) {
    const own = { ...((state.setup.presetChanges && state.setup.presetChanges[id]) || {}) };
    if (Object.keys(changes).length) own[preset] = structuredClone(changes);
    else delete own[preset];
    return { ...state, setup: { ...state.setup, presetChanges: { ...(state.setup.presetChanges || {}), [id]: own } } };
}

// Differs from the saved model it is a copy of, or, without one, holds anything at all
export function customUnsaved(state) {
    const id = templateOf(state);
    if (!id) return false;
    const own = ownCustom(state, id);
    const entry = linkedCustom(state);
    if (!entry) return own.name !== '' || !isEmpty(own.overrides) || !isEmpty(own.knobs) || !isEmpty(own.channels);
    return (own.name || suggestedModelName(state)) !== entry.name || !same(own.overrides, entry.overrides) || !same(own.knobs, entry.knobs) || !same(own.channels, channelsOf(entry));
}

export function presetUnsaved(state) {
    const id = templateOf(state);
    if (!id) return false;
    const name = ownPresetName(state, id);
    const knobs = sanitizeKnobs(TEMPLATES[id], state.knobs[id]);
    const preset = wizardModelPreset(state.model);
    const entry = linkedPreset(state);
    const changes = presetChangesOf(state, id, preset || (entry ? entry.preset : null));
    if (!entry) return name !== '' || !isEmpty(knobs) || (preset !== null && !isEmpty(changes));
    return (name || suggestedModelName(state)) !== entry.name || (preset !== null && state.model !== entry.preset) || !same(knobs, entry.knobs)
        || !same(changes, entry.changes || {});
}

export function modelUnsaved(state) {
    return wizardModelPreset(state.model) !== null ? presetUnsaved(state) : customUnsaved(state);
}

// What the step from before to after would lose: changes that are replaced and in neither of the two saved models being
// worked on. { name } of the saved model whose changes go, name null = never saved; null = nothing is lost.
export function lostChanges(before, after) {
    const id = templateOf(before);
    if (!id || templateOf(after) !== id) return null;
    const custom = linkedCustom(before);
    const preset = linkedPreset(before);
    const was = ownCustom(before, id);
    const now = ownCustom(after, id);
    const wasPreset = ownPresetName(before, id);
    if (!same(was.overrides, now.overrides) && !isEmpty(was.overrides) && !(custom && same(was.overrides, custom.overrides))) return { name: custom ? custom.name : null };
    if (was.name !== now.name && was.name !== '' && !(custom && was.name === custom.name)) return { name: custom ? custom.name : null };
    if (!same(was.channels, now.channels) && !isEmpty(was.channels) && !(custom && same(was.channels, channelsOf(custom)))) return { name: custom ? custom.name : null };
    if (wasPreset !== ownPresetName(after, id) && wasPreset !== '' && !(preset && wasPreset === preset.name)) return { name: preset ? preset.name : null };
    const lostPreset = PRESETS.find((p) => {
        const was = presetChangesOf(before, id, p);
        return !isEmpty(was) && !same(was, presetChangesOf(after, id, p)) && !(preset && preset.preset === p && same(was, preset.changes || {}));
    });
    if (lostPreset) return { name: preset && preset.preset === lostPreset ? preset.name : null };
    const knobsSaved = [custom, preset].some((entry) => entry && same(was.knobs, entry.knobs));
    if (!same(was.knobs, now.knobs) && !isEmpty(was.knobs) && !knobsSaved) {
        const shown = linkedModel(before) || custom || preset;
        return { name: shown ? shown.name : null };
    }
    return null;
}

const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

// The Model dropdown. changed: choosing this saved model would show changes that are not saved.
export function modelChoices(state) {
    const id = templateOf(state);
    if (!id) return { choices: [], value: null };
    const custom = linkedCustom(state);
    const preset = linkedPreset(state);
    const customChanged = custom !== null && customUnsaved(chooseModel(state, CUSTOM_SAVED_PREFIX + custom.name).state);
    const presetChanged = preset !== null && presetUnsaved(chooseModel(state, CUSTOM_SAVED_PREFIX + preset.name).state);
    const saved = (state.customs[id] || []).slice().sort(byName);
    const choices = [{ value: RADIO_WIZARD_MODEL_ASSIGNMENT, kind: 'custom', group: 'custom', name: null, preset: null, changed: false }]
        .concat(
            saved.filter((e) => !isPresetEntry(e))
                .map((e) => ({ value: CUSTOM_SAVED_PREFIX + e.name, kind: 'saved', group: 'custom', name: e.name, preset: null, changed: e === custom && customChanged })),
            PRESETS.map((p) => ({ value: p, kind: 'preset', group: 'preset', name: null, preset: p, changed: false })),
            saved.filter(isPresetEntry)
                .map((e) => ({ value: CUSTOM_SAVED_PREFIX + e.name, kind: 'saved', group: 'preset', name: e.name, preset: e.preset, changed: e === preset && presetChanged })),
        );
    let value = RADIO_WIZARD_MODEL_ASSIGNMENT;
    if (wizardModelPreset(state.model)) value = preset && preset.preset === state.model ? CUSTOM_SAVED_PREFIX + preset.name : state.model;
    else if (custom) value = CUSTOM_SAVED_PREFIX + custom.name;
    return { choices, value };
}

function withCustom(setup, id, { overrides, name, saved, channels }) {
    const next = { ...setup, names: { ...setup.names }, saved: { ...setup.saved } };
    if (overrides !== undefined) next.overrides = { ...setup.overrides, [id]: overrides };
    if (channels !== undefined) next.channels = { ...setup.channels, [id]: channels };
    if (name !== undefined) next.names[id] = name;
    if (saved !== undefined) next.saved[id] = saved;
    return next;
}

function withPreset(setup, id, { name, saved }) {
    const next = { ...setup, presetNames: { ...setup.presetNames }, presetSaved: { ...setup.presetSaved } };
    if (name !== undefined) next.presetNames[id] = name;
    if (saved !== undefined) next.presetSaved[id] = saved;
    return next;
}

// discards: something would be lost, the tab has to ask first. "Custom" and a preset drop name and link, so saving makes a
// new model. Choosing the saved model that is already being worked on keeps its changes.
export function chooseModel(state, value) {
    const id = templateOf(state);
    if (!id) return { state, discards: false };
    let next = null;
    if (PRESETS.includes(value)) {
        next = { ...state, model: value, setup: linkedPreset(state) ? withPreset(state.setup, id, { name: '', saved: null }) : state.setup };
    } else if (value === RADIO_WIZARD_MODEL_ASSIGNMENT) {
        next = { ...state, model: RADIO_WIZARD_MODEL_ASSIGNMENT, setup: linkedCustom(state) ? withCustom(state.setup, id, { name: '', saved: null }) : state.setup };
    } else {
        const entry = String(value).startsWith(CUSTOM_SAVED_PREFIX) ? findCustom(state.customs, id, String(value).slice(CUSTOM_SAVED_PREFIX.length)) : null;
        if (!entry) return { state, discards: false };
        const preset = isPresetEntry(entry);
        const model = preset ? entry.preset : RADIO_WIZARD_MODEL_ASSIGNMENT;
        if ((preset ? linkedPreset(state) : linkedCustom(state)) === entry) {
            next = { ...state, model };
            // Back from a saved model of the other kind whose knobs are on show unchanged: this one's knobs again
            const shown = linkedModel(state);
            if (shown && shown !== entry && same(sanitizeKnobs(TEMPLATES[id], state.knobs[id]), shown.knobs)) {
                next.knobs = { ...state.knobs, [id]: structuredClone(entry.knobs) };
            }
        } else {
            next = {
                ...state,
                model,
                setup: preset ? withPreset(state.setup, id, { name: entry.name, saved: entry.name })
                    : withCustom(state.setup, id, { overrides: structuredClone(entry.overrides), name: entry.name, saved: entry.name, channels: structuredClone(channelsOf(entry)) }),
                knobs: { ...state.knobs, [id]: structuredClone(entry.knobs) },
            };
            if (preset) next = withPresetChanges(next, id, entry.preset, entry.changes || {});
        }
    }
    return { state: next, discards: lostChanges(state, next) !== null };
}

export function setCustomName(state, text) {
    const id = templateOf(state);
    if (!id) return state;
    const name = String(text ?? '').slice(0, CUSTOM_NAME_STORE_MAX);
    const setup = wizardModelPreset(state.model) ? withPreset(state.setup, id, { name }) : withCustom(state.setup, id, { name });
    return withoutSuggestedName({ ...state, setup });
}

function typedName(state) {
    const names = wizardModelPreset(state.model) ? state.setup.presetNames : state.setup.names;
    return (names && names[templateOf(state)]) || '';
}

// A name that equals the suggestion is not kept as the user's own, so it keeps following the preset and the aircraft.
export function withoutSuggestedName(state) {
    const name = normalizeName(typedName(state));
    return name && name === suggestedModelName(state) && !linkedModel(state) ? setCustomName(state, '') : state;
}

export function customNameText(state) {
    return normalizeName(typedName(state)) ? typedName(state) : suggestedModelName(state);
}

// Name of the model in the radio file
export function customModelName(state) {
    return normalizeName(customNameText(state));
}

// The names typed belong to the aircraft, the rest of the setup to the transmitter: { names, presetNames }, each
// { <TEMPLATES key>: { name, saved } } with the saved model the name was typed on.
export const RADIO_WIZARD_NAMES_STORE_KEY = 'radioWizardModelNames';
const NAME_LINKS = Object.freeze({ names: 'saved', presetNames: 'presetSaved' });

const ownNames = (own, names) => (isObject(own) && isObject(own[names]) && own[names]) || {};

// loaded: { setup, own } as last loaded or kept. An entry whose name and link did not change stays as it is, also one that
// does not fit now because another aircraft uses a saved model on that transmitter.
export function aircraftNames(setup, loaded) {
    const out = {};
    Object.entries(NAME_LINKS).forEach(([names, links]) => {
        const entries = Object.keys(setup[names]).map((id) => {
            const name = setup[names][id];
            const saved = setup[links][id];
            const untouched = loaded.setup && loaded.setup[names][id] === name && loaded.setup[links][id] === saved;
            return [id, untouched ? ownNames(loaded.own, names)[id] : name !== (saved || '') && { name, saved }];
        }).filter(([, entry]) => entry);
        if (entries.length) out[names] = Object.fromEntries(entries);
    });
    return isEmpty(out) ? null : out;
}

// A name typed for another aircraft never comes along.
export function withAircraftNames(setup, own) {
    const next = { ...setup };
    Object.entries(NAME_LINKS).forEach(([names, links]) => {
        const kept = ownNames(own, names);
        next[names] = Object.fromEntries(Object.keys(setup[names]).map((id) => {
            const link = setup[links][id];
            const entry = kept[id];
            const fits = isObject(entry) && typeof entry.name === 'string' && nameKey(entry.saved) === nameKey(link);
            return [id, fits ? entry.name.slice(0, CUSTOM_NAME_STORE_MAX) : link || ''];
        }));
    });
    return next;
}

// overwrites: name of the saved model this one would replace, of either kind
export function planCustomSave(state, raw) {
    const id = templateOf(state);
    if (!id) return null;
    const problem = customNameProblem(id, raw);
    if (problem) return { ok: false, ...problem };
    const name = normalizeName(raw);
    const existing = findCustom(state.customs, id, name);
    return { ok: true, name, overwrites: existing ? existing.name : null };
}

// name: of an ok planCustomSave(). A model of that name is replaced, also one of the other kind, which then loses its link.
export function saveCustom(state, name) {
    const id = templateOf(state);
    const preset = wizardModelPreset(state.model);
    const own = ownCustom(state, id);
    const entry = preset ? { name, preset, knobs: structuredClone(own.knobs), changes: structuredClone(presetChangesOf(state, id, preset)) }
        : withChannels({ name, overrides: structuredClone(own.overrides), knobs: structuredClone(own.knobs) }, structuredClone(own.channels));
    const list = (state.customs[id] || []).slice();
    const at = list.findIndex((e) => nameKey(e.name) === nameKey(name));
    if (at >= 0) list[at] = entry;
    else list.push(entry);
    const linkedTo = (map) => Boolean(map && map[id]) && nameKey(map[id]) === nameKey(name);
    let setup;
    if (preset) {
        setup = withPreset(state.setup, id, { name, saved: name });
        if (linkedTo(setup.saved)) setup = withCustom(setup, id, { saved: null });
    } else {
        setup = withCustom(state.setup, id, { name, saved: name });
        if (linkedTo(setup.presetSaved)) setup = withPreset(setup, id, { saved: null });
    }
    return { ...state, model: preset || RADIO_WIZARD_MODEL_ASSIGNMENT, customs: { ...state.customs, [id]: list }, setup };
}

// Resets the model shown, and with it the knobs all models of the transmitter share. null = nothing to reset.
export function resetModelChanges(state) {
    const id = templateOf(state);
    if (!id) return null;
    const preset = wizardModelPreset(state.model);
    const own = ownCustom(state, id);
    if (isEmpty(own.knobs) && (preset ? isEmpty(presetChangesOf(state, id, preset)) : isEmpty(own.overrides) && isEmpty(own.channels))) return null;
    const next = preset ? withPresetChanges(state, id, preset, {}) : { ...state, setup: withCustom(state.setup, id, { overrides: {}, channels: {} }) };
    return { ...next, knobs: { ...state.knobs, [id]: {} } };
}

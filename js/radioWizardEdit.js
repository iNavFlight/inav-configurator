'use strict';

// What the dialogs of the Modes & Radio Wizard may change and what becomes of it: the modes offered,
// the switch dialog, the knob dialog and a model loaded from the radio. Pure: no DOM, no FC, no MSP.
// The tab (tabs/auxiliary.js) shows a dialog for what openControl() returns and hands the choices back
// on OK; until then nothing is changed, so Cancel needs no undo.
//
// state: { transmitter (row of RADIOS), model ('assignment' = Custom, or a preset), setup (normalizeWizardSetup),
//          knobs (normalizeKnobs) }, as the tab keeps it in the store, plus the saved Custom models
//          (js/radioWizardCustom.js), which pass through untouched (applyLoaded() looks a name up in them).
//          Every function returns a new one.

import {
    TEMPLATES, PROFILES, presetProfile, BOX, LATCH_REQUIRED, modeById, isKnobMode, radioTemplateId, radioForBoard, findElement, isSwitch, templateKnobs, sanitizeKnobs,
    PRESET_STAGE, resolveAssignment, modesNotOffered, cellWithout, cellModes, isNavigation, knobArms, presetKnobs,
} from './radioSetup/index.js';
import { RADIO_WIZARD_MODEL_ASSIGNMENT, RADIO_WIZARD_MODELS, wizardModelPreset } from './radioWizard.js';
import { CUSTOM_NAME_STORE_MAX, encodeCell, decodeCell, sanitizeOverrides, setCellOverride, presetCellChanges, setChannelPin, sanitizeChannelPins } from './radioWizardPanel.js';
import { findCustom } from './radioWizardCustom.js';
import { normalizeName } from './radioSetup/util.js';
import { presetShownOverrides } from './radioWizardPreset.js';

// Modes to choose from in the categories of the tab's list: [{ section, modes: [{ value, label }] }].
//   shown: the rows of that list in its order, [{ id, name, section }], so exactly what this FC offers
//   knob:  for a step of a knob or slider (isKnobMode), else for a switch position
// ARM is offered everywhere, the core is no lock (validate.js checks where it goes; armOnSlowElement() for the notice). A
// mode the wizard does not know cannot be put on a switch.
export function modeGroups(shown, { knob = false } = {}) {
    const groups = [];
    (shown || []).forEach(({ id, name, section }) => {
        if (!modeById(id) || (knob && !isKnobMode(id))) return;
        let group = groups.find((g) => g.section === section);
        if (!group) groups.push(group = { section, modes: [] });
        group.modes.push({ value: String(id), label: name });
    });
    // The transition position of a VTOL switch needs both of its modes (vtolValues())
    const vtol = VTOL_MODES.map((id) => (shown || []).find((mode) => mode.id === id));
    if (!knob && vtol.every(Boolean)) {
        groups.find((g) => g.section === vtol[1].section).modes.push({ value: encodeCell(VTOL_MODES), label: vtol.map((mode) => mode.name).join(' + ') });
    }
    return groups;
}

// The switch of a VTOL (inav docs/MixerProfile.md, "RC mode settings"): MIXER PROFILE 2 off / on = airplane / multirotor, and
// MIXER TRANSITION on while the transition runs, together with the profile of the multirotor. That works with and without the
// firmware's automatic transition (mixer_vtol_manualswitch_autotransition_controller).
const VTOL_MODES = Object.freeze([BOX.MIXER_PROFILE_2, BOX.MIXER_TRANSITION]);

// Switches of a view with a mode that needs a switch that stays where it is put (modes.js LATCH_REQUIRED)
export const latchingSwitches = (view) => view.rows
    .filter((row) => row.cells.some((cell) => cellModes(decodeCell(cell.value)).some((id) => LATCH_REQUIRED.includes(id)))).map((row) => row.sw);

// The navigation mode a position of a preset has after the launch when it carries NAV LAUNCH as well (presets.js LEFT), else null
export const modeAfterLaunch = (value) => {
    const modes = cellModes(decodeCell(value));
    return modes.includes(BOX.NAV_LAUNCH) ? modes.find(isNavigation) ?? null : null;
};
// The mode of a position of a preset that can start the motor on the ground (inav nav_overrides_motor_stop), else null
export const groundMotorMode = (value) => modeAfterLaunch(value) ?? (cellModes(decodeCell(value)).includes(BOX.NAV_POSHOLD) ? BOX.NAV_POSHOLD : null);

export const hasVtolMode = (value) => cellModes(decodeCell(value)).some((id) => VTOL_MODES.includes(id));

// Whether "Set Up Manual VTOL Switch" is offered in the dialog of a switch (openControl()): three positions that hold nothing else,
// the FC offers both modes (offered: box ids of the tab's list, null = all), and no other switch of the view has one of them.
export function vtolOffered(dialog, view, offered = null) {
    return dialog.kind === 'switch' && dialog.latching3 && VTOL_MODES.every((id) => !offered || offered.includes(id))
        && dialog.cells.every((cell) => cellModes(decodeCell(cell.value)).every((id) => VTOL_MODES.includes(id)))
        && !view.rows.some((row) => row.sw !== dialog.sw && row.cells.some((cell) => hasVtolMode(cell.value)));
}

// Its choices per position: Up airplane, Mid transition, Down multirotor. multirotorFirst: mixer profile 1 is the multirotor
// and profile 2 the airplane, against the usual order.
export function vtolValues(multirotorFirst = false) {
    const [profile2, transition] = VTOL_MODES;
    return multirotorFirst ? { 0: encodeCell(profile2), 1: encodeCell(transition), 2: '' } : { 0: '', 1: encodeCell(VTOL_MODES), 2: encodeCell(profile2) };
}

// Where ARM sits on an element the pilot cannot leave quickly (multi-position switch, knob, slider), as "<element> <position>",
// each once; [] = nowhere. The tab tells the pilot about each place that a change or a loaded model file adds
// (armNoticeDue()).
export function armOnSlowElement(state) {
    const id = radioTemplateId(state.transmitter);
    const template = id && TEMPLATES[id];
    if (!template) return [];
    const preset = wizardModelPreset(state.model);
    const cells = (preset ? presetChangesOf(state, id, preset) : state.setup.overrides[id]) || {};
    // the core proposal has ARM on a switch or a pair, so a cell with it here is the pilot's
    const slow = template.inventory.filter((e) => e.type === '6pos')
        .flatMap((e) => Object.keys(cells[e.name] || {}).filter((pos) => cellModes(cells[e.name][pos]).includes(BOX.ARM)).map((pos) => `${e.name} ${pos}`));
    const owned = preset ? presetKnobs(template) : [];
    return slow.concat(knobArms(template, state.knobs[id]).filter((a) => !owned.includes(a.sw)).map((a) => `${a.sw} ${a.pos}`));
}

// Whether the notice is due: ARM sits on such a place in state that is not among before (armOnSlowElement() ahead of the
// change; [] for a loaded model file).
export function armNoticeDue(before, state) {
    return armOnSlowElement(state).some((place) => !before.includes(place));
}

// Everything the choices of a dialog rest on. The channels are no part of it: they follow from what is
// read from the FC meanwhile and change no choice.
export function editKey({ transmitter, model, setup, knobs }) {
    const template = radioTemplateId(transmitter);
    return JSON.stringify([transmitter, model, template && setup.overrides[template], template && knobs[template],
        template && setup.presetChanges ? setup.presetChanges[template] || null : null,
        template && setup.channels ? setup.channels[template] || null : null]);
}

// The dialog of a control of the drawing, null when there is nothing to set (no template, unknown name).
//   view: buildWizardView() or the view of presetModel(), what the pilot sees right now
// switch: { kind: 'switch', sw, key, cells: [{ pos, label, value, text }], reversible, latching3, channel, pin, idle }
//   reversible: "Reverse Switch Direction" is offered (reverseValues()): 2- and 3-position switches and multi-position
//   switches; not a push button (a mode on "Released" would be on whenever nobody touches it)
//   channel: the channel the switch feeds now (null = none); pin: the pilot's own channel (setup.channels), null = automatic:
//   a switch without a mode has a channel only as the pilot's own (idle: all its positions are free).
//   The tab offers the channel only in the Custom model (radioWizardPanel.js channelChoices()); a preset shows it.
// knob:   { kind: 'knob', sw, key, knobs } (draft of all knobs, changed by setKnob() and setKnobStep())
export function openControl(state, view, sw) {
    const id = radioTemplateId(state.transmitter);
    const template = id && TEMPLATES[id];
    if (!template || !view) return null;
    const key = editKey(state);
    if (templateKnobs(template).some((e) => e.name === sw)) {
        // the knob a preset takes itself (OSD layouts on S1, presets.js presetKnobs()) is not the pilot's there
        if ((view.knobs || []).some((k) => k.sw === sw && k.locked)) return null;
        return { kind: 'knob', sw, key, knobs: sanitizeKnobs(template, state.knobs[id]) };
    }
    const row = isSwitch(findElement(template, sw)) && view.rows.find((r) => r.sw === sw);
    if (!row) return null;
    const pins = state.setup.channels ? sanitizeChannelPins(template, state.setup.channels[id]) : {};
    return {
        kind: 'switch', sw, key,
        cells: row.cells.map(({ pos, label, value, text }) => ({ pos, label, value, text })),
        reversible: ['2pos', '3pos', '6pos'].includes(row.type),
        latching3: row.type === '3pos',
        // ARM alone on a multi-position switch: the ARM channel is not that switch's to give away
        channel: row.armOnly === undefined ? row.channel || null : null,
        pin: Number.isInteger(pins[sw]) ? pins[sw] : null,
        idle: row.armOnly !== undefined || row.cells.every((cell) => cell.value === ''),
    };
}

// "Reverse Switch Direction": the chosen values of the dialog's positions in reverse order (Up <-> Down, 1 <-> 6), core
// cells included (the checks judge the result, the arm lock follows ARM). values: the choices so
// far per position (encoded, missing = the cell's own); returns a value for every position. Twice gives the start again.
export function reverseValues(dialog, values = {}) {
    const now = dialog.cells.map((cell) => (values[cell.pos] !== undefined ? values[cell.pos] : cell.value));
    const out = {};
    dialog.cells.forEach((cell, i) => { out[cell.pos] = now[now.length - 1 - i]; });
    return out;
}

// OK of a dialog. values: switch: chosen option per position; knob: the draft.
// Returns { status, state }: 'unchanged' (nothing chosen differently), 'stale' (transmitter, model or
// assignment are no longer those the dialog was opened with; nothing of it is taken) or 'changed'.
// With a preset the changes go into the preset's own changes (setup.presetChanges, presetCellChanges()): it stays a
// preset and keeps its channel saving (js/radioSetup/presets.js applyPresetChanges()). Whether the changed preset still
// fits its channels and its guards, the tab asks presetEditVerdict() before it takes the state; one that does not fit
// may go on as a Custom model (presetToCustom()). Knobs and sliders are the pilot's own in every model.
// channel (switch, Custom model only): the pilot's own channel ('' / null = automatic again), undefined = not touched.
// knownIds: the boxes the FC offers. A position of the preset that is free only because the FC leaves its mode out is the
// preset's own again when the pilot frees it, no change.
export function applyControl(state, dialog, values, channel = undefined, knownIds = null) {
    const id = radioTemplateId(state.transmitter);
    if (!id || editKey(state) !== dialog.key) return { status: 'stale', state };
    const template = TEMPLATES[id];
    if (dialog.kind === 'knob') {
        const before = sanitizeKnobs(template, state.knobs[id]);
        const after = { ...before };
        const entry = sanitizeKnobs(template, values)[dialog.sw];
        if (entry) after[dialog.sw] = entry;
        else delete after[dialog.sw];
        if (JSON.stringify(after[dialog.sw]) === JSON.stringify(before[dialog.sw])) return { status: 'unchanged', state };
        return { status: 'changed', state: { ...state, knobs: { ...state.knobs, [id]: after } } };
    }
    const changes = dialog.cells.filter((cell) => values[cell.pos] !== undefined && values[cell.pos] !== cell.value);
    const preset = wizardModelPreset(state.model);
    const pinsBefore = sanitizeChannelPins(template, state.setup.channels ? state.setup.channels[id] : null);
    const pinsAfter = channel === undefined || preset ? pinsBefore : setChannelPin(template, pinsBefore, dialog.sw, channel);
    const pinChanged = JSON.stringify(pinsAfter) !== JSON.stringify(pinsBefore);
    if (!changes.length && !pinChanged) return { status: 'unchanged', state };
    if (preset) {
        const before = presetChangesOf(state, id, preset);
        const own = resolveAssignment(template, presetProfile(id), PRESET_STAGE[preset]).cells[dialog.sw];
        const missing = modesNotOffered(knownIds);
        const chosen = ({ pos }) => {
            const value = own[pos] ? own[pos].value : null;
            return values[pos] === encodeCell(cellWithout(value, missing)) ? encodeCell(value) : values[pos];
        };
        const merged = changes.reduce((all, cell) => setCellOverride(template, PROFILES[id], all, dialog.sw, cell.pos, chosen(cell)), before);
        const after = presetCellChanges(id, preset, merged);
        if (JSON.stringify(after) === JSON.stringify(before)) return { status: 'unchanged', state };
        return { status: 'changed', state: withPresetChanges(state, id, preset, after) };
    }
    const overrides = changes.reduce((all, cell) => setCellOverride(template, PROFILES[id], all, dialog.sw, cell.pos, values[cell.pos]), state.setup.overrides[id]);
    const setup = { ...state.setup, overrides: { ...state.setup.overrides, [id]: overrides } };
    if (pinChanged) setup.channels = { ...(state.setup.channels || {}), [id]: pinsAfter };
    return { status: 'changed', state: { ...state, model: RADIO_WIZARD_MODEL_ASSIGNMENT, setup } };
}

// The pilot's changes on that preset of the template, {} = none.
export function presetChangesOf(state, templateId, preset) {
    const all = state.setup.presetChanges && state.setup.presetChanges[templateId];
    return presetCellChanges(templateId, preset, all ? all[preset] : null);
}

// The state with these changes on that preset of the template ({} = none).
export function withPresetChanges(state, templateId, preset, changes) {
    const own = { ...((state.setup.presetChanges && state.setup.presetChanges[templateId]) || {}) };
    if (Object.keys(changes).length) own[preset] = changes;
    else delete own[preset];
    return { ...state, setup: { ...state.setup, presetChanges: { ...(state.setup.presetChanges || {}), [templateId]: own } } };
}

// A preset with its changes as a Custom model ("continue as Custom"): the cells the preset shows (only
// what its file does, radioWizardPreset.js presetShownOverrides()), plus the changes, under the name the pilot gave the
// preset, so it can be saved again under it (the overwrite question then says which one). The core is the Custom model's own (the same
// profile: on the GX12 ARM on SA + SG as in the preset). The Custom model of this transmitter is replaced and no longer a
// copy of a saved one; the preset, its changes and its saved model stay as they are. null without a preset. knownIds: the
// boxes the FC offers, as for presetShownOverrides().
export function presetToCustom(state, knownIds = null) {
    const id = radioTemplateId(state.transmitter);
    const preset = wizardModelPreset(state.model);
    if (!id || !preset) return null;
    const overrides = presetShownOverrides(id, preset, presetChangesOf(state, id, preset), knownIds);
    const setup = {
        ...state.setup,
        overrides: { ...state.setup.overrides, [id]: overrides },
        names: { ...state.setup.names, [id]: normalizeName(state.setup.presetNames ? state.setup.presetNames[id] : '') },
        saved: { ...state.setup.saved, [id]: null },
    };
    return { ...state, model: RADIO_WIZARD_MODEL_ASSIGNMENT, setup };
}

// Errors of the generator's safety guards: a change that breaks one is refused, never made a Custom model by itself
export const PRESET_GUARD_CODES = Object.freeze(['CORE_ARM', 'ARM_TUNE', 'CORE_RTH', 'LAUNCH_EXCLUSIVE', 'RTH_PRIORITY', 'CORE_CHANNEL_RESERVED']);

// What a change of a preset's switches comes to, from the findings of the preset model before and after it:
//   { kind: 'ok' }                    no error the preset did not have before, or only ARM_COUNT: ARM on its way from one
//                                     place to another is on none or on two, the error stands until it is on one
//   { kind: 'refused', findings }     it breaks a safety guard: not taken
//   { kind: 'custom', findings }      it does not fit the preset's channels (levels, margins, lines, channels, a mode
//                                     the mode channel cannot carry): not taken, unless the pilot goes on as Custom
// findings: the new errors.
export function presetEditVerdict(before, after) {
    const key = (f) => `${f.code}|${f.text}`;
    const had = new Set((before || []).filter((f) => f.level === 'error').map(key));
    const fresh = (after || []).filter((f) => f.level === 'error' && f.code !== 'ARM_COUNT' && !had.has(key(f)));
    if (!fresh.length) return { kind: 'ok', findings: [] };
    return { kind: fresh.some((f) => PRESET_GUARD_CODES.includes(f.code)) ? 'refused' : 'custom', findings: fresh };
}

// The state after loading a model of the radio (js/radioWizardLoad.js, state 'done'); board: the radio
// of the card. The transmitter follows the card, the knobs are those of the card in both cases, and the model
// name of the file becomes the name. A Custom result replaces the Custom model of that transmitter, its own channels
// included (result.channels: the card's channels where they are not the automatic ones), and is a copy of no saved model:
// the pilot saves it himself. A preset leaves the Custom model as it is; it is a copy of the
// saved preset model of that name when there is one resting on the same preset (its knobs may differ: unsaved
// changes), else of none. The preset's switch changes are those the card has (result.changes, js/radioWizardLoad.js:
// a preset with changes is recognised as such) and replace those of that preset. null when the result does not fit that
// radio.
export function applyLoaded(state, result, board) {
    const row = radioForBoard(board, result.templateId);
    // its own template or the one made for it (js/radioSetup/rowTemplates.js)
    const id = row && radioTemplateId(row.id);
    if (!id || result.templateId !== id || !RADIO_WIZARD_MODELS.includes(result.model)) return null;
    const next = { ...state, transmitter: row.id, model: result.model, knobs: { ...state.knobs, [id]: sanitizeKnobs(TEMPLATES[id], result.knobs) } };
    const name = normalizeName(String(result.name ?? '').slice(0, CUSTOM_NAME_STORE_MAX));
    if (result.model !== RADIO_WIZARD_MODEL_ASSIGNMENT) {
        const entry = name ? findCustom(state.customs, id, name) : null;
        const saved = entry && entry.preset === result.model ? entry.name : null;
        return withPresetChanges({
            ...next,
            setup: {
                ...state.setup,
                presetNames: { ...state.setup.presetNames, [id]: saved || name },
                presetSaved: { ...state.setup.presetSaved, [id]: saved },
            },
        }, id, result.model, presetCellChanges(id, result.model, result.changes));
    }
    return {
        ...next,
        setup: {
            ...state.setup,
            overrides: { ...state.setup.overrides, [id]: sanitizeOverrides(TEMPLATES[id], PROFILES[id], result.overrides) },
            channels: { ...(state.setup.channels || {}), [id]: sanitizeChannelPins(TEMPLATES[id], result.channels) },
            names: { ...state.setup.names, [id]: name },
            saved: { ...state.setup.saved, [id]: null },
        },
    };
}

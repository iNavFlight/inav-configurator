'use strict';

// What the dialogs of the wizard may change and what becomes of it. Nothing changes before OK, so Cancel needs no undo.
// state: { transmitter (row of RADIOS), model ('assignment' = Custom, or a preset), setup, knobs, customs }; every function
// returns a new one.

import {
    TEMPLATES, presetProfile, BOX, LATCH_REQUIRED, modeById, isKnobMode, radioTemplateId, radioForBoard, isCustomRadio, findElement, isSwitch, templateKnobs, sanitizeKnobs,
    PRESET_STAGE, resolveAssignment, modesNotOffered, cellWithout, cellModes, isNavigation, knobArms, presetKnobs,
} from './radioSetup/index.js';
import { RADIO_WIZARD_MODEL_ASSIGNMENT, RADIO_WIZARD_MODELS, wizardModelPreset } from './radioWizard.js';
import { CUSTOM_NAME_STORE_MAX, encodeCell, decodeCell, sanitizeOverrides, setCellOverride, presetCellChanges, setChannelPin, sanitizeChannelPins } from './radioWizardPanel.js';
import { findCustom, presetChangesOf, withPresetChanges } from './radioWizardCustom.js';
import { normalizeName } from './radioSetup/util.js';
import { presetShownOverrides } from './radioWizardPreset.js';

// Modes to choose from, in the categories of the tab's list. shown: the rows of that list, so exactly what this FC offers.
// ARM is offered everywhere; validate.js checks where it goes.
export function modeGroups(shown, { knob = false } = {}) {
    const groups = [];
    (shown || []).forEach(({ id, name, section }) => {
        if (!modeById(id) || (knob && !isKnobMode(id))) return;
        let group = groups.find((g) => g.section === section);
        if (!group) groups.push(group = { section, modes: [] });
        group.modes.push({ value: String(id), label: name });
    });
    // The transition position of a VTOL switch needs both of its modes.
    const vtol = VTOL_MODES.map((id) => (shown || []).find((mode) => mode.id === id));
    if (!knob && vtol.every(Boolean)) {
        groups.find((g) => g.section === vtol[1].section).modes.push({ value: encodeCell(VTOL_MODES), label: vtol.map((mode) => mode.name).join(' + ') });
    }
    return groups;
}

// inav docs/MixerProfile.md, "RC mode settings": MIXER PROFILE 2 off / on = airplane / multirotor, MIXER TRANSITION on while
// the transition runs, together with the profile of the multirotor. Works with and without automatic transition.
const VTOL_MODES = Object.freeze([BOX.MIXER_PROFILE_2, BOX.MIXER_TRANSITION]);

// Switches with a mode that needs a switch that stays where it is put
export const latchingSwitches = (view) => view.rows
    .filter((row) => row.cells.some((cell) => cellModes(decodeCell(cell.value)).some((id) => LATCH_REQUIRED.includes(id)))).map((row) => row.sw);

// The navigation mode that takes over after the launch on a position with NAV LAUNCH, else null
export const modeAfterLaunch = (value) => {
    const modes = cellModes(decodeCell(value));
    return modes.includes(BOX.NAV_LAUNCH) ? modes.find(isNavigation) ?? null : null;
};
// The mode of a position that can start the motor on the ground (inav nav_overrides_motor_stop), else null
export const groundMotorMode = (value) => modeAfterLaunch(value) ?? (cellModes(decodeCell(value)).includes(BOX.NAV_POSHOLD) ? BOX.NAV_POSHOLD : null);

export const hasVtolMode = (value) => cellModes(decodeCell(value)).some((id) => VTOL_MODES.includes(id));

// "Set Up Manual VTOL Switch" needs three positions that hold nothing else, both modes on the FC (offered: box ids,
// null = all), and no other switch with one of them.
export function vtolOffered(dialog, view, offered = null) {
    return dialog.kind === 'switch' && dialog.latching3 && VTOL_MODES.every((id) => !offered || offered.includes(id))
        && dialog.cells.every((cell) => cellModes(decodeCell(cell.value)).every((id) => VTOL_MODES.includes(id)))
        && !view.rows.some((row) => row.sw !== dialog.sw && row.cells.some((cell) => hasVtolMode(cell.value)));
}

// Up airplane, Mid transition, Down multirotor. multirotorFirst: mixer profile 1 is the multirotor and profile 2 the
// airplane, against the usual order.
export function vtolValues(multirotorFirst = false) {
    const [profile2, transition] = VTOL_MODES;
    return multirotorFirst ? { 0: encodeCell(profile2), 1: encodeCell(transition), 2: '' } : { 0: '', 1: encodeCell(VTOL_MODES), 2: encodeCell(profile2) };
}

// Safety: places ("<element> <position>") where ARM sits on a control that cannot be left quickly to disarm, a
// multi-position switch, knob or slider. The tab shows a notice for each new one.
export function armOnSlowElement(state) {
    const id = radioTemplateId(state.transmitter);
    const template = id && TEMPLATES[id];
    if (!template) return [];
    const preset = wizardModelPreset(state.model);
    const cells = (preset ? presetChangesOf(state, id, preset) : state.setup.overrides[id]) || {};
    // The wizard itself never proposes ARM there, so the user's own cells are enough.
    const slow = template.inventory.filter((e) => e.type === '6pos')
        .flatMap((e) => Object.keys(cells[e.name] || {}).filter((pos) => cellModes(cells[e.name][pos]).includes(BOX.ARM)).map((pos) => `${e.name} ${pos}`));
    const owned = preset ? presetKnobs(template) : [];
    return slow.concat(knobArms(template, state.knobs[id]).filter((a) => !owned.includes(a.sw)).map((a) => `${a.sw} ${a.pos}`));
}

// before: armOnSlowElement() ahead of the change, [] for a loaded model file
export function armNoticeDue(before, state) {
    return armOnSlowElement(state).some((place) => !before.includes(place));
}

// Everything the choices of a dialog rest on, to notice that it changed while the dialog was open
export function editKey({ transmitter, model, setup, knobs }) {
    const template = radioTemplateId(transmitter);
    return JSON.stringify([transmitter, model, template && setup.overrides[template], template && knobs[template],
        template && setup.presetChanges ? setup.presetChanges[template] || null : null,
        template ? setup.channels[template] || null : null]);
}

// The dialog of a control of the drawing, null when there is nothing to set.
// pin: the channel the user chose, null = automatic. idle: all positions are free.
export function openControl(state, view, sw) {
    const id = radioTemplateId(state.transmitter);
    const template = id && TEMPLATES[id];
    if (!template || !view) return null;
    const key = editKey(state);
    if (templateKnobs(template).some((e) => e.name === sw)) {
        // The preset takes this knob itself.
        if ((view.knobs || []).some((k) => k.sw === sw && k.locked)) return null;
        return { kind: 'knob', sw, key, knobs: sanitizeKnobs(template, state.knobs[id]) };
    }
    const row = isSwitch(findElement(template, sw)) && view.rows.find((r) => r.sw === sw);
    if (!row) return null;
    const pins = sanitizeChannelPins(template, state.setup.channels[id]);
    return {
        kind: 'switch', sw, key,
        cells: row.cells.map(({ pos, label, value, text }) => ({ pos, label, value, text })),
        // Not a push button: a mode on "Released" would be on whenever nobody touches it.
        reversible: ['2pos', '3pos', '6pos'].includes(row.type),
        latching3: row.type === '3pos',
        // ARM alone on a multi-position switch: the ARM channel is not that switch's to give away.
        channel: row.armOnly === undefined ? row.channel || null : null,
        pin: Number.isInteger(pins[sw]) ? pins[sw] : null,
        idle: row.armOnly !== undefined || row.cells.every((cell) => cell.value === ''),
    };
}

// "Reverse Switch Direction". values: the choices so far per position, missing = the cell's own. ARM and the other core
// modes move too, the arm lock follows ARM.
export function reverseValues(dialog, values = {}) {
    const now = dialog.cells.map((cell) => (values[cell.pos] !== undefined ? values[cell.pos] : cell.value));
    const out = {};
    dialog.cells.forEach((cell, i) => { out[cell.pos] = now[now.length - 1 - i]; });
    return out;
}

// OK of a dialog. values: chosen option per position of a switch, or the draft of all knobs. 'stale': the model is no longer
// the one the dialog was opened with, nothing is taken.
// The caller has to ask presetEditVerdict() before it takes a changed preset.
// channel (Custom model only): '' or null = automatic again, undefined = not touched.
// knownIds: the boxes the FC offers. A position of a preset that is free only because the FC lacks its mode is no change.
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
    const pinsBefore = sanitizeChannelPins(template, state.setup.channels[id]);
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
        const merged = changes.reduce((all, cell) => setCellOverride(template, all, dialog.sw, cell.pos, chosen(cell)), before);
        const after = presetCellChanges(id, preset, merged);
        if (JSON.stringify(after) === JSON.stringify(before)) return { status: 'unchanged', state };
        return { status: 'changed', state: withPresetChanges(state, id, preset, after) };
    }
    const overrides = changes.reduce((all, cell) => setCellOverride(template, all, dialog.sw, cell.pos, values[cell.pos]), state.setup.overrides[id]);
    const setup = { ...state.setup, overrides: { ...state.setup.overrides, [id]: overrides } };
    if (pinChanged) setup.channels = { ...state.setup.channels, [id]: pinsAfter };
    return { status: 'changed', state: { ...state, model: RADIO_WIZARD_MODEL_ASSIGNMENT, setup } };
}

// "Continue as Custom": replaces the Custom model of this transmitter by the preset with its changes, under the name the
// user gave the preset. The preset itself stays as it is.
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

// Safety guards of the generator: a change that breaks one is refused and not offered as a Custom model either.
const PRESET_GUARD_CODES = Object.freeze(['CORE_ARM', 'ARM_TUNE', 'CORE_RTH', 'LAUNCH_EXCLUSIVE', 'RTH_PRIORITY', 'CORE_CHANNEL_RESERVED']);

// before, after: findings of the preset model. 'custom': the change does not fit the preset's channels and is taken only
// as a Custom model. ARM_COUNT does not count: while ARM is moved it is on no place or on two, and the error stays shown.
export function presetEditVerdict(before, after) {
    const key = (f) => `${f.code}|${f.text}`;
    const had = new Set((before || []).filter((f) => f.level === 'error').map(key));
    const fresh = (after || []).filter((f) => f.level === 'error' && f.code !== 'ARM_COUNT' && !had.has(key(f)));
    if (!fresh.length) return { kind: 'ok', findings: [] };
    return { kind: fresh.some((f) => PRESET_GUARD_CODES.includes(f.code)) ? 'refused' : 'custom', findings: fresh };
}

// The state after loading a model from the card of a radio (board); the transmitter follows the card. A Custom result is a
// copy of no saved model, a preset becomes one of the saved preset model of its name. A custom radio has no board of its
// own and no presets. null when the result does not fit the radio.
export function applyLoaded(state, result, board) {
    const own = isCustomRadio(state.transmitter) && result.templateId === state.transmitter;
    const transmitter = own ? state.transmitter : radioForBoard(board, result.templateId)?.id;
    const id = own ? transmitter : transmitter && radioTemplateId(transmitter);
    if (!id || result.templateId !== id || !(own ? [RADIO_WIZARD_MODEL_ASSIGNMENT] : RADIO_WIZARD_MODELS).includes(result.model)) return null;
    const next = { ...state, transmitter, model: result.model, knobs: { ...state.knobs, [id]: sanitizeKnobs(TEMPLATES[id], result.knobs) } };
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
            overrides: { ...state.setup.overrides, [id]: sanitizeOverrides(TEMPLATES[id], result.overrides) },
            channels: { ...state.setup.channels, [id]: sanitizeChannelPins(TEMPLATES[id], result.channels) },
            names: { ...state.setup.names, [id]: name },
            saved: { ...state.setup.saved, [id]: null },
        },
    };
}

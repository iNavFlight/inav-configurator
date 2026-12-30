'use strict';

// View model and apply logic of the Modes & Radio Wizard panel in the Modes tab (tabs/auxiliary.js).
// Pure: no DOM, no FC, no MSP. The tab renders what this returns, moves the planned ranges into
// its own sliders and writes the EdgeTX text to a file; nothing here reaches the flight controller.
//
// Findings: { level: 'error' | 'warn' | 'info', code, text, i18n? }. Core findings carry the English
// text of js/radioSetup/; findings made here also carry i18n: { key, params } for the tab.

import {
    TEMPLATES, PROFILES, presetProfile, ACRO, modeById, modeName, isSwitch,
    buildModeRanges, toFcModeRanges, validateStage, validateProfile, generateEdgetxModel,
    MAX_MODE_ACTIVATION_CONDITION_COUNT, FIRST_AUX_CHANNEL, DEFAULT_RCMAP, DEFAULT_MODEL_NAME,
    generatePresetModel, PRESET_STAGE, resolveAssignment, armPlace, ARM_CHANNEL_KEY, RC_CHANNEL_COUNT, WIZARD_PLATFORMS,
} from './radioSetup/index.js';
import { isObject } from './radioSetup/util.js';

// The Custom model of every transmitter (cell changes, name, which saved model it is a copy of), separate
// from RADIO_WIZARD_STORE_KEY (js/radioWizard.js) so that state shape stays as it is. Saved Custom
// models: js/radioWizardCustom.js.
export const RADIO_WIZARD_SETUP_STORE_KEY = 'radioWizardSetup';
// A Custom model is the fixed core plus the pilot's cells. Inside it is the empty stage of
// js/radioSetup/profiles.js; the other stages are only used by the presets (PRESET_STAGE) and are not
// offered. Only the switches that carry a mode in the Custom model get a channel behind the core
// (channelMap() with the layout of radioWizardKnobs.js assignmentModel()).
export const CUSTOM_STAGE = 'none';
// Longest name kept from the store or a model file; what fits the radio is js/radioWizardCustom.js's business.
export const CUSTOM_NAME_STORE_MAX = 64;

// A cell the user may change: any position of a switch of the template, the core's included; validate.js and
// presets.js check the result (ARM_COUNT, ARM_NOT_LATCHING, ARM_PAIR, ...). profile stays in the signature for the
// callers.
export function isEditableCell(template, profile, sw, pos) {
    const element = template.inventory.find((e) => e.name === sw);
    return isSwitch(element) && Number.isInteger(pos) && pos >= 0 && pos < element.positions.length;
}

// What a user cell may hold: free (null), ACRO (no mode, shown as such), one mode or several modes; ARM too, wherever the
// pilot wants it: whether that place is allowed is a check (validate.js), no refusal here.
function isAllowedValue(value) {
    const allowedId = (id) => Number.isInteger(id) && modeById(id) !== null;
    if (value === null || value === ACRO) return true;
    if (Array.isArray(value)) return value.length > 0 && value.every(allowedId);
    return allowedId(value);
}

// Cell value <-> option value: null '' / ACRO 'ACRO' / id '12' / several ids '12+28'.
export function encodeCell(value) {
    if (value === null || value === undefined) return '';
    if (value === ACRO) return ACRO;
    return Array.isArray(value) ? value.join('+') : String(value);
}

export function decodeCell(text) {
    if (text === '' || text === null || text === undefined) return null;
    if (text === ACRO) return ACRO;
    const ids = String(text).split('+').map(Number);
    if (ids.some((id) => !Number.isInteger(id))) return undefined;
    return ids.length === 1 ? ids[0] : ids;
}

export function cellText(value) {
    if (value === null || value === undefined) return '';
    if (value === ACRO) return ACRO;
    return (Array.isArray(value) ? value : [value]).map(modeName).join(' + ');
}

// Stored overrides of one transmitter, reduced to cells of switches of the template with allowed values.
export function sanitizeOverrides(template, profile, raw) {
    const out = {};
    if (!isObject(raw)) return out;
    Object.keys(raw).forEach((sw) => {
        if (!isObject(raw[sw])) return;
        Object.keys(raw[sw]).forEach((key) => {
            const pos = Number(key);
            const value = raw[sw][key];
            if (!isEditableCell(template, profile, sw, pos) || !isAllowedValue(value)) return;
            out[sw] = out[sw] || {};
            out[sw][pos] = Array.isArray(value) ? value.slice() : value;
        });
    });
    return out;
}

// Overrides that show on the Custom model (CUSTOM_STAGE) exactly what a stage with these overrides
// shows: every cell the stage fills and the overrides leave alone becomes an override. A cell the
// overrides set free stays free. Channels, ranges and the radio file stay the same (the same switches
// carry a mode, and only those get a channel in the Custom model).
export function foldStage(templateId, stage, overrides = {}) {
    const template = TEMPLATES[templateId];
    const profile = PROFILES[templateId];
    const out = sanitizeOverrides(template, profile, overrides);
    if (!template || !profile || !profile.stages[stage] || stage === CUSTOM_STAGE) return out;
    const { cells } = resolveAssignment(template, profile, stage);
    Object.keys(cells).forEach((sw) => cells[sw].forEach((cell, pos) => {
        if (!cell || cell.src !== 'stage' || (out[sw] && Object.prototype.hasOwnProperty.call(out[sw], pos))) return;
        const value = Array.isArray(cell.value) ? cell.value.slice() : cell.value;
        const kept = sanitizeOverrides(template, profile, { [sw]: { [pos]: value } });
        if (!kept[sw]) return;
        out[sw] = out[sw] || {};
        out[sw][pos] = kept[sw][pos];
    }));
    return out;
}

// The pilot's changes on one preset of a template: editable cells (sanitizeOverrides()) whose modes differ from the
// preset's stage, so a cell set back to the preset's own value is no change any more.
export function presetCellChanges(templateId, preset, raw) {
    const template = TEMPLATES[templateId];
    const profile = presetProfile(templateId);
    const stage = PRESET_STAGE[preset];
    if (!template || !profile || !stage) return {};
    const { cells } = resolveAssignment(template, profile, stage);
    const changes = sanitizeOverrides(template, profile, raw);
    const out = {};
    Object.keys(changes).forEach((sw) => Object.keys(changes[sw]).forEach((pos) => {
        const cell = cells[sw][pos];
        if (encodeCell(cell ? cell.value : null) === encodeCell(changes[sw][pos])) return;
        out[sw] = out[sw] || {};
        out[sw][pos] = changes[sw][pos];
    }));
    return out;
}

// { <preset>: changes } of a template, each through presetCellChanges(); presets without a change are left out.
export function sanitizePresetChanges(templateId, raw) {
    const out = {};
    if (!isObject(raw)) return out;
    Object.keys(PRESET_STAGE).forEach((preset) => {
        const changes = presetCellChanges(templateId, preset, raw[preset]);
        if (Object.keys(changes).length) out[preset] = changes;
    });
    return out;
}

const storedText = (value) => (typeof value === 'string' ? value.slice(0, CUSTOM_NAME_STORE_MAX) : '');

// The Custom model of every transmitter: { overrides, names, saved }, each { <TEMPLATES key>: ... }.
//   overrides: cell changes on CUSTOM_STAGE;  names: name as typed ('' = none);  saved: name of the saved
//   Custom model this is a copy of, null = none (js/radioWizardCustom.js checks that it still exists).
// The preset being worked on, of every transmitter: { presetNames, presetSaved }, the same for a preset (its
//   name as typed, the saved preset model it is a copy of); which preset it is, is the model choice.
//   presetChanges: { <TEMPLATES key>: { <preset>: overrides } }, the pilot's switch changes on each preset (cells as the
//   overrides, sanitizeOverrides(); js/radioSetup/presets.js applyPresetChanges() builds them into the preset).
//   channels: { <TEMPLATES key>: { <switch>: channel } }, the pilot's own channel of a switch in the Custom model
//   (sanitizeChannelPins(); radioSetup.js channelMap() layout.pins), {} = every channel automatic. Presets have none.
// Unknown or broken parts fall back to defaults.
export function normalizeWizardSetup(stored) {
    const state = isObject(stored) ? stored : {};
    const storedOverrides = isObject(state.overrides) ? state.overrides : {};
    const storedNames = isObject(state.names) ? state.names : {};
    const storedSaved = isObject(state.saved) ? state.saved : {};
    const storedPresetNames = isObject(state.presetNames) ? state.presetNames : {};
    const storedPresetSaved = isObject(state.presetSaved) ? state.presetSaved : {};
    const storedPresetChanges = isObject(state.presetChanges) ? state.presetChanges : {};
    const storedChannels = isObject(state.channels) ? state.channels : {};
    const savedName = (value) => (typeof value === 'string' && value.trim() ? storedText(value) : null);
    const overrides = {};
    const names = {};
    const saved = {};
    const presetNames = {};
    const presetSaved = {};
    const presetChanges = {};
    const channels = {};
    Object.keys(TEMPLATES).forEach((id) => {
        overrides[id] = sanitizeOverrides(TEMPLATES[id], PROFILES[id], storedOverrides[id]);
        names[id] = storedText(storedNames[id]);
        saved[id] = savedName(storedSaved[id]);
        presetNames[id] = storedText(storedPresetNames[id]);
        presetSaved[id] = savedName(storedPresetSaved[id]);
        presetChanges[id] = sanitizePresetChanges(id, storedPresetChanges[id]);
        channels[id] = sanitizeChannelPins(TEMPLATES[id], storedChannels[id]);
    });
    return { overrides, names, saved, presetNames, presetSaved, presetChanges, channels };
}

// New overrides with the cell set to the chosen option (encoded as by encodeCell). The choice is
// stored as is, also '' (= cell explicitly free). A core cell or an unknown value leaves the
// overrides unchanged.
export function setCellOverride(template, profile, overrides, sw, pos, encoded) {
    const value = decodeCell(encoded);
    const next = sanitizeOverrides(template, profile, overrides);
    if (value === undefined || !isEditableCell(template, profile, sw, pos) || !isAllowedValue(value)) {
        return next;
    }
    next[sw] = next[sw] || {};
    next[sw][pos] = value;
    return next;
}

// Findings shown for the chosen stage: the stage's own findings, plus the profile-wide ones
// (core differing between stages, no switches). An element whose output values are not verified
// (UNVERIFIED, info in the core) is an error here: its ranges rest on assumed values, so they
// must not reach the FC. layout as in channelMap().
export function wizardFindings(template, profile, stage, overrides = {}, layout = null) {
    const out = validateStage(template, profile, stage, overrides, layout).map((f) => {
        if (f.code !== 'UNVERIFIED') return f;
        return { level: 'error', code: f.code, text: f.text, i18n: { key: 'auxiliaryRadioWizardUnverified', params: [f.text] } };
    });
    validateProfile(template, profile, overrides, layout)
        .filter((f) => f.code === 'CORE_DIFFERS' || f.stage === undefined)
        .forEach((f) => out.push(f));
    return out;
}

// Mode ranges as the preview shows them.
export function previewRanges(ranges) {
    return ranges.map((r) => ({ id: r.id, name: modeName(r.id), channel: r.channel, sw: r.sw, start: r.range.start, end: r.range.end }));
}

const hasError = (findings) => findings.some((f) => f.level === 'error');

// Row fields of an element with steps that carries ARM (radioSetup.js armPlace() stepped): channels = the ARM channel and the
// element's own; without an own one channel is the ARM channel and armOnly the ARM position, since that channel only tells
// armed or not. arm: { pos, channel }, null = no ARM there; own: the element's channel or null.
export function steppedArm(arm, own) {
    if (!arm) return {};
    return own ? { channels: [own, arm.channel].sort((a, b) => a - b) } : { channel: arm.channel, channels: [arm.channel], armOnly: arm.pos };
}

// Everything the panel shows for a transmitter and its overrides. stage: CUSTOM_STAGE for a Custom
// model, the stage of a preset (PRESET_STAGE) for its view.
//   rows:     one per switch; switches with a channel first (by channel), then the free ones in
//             inventory order. cells: { pos, label, value (encoded), text, src, locked }
//   ranges:   preview, { id, name, channel (1-based), sw, start, end }
//   fcRanges: the same ranges in the shape of FC.MODE_RANGES
// layout: as for channelMap().
// profile: the proposal (profiles.js platformProfile() for the FC's platform), default the transmitter's.
// Every cell is editable (locked false); src 'core' marks what the proposal filled in.
export function buildWizardView({ transmitter, stage = CUSTOM_STAGE, overrides = {}, layout = null, profile: proposal = null }) {
    const template = TEMPLATES[transmitter];
    const profile = proposal || (stage === CUSTOM_STAGE ? PROFILES[transmitter] : presetProfile(transmitter));
    if (!template || !profile) {
        throw new Error(`Unknown transmitter "${transmitter}"`);
    }
    const built = buildModeRanges(template, profile, stage, overrides, layout);
    const place = armPlace(template, built.assignment.cells, (layout && layout.knobArm) || []);
    const pair = place && place.pair;
    const rows = template.inventory.filter(isSwitch).map((element, order) => ({
        sw: element.name,
        type: element.type,
        channel: built.channels[element.name] || null,
        ...steppedArm(place && place.stepped && place.sw === element.name ? { pos: place.pos, channel: built.channels[ARM_CHANNEL_KEY] } : null, built.channels[element.name] || null),
        order,
        cells: element.positions.map((label, pos) => {
            const cell = built.assignment.cells[element.name][pos];
            const value = cell ? cell.value : null;
            // ARM of a button pair: "ARM (with SG)" on SA
            const partner = pair && pair.includes(element.name) && pos === place.pos ? pair.find((sw) => sw !== element.name) : null;
            return {
                pos, label, value: encodeCell(value), text: cellText(value),
                src: cell ? cell.src : null, locked: false, ...(partner ? { pair: partner } : {}),
            };
        }),
    }));
    rows.sort((a, b) => (a.channel || Infinity) - (b.channel || Infinity) || a.order - b.order);
    const findings = wizardFindings(template, profile, stage, overrides, layout);
    return {
        transmitter,
        stage,
        rows,
        findings,
        hasErrors: hasError(findings),
        ranges: previewRanges(built.ranges),
        fcRanges: toFcModeRanges(built.ranges),
    };
}

// What "Apply Settings to Flight Controller" puts into the tab's sliders, checked against the connected FC.
//   knownIds:          box permanent ids that have a row in the tab (FC.AUX_CONFIG_IDS)
//   currentModeRanges: FC.MODE_RANGES; ranges of ids without a row are kept by the tab's Save
//   auxChannelCount:   AUX channels the tab offers (FC.RC.active_channels - 4)
//   slotCount:         mode range slots of the FC (FC.MODE_RANGES.length), 0 = unknown
//   rangeLogic:        mode_range_logic_operator of the FC, "OR" | "AND", null = not read. With AND a mode is
//                      on only while all of its ranges match (firmware src/main/fc/rc_modes.c:276-279), so one
//                      with several, such as RTH on two switches, would not come on with one of them.
// Returns { ok, ranges, wanted, findings, preserved }. wanted: the ranges this FC can take, also
// while ok is false. ranges is the complete new slider content (every
// range of a mode with a row is replaced, so no old ARM or duplicate survives); it is empty when
// ok is false. A mode the FC does not offer is reported and left out, never silently dropped.
export function planApply({ view, knownIds = [], currentModeRanges = [], auxChannelCount = 0, slotCount = 0, rangeLogic = 'OR' }) {
    const known = new Set(knownIds);
    const findings = [];
    const applicable = [];
    view.fcRanges.forEach((r) => {
        const channel = r.auxChannelIndex + FIRST_AUX_CHANNEL;
        const name = modeName(r.id);
        if (!known.has(r.id)) {
            findings.push({
                level: 'warn', code: 'MODE_NOT_ON_FC',
                text: `${name} is not available on this flight controller (CH${channel} ${r.range.start}-${r.range.end}); this range is not applied`,
                i18n: { key: 'auxiliaryRadioWizardModeMissing', params: [name, channel, r.range.start, r.range.end] },
            });
            return;
        }
        if (r.auxChannelIndex >= auxChannelCount) {
            findings.push({
                level: 'error', code: 'CHANNEL_NOT_AVAILABLE',
                text: `${name} needs CH${channel}, the receiver provides ${auxChannelCount + FIRST_AUX_CHANNEL - 1} channels`,
                i18n: { key: 'auxiliaryRadioWizardChannelMissing', params: [name, channel, auxChannelCount + FIRST_AUX_CHANNEL - 1] },
            });
            return;
        }
        applicable.push({ id: r.id, auxChannelIndex: r.auxChannelIndex, range: { start: r.range.start, end: r.range.end } });
    });

    const preserved = currentModeRanges.filter((r) => !known.has(r.id)).length;
    const limit = slotCount > 0 ? slotCount : MAX_MODE_ACTIVATION_CONDITION_COUNT;
    const total = applicable.length + preserved;
    if (total > limit) {
        findings.push({
            level: 'error', code: 'TOO_MANY_RANGES',
            text: `${total} mode ranges needed (${preserved} of them kept for modes without a row), the flight controller holds ${limit}; nothing is applied`,
            i18n: { key: 'auxiliaryRadioWizardTooManyRanges', params: [total, preserved, limit] },
        });
    }
    const ids = view.fcRanges.map((r) => r.id).filter((id) => known.has(id));
    const several = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].map(modeName).join(', ');
    if (several && rangeLogic !== 'OR') {
        const unread = rangeLogic === null;
        findings.push({
            level: 'error', code: 'RANGE_LOGIC',
            text: `${several}: several ranges, but mode_range_logic_operator is ${unread ? 'not read' : rangeLogic}`,
            i18n: { key: unread ? 'auxiliaryRadioWizardRangeLogicUnread' : 'auxiliaryRadioWizardRangeLogicAnd', params: [several] },
        });
    }
    const ok = !view.hasErrors && !hasError(findings);
    return { ok, ranges: ok ? applicable : [], wanted: applicable, findings, preserved };
}

// FC.RC_MAP (index = stick A, E, R, T; value = channel) -> stick letters in channel order, as the
// Receiver tab shows it (tabs/receiver.js strBuffer). null when missing or not a permutation.
export function rcMapToString(rcMap) {
    const letters = ['A', 'E', 'R', 'T'];
    if (!Array.isArray(rcMap) || rcMap.length !== letters.length) return null;
    const buffer = [];
    for (let i = 0; i < letters.length; i++) {
        const channel = rcMap[i];
        if (!Number.isInteger(channel) || channel < 0 || channel >= letters.length || buffer[channel]) return null;
        buffer[channel] = letters[i];
    }
    return buffer.join('');
}

// EdgeTX model for the current setup. ok = the file may be written: a path exists and neither the
// generator nor the wizard (view) lists an error. fileName = last part of path, for the dialog.
// modelName: the craft name of the FC (MSP_NAME); empty or missing falls back to the default name.
// layout, knobs: as for generateEdgetxModel(); the view must be built with the same ones.
// board: board of the chosen row of the dropdown (the T15 rows differ in their file), null = the template's.
// A radio of the pilot's own without radio.yml (template.noModelFile, js/radioSetup/customRadios.js) gets no file:
// ok false, noFile true, no findings; the tab shows the table to set the radio up by hand instead. One whose board's
// schema is not checked (template.schemaUnchecked) gets the warning SCHEMA_UNCHECKED; the switch types are still
// compared with its radio.yml before anything is written (js/radioSetup/radioSd.js).
// profile: the core proposal the view was built with (radioWizardKnobs.js assignmentModel()), null = PROFILES of the
// transmitter (generateEdgetxModel()).
export function edgetxExport({ view, overrides = {}, rcMap = null, existingFiles = [], modelName = '', layout = null, knobs = [], board = null, profile = null }) {
    const rcmap = rcMapToString(rcMap);
    const template = TEMPLATES[view.transmitter];
    if (template && template.noModelFile) {
        return { ok: false, noFile: true, path: null, fileName: null, rcmap: rcmap || DEFAULT_RCMAP, yaml: null, modelName: '', findings: [] };
    }
    const result = generateEdgetxModel({
        template: TEMPLATES[view.transmitter], profile: profile || undefined, stage: view.stage, overrides, rcmap: rcmap || DEFAULT_RCMAP, existingFiles, layout, knobs, board,
        modelName: String(modelName || '').trim() || DEFAULT_MODEL_NAME,
    });
    const schema = template.schemaUnchecked ? [{
        level: 'warn', code: 'SCHEMA_UNCHECKED',
        text: `The model file schema of the board ${template.edgetxRadioBoard} is not checked; it is written as for ${template.edgetxBoard}`,
        i18n: { key: 'auxiliaryRadioWizardSchemaUnchecked', params: [template.edgetxRadioBoard, template.edgetxBoard] },
    }] : [];
    const { findings, file } = finishExport(result, rcmap, schema);
    return { ok: Boolean(file.path) && !hasError(findings) && !view.hasErrors, ...file, findings };
}

// What both exports return about the file: the generator's findings plus extra and the note RCMAP_DEFAULT when the
// FC's stick order is unknown (rcmap null); file = { path, fileName, rcmap, yaml, modelName }.
function finishExport(result, rcmap, extra = []) {
    const findings = result.findings.concat(extra);
    if (!rcmap) {
        findings.push({
            level: 'info', code: 'RCMAP_DEFAULT',
            text: `Stick order of the flight controller unknown; the model uses ${DEFAULT_RCMAP}`,
            i18n: { key: 'auxiliaryRadioWizardRcMapDefault', params: [DEFAULT_RCMAP] },
        });
    }
    const path = result.path;
    return {
        findings,
        file: {
            path,
            fileName: path ? path.slice(path.lastIndexOf('/') + 1) : null,
            rcmap: rcmap || DEFAULT_RCMAP,
            yaml: result.yaml,
            modelName: result.name,
        },
    };
}

// Channel-saving preset model ('maidenTuning' | 'flightNav') for a transmitter: EdgeTX text plus the
// mode ranges that belong to it. The result has the view fields planApply() reads (fcRanges,
// hasErrors), so both models take the same way to the FC. ok = the file may be written.
//   reservedChannels: the RC channels something else uses (js/radioSetup/reserved.js), never used.
//   voice:            id of the voice that announces the flight modes (js/radioSetup/voices.js), false = none.
//   rcMap, existingFiles, modelName: as for edgetxExport().
//   knobs, knobArm:   assigned knobs and sliders and their ARM steps, as for generatePresetModel().
//   board:            as for edgetxExport().
//   arming:           { airplane, motorStop, autoArm } of the FC for the button chain, null = not read (generatePresetModel).
//   changes:          the pilot's switch changes on the preset (presetCellChanges()), {} = the preset as it is.
//   knownIds:         the box permanent ids the FC offers, null = not known (presets.js modesNotOffered()).
// The result also has tuning: { selectChannel, valueChannel } of the in-flight tuning (the FC gets its adjustment
// ranges), null without, and chain: { button, commands }, null without.
export function presetExport({
    transmitter, preset, reservedChannels = [], voice = false, rcMap = null, existingFiles = [], modelName = '', knobs = [], board = null,
    arming = null, changes = {}, knownIds = null, knobArm = [],
}) {
    const rcmap = rcMapToString(rcMap);
    const result = generatePresetModel({
        template: TEMPLATES[transmitter], preset, reservedChannels, voice, rcmap: rcmap || DEFAULT_RCMAP, existingFiles, knobs, board, arming, changes, knownIds, knobArm,
        modelName: String(modelName || '').trim() || DEFAULT_MODEL_NAME,
    });
    const { findings, file } = finishExport(result, rcmap);
    const hasErrors = hasError(findings);
    return {
        transmitter,
        preset,
        stage: PRESET_STAGE[preset] || null,
        ok: Boolean(file.path) && Boolean(result.yaml) && !hasErrors,
        hasErrors,
        ...file,
        channels: result.channels,
        tuning: result.tuning,
        chain: result.chain,
        ranges: previewRanges(result.modeRanges),
        fcRanges: toFcModeRanges(result.modeRanges),
        findings,
    };
}

// --- the pilot's own channel of a switch (Custom model) ----------------------------------------------------------------
// Stored channels of one transmitter: { <switch>: channel }, switches of the template with a channel CH5..CH16; anything
// else is dropped (automatic). Whether something else or another switch uses the channel is a check
// (validate.js CHANNEL_RESERVED / CHANNEL_TAKEN), no refusal here.
export function sanitizeChannelPins(template, raw) {
    const out = {};
    if (!template || !isObject(raw)) return out;
    Object.keys(raw).forEach((sw) => {
        const ch = raw[sw];
        if (isSwitch(template.inventory.find((e) => e.name === sw)) && Number.isInteger(ch) && ch >= FIRST_AUX_CHANNEL && ch <= RC_CHANNEL_COUNT) {
            out[sw] = ch;
        }
    });
    return out;
}

// New channels with the switch set to channel (null / '' = automatic again)
export function setChannelPin(template, pins, sw, channel) {
    const next = sanitizeChannelPins(template, pins);
    const ch = channel === null || channel === '' ? null : Number(channel);
    if (ch === null) delete next[sw];
    else if (Number.isInteger(ch)) Object.assign(next, sanitizeChannelPins(template, { [sw]: ch }));
    return next;
}

// The channel dropdown of a switch in the dialog: [{ value, channel, reason }] for CH5 up to the last channel of the link
// (lastChannel), value '' = automatic. reason null = free to choose; 'servo' = a servo rule or
// something else on the FC uses it (avoid), 'pinned' = the pilot gave it to another switch: shown, but not offered (disabled). A channel
// an automatic switch holds is offered: that switch moves on (channelMap()).
export function channelChoices({ sw, pins = {}, avoid = [], lastChannel = RC_CHANNEL_COUNT, pair = null }) {
    const last = Math.min(RC_CHANNEL_COUNT, Number.isInteger(lastChannel) ? lastChannel : RC_CHANNEL_COUNT);
    const mates = pair && pair.includes(sw) ? pair : [sw];
    const others = new Set(Object.keys(pins).filter((other) => !mates.includes(other)).map((other) => pins[other]));
    const out = [{ value: '', channel: null, reason: null }];
    for (let ch = FIRST_AUX_CHANNEL; ch <= last; ch++) {
        out.push({ value: String(ch), channel: ch, reason: avoid.includes(ch) ? 'servo' : (others.has(ch) ? 'pinned' : null) });
    }
    return out;
}

// Whether the Model dropdown offers the presets: they are the IFWG fixed-wing presets, so only for a fixed wing, or while
// the platform is not known (no FC; the tab then says that they are for fixed wings only). platform: profiles.js
// wizardPlatform().
export function presetsOffered(platform) {
    return platform === null || platform === undefined || platform === WIZARD_PLATFORMS.airplane;
}

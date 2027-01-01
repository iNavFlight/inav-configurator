'use strict';

// View model and apply logic of the wizard panel in the Modes tab. Nothing here reaches the flight controller: the tab
// moves the planned ranges into its own sliders.
// Findings: { level: 'error' | 'warn' | 'info', code, text (English), i18n?: { key, params } }

import {
    TEMPLATES, PROFILES, presetProfile, ACRO, modeById, modeName, isSwitch,
    buildModeRanges, toFcModeRanges, validateStage, validateProfile, generateEdgetxModel,
    MAX_MODE_ACTIVATION_CONDITION_COUNT, FIRST_AUX_CHANNEL, DEFAULT_RCMAP, DEFAULT_MODEL_NAME,
    generatePresetModel, PRESET_STAGE, resolveAssignment, armPlace, ARM_CHANNEL_KEY, RC_CHANNEL_COUNT, WIZARD_PLATFORMS,
} from './radioSetup/index.js';
import { isObject } from './radioSetup/util.js';

export const RADIO_WIZARD_SETUP_STORE_KEY = 'radioWizardSetup';
// The empty stage of js/radioSetup/profiles.js: a Custom model is the core plus the user's cells. The other stages belong to
// the presets.
export const CUSTOM_STAGE = 'none';
// Longest name kept from the store or a model file, not the limit of the radio
export const CUSTOM_NAME_STORE_MAX = 64;

// Also the cells of the core (ARM, RTH, stabilisation): validate.js and presets.js check the result.
export function isEditableCell(template, sw, pos) {
    const element = template.inventory.find((e) => e.name === sw);
    return isSwitch(element) && Number.isInteger(pos) && pos >= 0 && pos < element.positions.length;
}

// Free (null), ACRO, one mode or several. ARM too: whether its place is allowed is checked by validate.js.
function isAllowedValue(value) {
    const allowedId = (id) => Number.isInteger(id) && modeById(id) !== null;
    if (value === null || value === ACRO) return true;
    if (Array.isArray(value)) return value.length > 0 && value.every(allowedId);
    return allowedId(value);
}

// Option value: null '', ACRO 'ACRO', id '12', several ids '12+28'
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

// overrides: { <switch>: { <position>: value } }
export function sanitizeOverrides(template, raw) {
    const out = {};
    if (!isObject(raw)) return out;
    Object.keys(raw).forEach((sw) => {
        if (!isObject(raw[sw])) return;
        Object.keys(raw[sw]).forEach((key) => {
            const pos = Number(key);
            const value = raw[sw][key];
            if (!isEditableCell(template, sw, pos) || !isAllowedValue(value)) return;
            out[sw] = out[sw] || {};
            out[sw][pos] = Array.isArray(value) ? value.slice() : value;
        });
    });
    return out;
}

// Overrides that show on the Custom model exactly what a stage with these overrides shows, with the same channels, ranges
// and radio file
export function foldStage(templateId, stage, overrides = {}) {
    const template = TEMPLATES[templateId];
    const profile = PROFILES[templateId];
    const out = sanitizeOverrides(template, overrides);
    if (!template || !profile || !profile.stages[stage] || stage === CUSTOM_STAGE) return out;
    const { cells } = resolveAssignment(template, profile, stage);
    Object.keys(cells).forEach((sw) => cells[sw].forEach((cell, pos) => {
        if (!cell || cell.src !== 'stage' || (out[sw] && Object.prototype.hasOwnProperty.call(out[sw], pos))) return;
        const value = Array.isArray(cell.value) ? cell.value.slice() : cell.value;
        const kept = sanitizeOverrides(template, { [sw]: { [pos]: value } });
        if (!kept[sw]) return;
        out[sw] = out[sw] || {};
        out[sw][pos] = kept[sw][pos];
    }));
    return out;
}

// A cell set back to the preset's own value is no change.
export function presetCellChanges(templateId, preset, raw) {
    const template = TEMPLATES[templateId];
    const profile = presetProfile(templateId);
    const stage = PRESET_STAGE[preset];
    if (!template || !profile || !stage) return {};
    const { cells } = resolveAssignment(template, profile, stage);
    const changes = sanitizeOverrides(template, raw);
    const out = {};
    Object.keys(changes).forEach((sw) => Object.keys(changes[sw]).forEach((pos) => {
        const cell = cells[sw][pos];
        if (encodeCell(cell ? cell.value : null) === encodeCell(changes[sw][pos])) return;
        out[sw] = out[sw] || {};
        out[sw][pos] = changes[sw][pos];
    }));
    return out;
}

function sanitizePresetChanges(templateId, raw) {
    const out = {};
    if (!isObject(raw)) return out;
    Object.keys(PRESET_STAGE).forEach((preset) => {
        const changes = presetCellChanges(templateId, preset, raw[preset]);
        if (Object.keys(changes).length) out[preset] = changes;
    });
    return out;
}

const storedText = (value) => (typeof value === 'string' ? value.slice(0, CUSTOM_NAME_STORE_MAX) : '');

// Per TEMPLATES key. Custom model: overrides, names (as typed), saved (name of the saved model it is a copy of), channels
// ({ <switch>: channel } the user chose). Preset: presetNames, presetSaved, presetChanges ({ <preset>: overrides }).
export function normalizeWizardSetup(stored) {
    const state = isObject(stored) ? stored : {};
    const savedName = (value) => (typeof value === 'string' && value.trim() ? storedText(value) : null);
    const perRadio = (key, read) => {
        const own = isObject(state[key]) ? state[key] : {};
        return Object.fromEntries(Object.keys(TEMPLATES).map((id) => [id, read(own[id], id)]));
    };
    return {
        overrides: perRadio('overrides', (raw, id) => sanitizeOverrides(TEMPLATES[id], raw)),
        names: perRadio('names', storedText),
        saved: perRadio('saved', savedName),
        presetNames: perRadio('presetNames', storedText),
        presetSaved: perRadio('presetSaved', savedName),
        presetChanges: perRadio('presetChanges', (raw, id) => sanitizePresetChanges(id, raw)),
        channels: perRadio('channels', (raw, id) => sanitizeChannelPins(TEMPLATES[id], raw)),
    };
}

// encoded: '' sets the cell explicitly free, an unknown value changes nothing.
export function setCellOverride(template, overrides, sw, pos, encoded) {
    const value = decodeCell(encoded);
    const next = sanitizeOverrides(template, overrides);
    if (value === undefined || !isEditableCell(template, sw, pos) || !isAllowedValue(value)) {
        return next;
    }
    next[sw] = next[sw] || {};
    next[sw][pos] = value;
    return next;
}

// UNVERIFIED is only an info in js/radioSetup, here it is an error: ranges that rest on assumed output values must not reach
// the FC.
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

export function previewRanges(ranges) {
    return ranges.map((r) => ({ id: r.id, name: modeName(r.id), channel: r.channel, sw: r.sw, start: r.range.start, end: r.range.end }));
}

const hasError = (findings) => findings.some((f) => f.level === 'error');

// Row fields of an element with steps that carries ARM. arm: { pos, channel } or null; own: the element's channel or null.
// armOnly (the ARM position): the element has only the ARM channel, which tells no more than armed or not.
export function steppedArm(arm, own) {
    if (!arm) return {};
    return own ? { channels: [own, arm.channel].sort((a, b) => a - b) } : { channel: arm.channel, channels: [arm.channel], armOnly: arm.pos };
}

// stage: CUSTOM_STAGE or that of a preset (PRESET_STAGE). layout: as for channelMap(). profile: the proposal for the FC's
// platform, default the transmitter's. ranges is the preview, fcRanges the same in the shape of FC.MODE_RANGES.
// cells[].src 'core' marks what the proposal filled in.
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
// ranges is the complete new slider content: every range of a mode with a row (knownIds) is replaced, so no old ARM or
// duplicate survives. Ranges of modes without a row are kept by the tab's Save.
// slotCount 0 = unknown. rangeLogic: mode_range_logic_operator, null = not read. With AND a mode is on only while all of its
// ranges match (INAV rc_modes.c:276-279), so RTH on two switches would not come on with one of them.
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

// FC.RC_MAP (index = stick A, E, R, T; value = channel) -> stick letters in channel order, null when it is no permutation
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

// EdgeTX model of a view. layout, knobs and profile must be those the view was built with.
// board: of the chosen row, null = the template's. A custom radio without radio.yml gets no file (noFile): the tab shows a
// table to set the radio up by hand instead.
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

// EdgeTX model of a preset ('maidenTuning' | 'flightNav'). The result has the view fields planApply() reads (fcRanges,
// hasErrors), so both kinds of model take the same way to the FC.
// reservedChannels: RC channels something else uses. voice: false = no announcements. arming: { airplane, motorStop,
// autoArm } of the FC, null = not read. knownIds: boxes the FC offers, null = not known.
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

// Pins: { <switch>: channel } the user chose, missing = automatic. Whether the channel is free is checked by validate.js.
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

// channel: null or '' = automatic again
export function setChannelPin(template, pins, sw, channel) {
    const next = sanitizeChannelPins(template, pins);
    const ch = channel === null || channel === '' ? null : Number(channel);
    if (ch === null) delete next[sw];
    else if (Number.isInteger(ch)) Object.assign(next, sanitizeChannelPins(template, { [sw]: ch }));
    return next;
}

// The channel dropdown of a switch. reason: why a channel is shown but disabled, 'servo' = something on the FC uses it,
// 'pinned' = the user gave it to another switch. A channel an automatic switch holds is offered: that switch moves on.
export function channelChoices({ sw, pins = {}, avoid = [], lastChannel = RC_CHANNEL_COUNT, pair = null }) {
    const last = Math.min(RC_CHANNEL_COUNT, lastChannel);
    const mates = pair && pair.includes(sw) ? pair : [sw];
    const others = new Set(Object.keys(pins).filter((other) => !mates.includes(other)).map((other) => pins[other]));
    const out = [{ value: '', channel: null, reason: null }];
    for (let ch = FIRST_AUX_CHANNEL; ch <= last; ch++) {
        out.push({ value: String(ch), channel: ch, reason: avoid.includes(ch) ? 'servo' : (others.has(ch) ? 'pinned' : null) });
    }
    return out;
}

// The presets are made for fixed wings. They are also offered while the platform is not known; the tab then says so.
export function presetsOffered(platform) {
    return platform === null || platform === undefined || platform === WIZARD_PLATFORMS.airplane;
}

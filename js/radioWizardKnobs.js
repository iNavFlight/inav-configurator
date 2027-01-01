'use strict';

// The two models of the wizard panel (Custom model, preset) together with the assigned knobs and sliders

import {
    TEMPLATES, PROFILES, PRESET_STAGE, FIRST_AUX_CHANNEL, RC_CHANNEL_COUNT, KNOB_STEP_COUNTS, modeById, modeName, toFcModeRanges,
    FIRST_FREE_CHANNEL, FIRST_KNOB_CHANNEL, isKnobChannel, isKnobMode, knobLayout, planKnobs, sanitizeKnobs, presetKnobs, coreSwitches, resolveAssignment, knobArms, BOX,
    reservedEntries, hardEntries, blockedChannels, coreReservedFinding, reservedNotes, softOnly,
} from './radioSetup/index.js';
import { CUSTOM_STAGE, buildWizardView, edgetxExport, presetExport, previewRanges, steppedArm } from './radioWizardPanel.js';
import { presetAvatarView } from './radioWizardPreset.js';
import { modeRangesChanged } from './radioWizardVideo.js';
import { linkOf } from './radioWizardLink.js';

// { <TEMPLATES key>: { <knob>: assignment } }
export const RADIO_WIZARD_KNOBS_STORE_KEY = 'radioWizardKnobs';

// { <FC key>: link id }, the radio link of that aircraft (js/radioWizardLink.js)
export const RADIO_WIZARD_LINK_STORE_KEY = 'radioWizardLinkChannels';

// Functions of the Servo Wizard's channel plan with a name in the locale file
export const SERVO_FUNCTIONS = Object.freeze(['camber', 'butterfly', 'spoiler', 'gear', 'mast', 'gimbalTilt', 'gimbalPan', 'gimbalRoll']);

// Names of the channels from the stored Servo Wizard build of this FC, only while the FC still has the rules that wizard
// wrote; weights are left out of the comparison because they are tuned in the Mixer tab. Which channels are needed always
// comes from the FC's rules.
export function servoPlanFunctions(entry, rules) {
    const result = entry && entry.result;
    const plan = result && result.radio && result.radio.channels;
    if (!Array.isArray(plan) || !Array.isArray(result.rules) || !Array.isArray(rules)) return {};
    const written = result.rules.map((r) => (Array.isArray(r) ? [Number(r[0]), Number(r[1])] : null));
    if (JSON.stringify(written) !== JSON.stringify(rules.map((r) => [Number(r.target), Number(r.input)]))) return {};
    const out = {};
    plan.forEach((c) => {
        if (!c || !Number.isInteger(c.channel)) return;
        let what = null;
        if (SERVO_FUNCTIONS.includes(c.function)) what = { function: c.function };
        else if (typeof c.name === 'string' && c.name.trim()) what = { name: c.name.trim() };
        if (what) (out[c.channel] = out[c.channel] || []).push(what);
    });
    return out;
}

// Option value: none '', proportional 'ch9', steps 'steps3'
export function encodeKnob(entry) {
    if (!entry) return '';
    return entry.steps ? `steps${entry.steps.length}` : `ch${entry.channel}`;
}

// A stored channel the FC's servo rules do not read stays listed for its own knob, so the box shows what is set.
export function knobChoices(entry, servoChannels) {
    const channels = (servoChannels || []).filter(isKnobChannel);
    if (entry && entry.channel && !channels.includes(entry.channel)) channels.push(entry.channel);
    return [{ value: '' }]
        .concat(channels.map((channel) => ({ value: `ch${channel}`, channel })))
        .concat(KNOB_STEP_COUNTS.map((steps) => ({ value: `steps${steps}`, steps })));
}

// Another step count keeps the modes that still have a step.
export function setKnob(template, knobs, name, value, servoChannels) {
    const next = sanitizeKnobs(template, knobs);
    const choice = knobChoices(next[name], servoChannels).find((c) => c.value === value);
    if (!choice) return next;
    const before = next[name] && next[name].steps ? next[name].steps : [];
    delete next[name];
    if (choice.channel) next[name] = { channel: choice.channel };
    if (choice.steps) next[name] = { steps: Array.from({ length: choice.steps }, (_, p) => before[p] ?? null) };
    return sanitizeKnobs(template, next);
}

// value: mode id as text, '' = none
export function setKnobStep(template, knobs, name, pos, value) {
    const next = sanitizeKnobs(template, knobs);
    const steps = next[name] && next[name].steps;
    if (!steps || !Number.isInteger(pos) || pos < 0 || pos >= steps.length || (value !== '' && !(/^\d+$/.test(value) && isKnobMode(Number(value))))) return next;
    steps[pos] = value === '' ? null : Number(value);
    return next;
}

// Rows of the avatar and the table. A proportional knob has one empty cell, a free one none.
// arm: { sw, pos, channel } when ARM sits on a step of one of them, else null
function knobRows(plan, functions, arm = null) {
    return plan.knobs.map(({ name, type, entry, channel, edges }) => {
        const cell = (id, pos) => ({
            pos, label: String(pos + 1), value: id === null ? '' : String(id), text: id === null ? '' : modeById(id).name,
            modes: id === null ? [] : [id], src: id === null ? null : 'user', locked: false,
        });
        const steps = Boolean(entry && entry.steps);
        let cells = [];
        if (entry) cells = (steps ? entry.steps : [null]).map(cell);
        return {
            sw: name, type, value: encodeKnob(entry), steps, channel, edges, cells,
            ...steppedArm(arm && arm.sw === name ? arm : null, channel),
            wanted: entry && entry.channel ? entry.channel : null,
            functions: (entry && entry.channel && functions[entry.channel]) || [],
        };
    });
}

// What ExpressLRS 4.1.0 leaves on a channel it does not transmit: OTA.cpp:353-354, 458 (CH14), SerialCRSF.cpp:51-66 (CH15,
// CH16). The others are never set (common.cpp:193-197); INAV drops that as an invalid pulse and stays at 1500 us
// (rx.c:274-275, 491-492).
const NOT_TRANSMITTED = Object.freeze([
    { key: 'center', first: 1, last: 13, text: 'with ExpressLRS the channel stays at 1500 us' },
    { key: 'arm', first: 14, last: 14, text: 'with ExpressLRS the channel follows ARM' },
    { key: 'quality', first: 15, last: 15, text: 'with ExpressLRS the channel follows the link quality' },
    { key: 'rssi', first: 16, last: RC_CHANNEL_COUNT, text: 'with ExpressLRS the channel follows the signal strength' },
]);

// The first row a channel falls in counts.
function frskyNotTransmitted(link) {
    return [
        link.rssi && { key: 'frskyRssi', first: link.rssi, last: link.rssi, text: 'the receiver puts its RSSI on the channel' },
        { key: 'frskyUnknown', first: 1, last: RC_CHANNEL_COUNT, text: 'what the receiver puts out on the channel is not known' },
    ].filter(Boolean);
}

// Takes ExpressLRS out of the findings of the preset generator on another link. The limit of levels on a channel stays:
// the level tables end there on every link.
function linkWording(findings, link) {
    if (link.system === 'elrs') return findings;
    return findings.filter((f) => f.code !== 'ELRS_FULL_RES_16')
        .map((f) => (f.code === 'TOO_MANY_LEVELS' ? { ...f, text: f.text.replace(/ \(ELRS Hybrid\)$/, '') } : f));
}

// Safety: a mode on a channel the link does not transmit would be on all the time, or go on with ARM or a weak link, and
// the in-flight tuning (tuning) would step a PID value all the time.
function linkFindings(ranges, mixes, link, tuning = []) {
    const rows = link.system === 'elrs' ? NOT_TRANSMITTED : frskyNotTransmitted(link);
    const rowOf = (channel) => rows.find((row) => channel >= row.first && channel <= row.last);
    const used = ranges.concat(mixes.filter((m) => !m.weights).map((m) => ({ sw: m.name, channel: m.channel })), tuning)
        .filter((u) => u.channel > link.channels)
        .sort((a, b) => a.channel - b.channel);
    return rows.map((row) => {
        const list = [...new Set(used.filter((u) => rowOf(u.channel) === row).map((u) => `${u.sw} (CH${u.channel})`))].join(', ');
        return list && {
            level: 'error', code: 'LINK_CHANNELS', text: `${list}: the radio link transmits only ${link.channels} channels; ${row.text}`,
            i18n: { key: `auxiliaryRadioWizardLink_${row.key}`, params: [list, String(link.channels)] },
        };
    }).filter(Boolean);
}

// model: a view (buildWizardView) or a preset (presetExport)
function withKnobs(model, plan, linkChannels) {
    const link = linkOf(linkChannels);
    const ranges = model.ranges.concat(previewRanges(plan.ranges)).sort((a, b) => a.channel - b.channel || a.start - b.start || a.id - b.id);
    const tuning = (model.channels || []).filter((c) => c.role === 'ADJP' || c.role === 'ADJV').map((c) => ({ sw: c.name, channel: c.channel }));
    const findings = plan.findings.filter((f) => f.code !== 'ELRS_HYBRID' || link.switchModes)
        .concat(linkFindings(ranges, plan.mixes, link, tuning.concat((model.rows || []).filter((row) => row.channel))));
    return {
        ...model,
        findings: linkWording(model.findings, link).concat(findings),
        hasErrors: model.hasErrors || findings.some((f) => f.level === 'error'),
        ranges,
        fcRanges: toFcModeRanges(ranges.map((r) => ({ id: r.id, auxChannelIndex: r.channel - FIRST_AUX_CHANNEL, range: { start: r.start, end: r.end } }))),
    };
}

// The Custom model: one plan for the preview, the ranges of the FC and the radio file.
// stage: only for the loader and the tests. reservedChannels: RC channels something else uses, null = not read, then
// nothing may be applied or written. pins: switch channels the user chose. profile: the proposal for the FC's platform.
// board: of the chosen row, null = the template's.
// Channels: the core on CH5-7, then only the switches that carry a mode, in inventory order, on channels nothing else uses.
export function assignmentModel({
    transmitter, stage = CUSTOM_STAGE, overrides = {}, knobs = {}, servoChannels = null, conditionChannels = null, functions = {},
    reservedChannels = [], linkChannels, rcMap = null, existingFiles = [], modelName = '', board = null, profile = null, pins = {},
}) {
    const template = TEMPLATES[transmitter];
    const avoid = [...new Set([...(servoChannels || []), ...(conditionChannels || []), ...reservedEntries(reservedChannels).map((entry) => entry.channel)])].sort((a, b) => a - b);
    const knobArm = knobArms(template, knobs);
    const layout = { stage, avoid, blocked: blockedChannels(reservedChannels), reserved: reservedChannels || [], pins: pins || {}, ...(knobArm.length ? { knobArm } : {}) };
    const proposal = profile || PROFILES[transmitter];
    const { cells } = resolveAssignment(template, proposal, stage, overrides);
    const roles = coreSwitches(template, proposal, cells, knobArm);
    const switches = withReserved(buildWizardView({ transmitter, stage, overrides, layout, profile: proposal }), reservedChannels, roles, layout.pins);
    // Stabilisation on a step of a knob is as good.
    if (Object.values(knobs).some((k) => k.steps?.some((id) => id === BOX.ANGLE || id === BOX.HORIZON))) {
        switches.findings = switches.findings.filter((f) => f.code !== 'NO_STAB');
    }
    const armRange = switches.ranges.find((r) => r.id === BOX.ARM);
    const plan = planKnobs({
        template, knobs, servoChannels, conditionChannels, reservedChannels: reservedChannels || [],
        takenChannels: switches.rows.filter((row) => row.channel).map((row) => row.channel).concat(armRange ? armRange.channel : []),
    });
    // What is not read is told once, for the whole model.
    const knobPlan = reservedChannels === null ? { ...plan, findings: plan.findings.filter((f) => !UNREAD_CODES.includes(f.code)) } : plan;
    const used = switches.rows.filter((row) => row.channel).map((row) => {
        const pinned = layout.pins[row.sw] === row.channel;   // not so for a button of the ARM pair
        return { channel: row.channel, name: row.sw, told: pinned && !(cells[row.sw].some(Boolean) && softOnly(reservedChannels, row.channel)), ...(pinned || (row.sw === roles.arm && !roles.stepped) ? {} : { from: FIRST_AUX_CHANNEL }) };
    }).concat(roles.stepped && armRange ? { channel: armRange.channel, name: armRange.sw } : [], usedByKnobs(knobPlan));
    knobPlan.findings = knobPlan.findings.concat(reservedNotes(reservedChannels, used));
    const view = { ...withKnobs(switches, knobPlan, linkChannels), knobs: knobRows(plan, functions, roles.stepped && armRange ? { ...roles.stepped, channel: armRange.channel } : null) };
    return { view, edgetx: edgetxExport({ view, overrides, rcMap, existingFiles, modelName, layout, knobs: plan.mixes, board, profile: proposal }) };
}

// For reservedNotes(); steps look for a free channel from CH8 on
const usedByKnobs = (plan) => plan.knobs.filter((k) => k.channel)
    .map(({ name, channel, entry }) => ({ channel, name, ...(entry.steps ? { from: FIRST_KNOB_CHANNEL } : { feeds: true }) }));

const UNREAD_CODES = Object.freeze(['SERVO_RULES_UNREAD', 'CONDITIONS_UNREAD']);

const channelsUnreadFinding = () => ({
    level: 'error', code: 'SERVO_RULES_UNREAD', text: 'What uses the RC channels of the flight controller is not read',
    i18n: { key: 'auxiliaryRadioWizardServoRulesUnread' },
});

// A core switch on a channel something else uses is an error. A channel the user chose (pins) is checked by validate.js.
function withReserved(view, reservedChannels, roles, pins = {}) {
    const findings = [];
    if (reservedChannels === null) {
        findings.push(channelsUnreadFinding());
    } else {
        const reserved = new Set(blockedChannels(reservedChannels));
        // ARM on an element with steps: the ARM channel is the arm lock's, whatever channel the element has
        const arm = roles.stepped ? view.ranges.filter((r) => r.id === BOX.ARM).map(({ sw, channel }) => ({ sw, channel })) : [];
        [...new Set([roles.stepped ? null : roles.arm, roles.stab, roles.rth].filter((sw) => sw && !Number.isInteger(pins[sw])))].map((sw) => view.rows.find((row) => row.sw === sw)).concat(arm)
            .filter((row) => row && reserved.has(row.channel))
            .forEach(({ sw, channel }) => findings.push(coreReservedFinding(reservedChannels, channel, sw)));
    }
    return findings.length ? { ...view, findings: view.findings.concat(findings), hasErrors: true } : view;
}

// A preset with the user's knobs on channels the preset leaves free; edgetx is the presetExport() result.
// A knob the preset takes itself (owned) is locked; what the user put on it stays stored for the Custom model.
// changes: the user's switch changes on the preset.
export function presetModel({
    transmitter, preset, knobs = {}, servoChannels = null, conditionChannels = null, functions = {}, linkChannels,
    reservedChannels = [], changes = {}, ...rest
}) {
    const template = TEMPLATES[transmitter];
    const owned = presetKnobs(template);
    const own = Object.fromEntries(Object.entries(sanitizeKnobs(template, knobs)).filter(([name]) => !owned.includes(name)));
    const layout = knobLayout({ template, stage: PRESET_STAGE[preset], knobs: own, servoChannels, conditionChannels });
    const knobArm = knobArms(template, own);
    // The channels of a preset are fixed, so only the hard users (reserved.js) count.
    const known = hardEntries(reservedChannels);
    const options = { ...rest, changes, knobArm, reservedChannels: known.concat(layout ? layout.avoid.filter(isKnobChannel) : []) };
    const bare = presetExport({ transmitter, preset, ...options });
    const plan = planKnobs({
        template, knobs: own, servoChannels, conditionChannels, reservedChannels: known, takenChannels: bare.channels.map((c) => c.channel),
    });
    const exported = plan.mixes.length ? presetExport({ transmitter, preset, ...options, knobs: plan.mixes }) : bare;
    const edgetx = withKnobs(exported, plan, linkChannels);
    owned.filter((name) => name in sanitizeKnobs(template, knobs)).forEach((name) => {
        edgetx.findings = edgetx.findings.concat({
            level: 'warn', code: 'PRESET_KNOB', text: `${name} carries the OSD layouts in this preset; its assignment applies to the Custom model only`,
            i18n: { key: 'auxiliaryRadioWizardKnob_PRESET_KNOB', params: [name] },
        });
    });
    const stageView = buildWizardView({ transmitter, stage: PRESET_STAGE[preset], overrides: changes });
    if (Object.keys(changes).length) edgetx.findings = edgetx.findings.concat(stageView.findings.filter((f) => f.code === 'NEEDS_LATCHING'));
    if (reservedChannels === null) {
        // A channel something else uses could be taken, so nothing may be applied or written.
        edgetx.hasErrors = true;
        edgetx.findings = edgetx.findings.filter((f) => !UNREAD_CODES.includes(f.code)).concat(channelsUnreadFinding());
    }
    edgetx.ok = exported.ok && !edgetx.hasErrors;
    const view = presetAvatarView(stageView, exported.channels, exported.chain);
    const used = exported.channels.flatMap(({ channel, name, role }) => {
        const from = channel >= FIRST_FREE_CHANNEL ? { from: FIRST_FREE_CHANNEL } : {};
        const feeding = view.rows.filter((row) => (row.channels || []).includes(channel)).map((row) => row.sw);
        return (feeding.length ? feeding : [role === 'OSD' ? owned[0] || name : name]).map((sw) => ({ channel, name: sw, ...from }));
    }).concat(usedByKnobs(plan));
    edgetx.findings = edgetx.findings.concat(reservedNotes(reservedChannels, used));
    const armChannel = exported.channels.find((c) => c.role === 'ARM' && c.step === (knobArm[0] || {}).sw);
    const rows = knobRows(plan, functions, armChannel && knobArm.length ? { ...knobArm[0], channel: armChannel.channel } : null).map((row) => (owned.includes(row.sw) ? presetKnobRow(row, exported.channels) : row));
    return { view: { ...view, knobs: rows }, edgetx };
}

function presetKnobRow(row, channels) {
    const channel = (channels || []).find((c) => c.role === 'OSD');
    const levels = channel ? channel.levels : [];
    return {
        ...row, value: '', steps: levels.length > 0, channel: channel ? channel.channel : null, edges: channel ? levels.map((l) => l.range.start).concat(2100) : null,
        wanted: null, functions: [], locked: true,
        cells: levels.map((l, pos) => ({
            pos, label: String(pos + 1), value: l.modes.join('+'), text: l.modes.map((id) => modeById(id).name).join(' + '),
            modes: l.modes.slice(), src: 'preset', locked: true,
        })),
    };
}

// Safety, before the model goes to the radio: the FC keeps its mode ranges until the wizard's are applied, so a
// proportional knob on the channel of a stored mode would switch that mode.
// storedRanges: null = not known (a save was not confirmed). outdated: the FC has other ranges than Apply would give it.
export function checkStoredRanges({ edgetx, plan, storedRanges, knownIds = [], knobs = [] }) {
    const findings = [];
    const proportional = knobs.filter((k) => k.channel && !k.steps);
    if (storedRanges === null) {
        if (proportional.length) {
            findings.push({
                level: 'error', code: 'STORED_UNKNOWN', text: 'The mode ranges on the flight controller are not known',
                i18n: { key: 'auxiliaryRadioWizardStoredUnknown' },
            });
        }
    } else {
        proportional.forEach((k) => {
            const stored = storedRanges.filter((r) => r.range.start < r.range.end && r.auxChannelIndex + FIRST_AUX_CHANNEL === k.channel);
            const report = (code, key, ids) => {
                if (!ids.length) return;
                const names = [...new Set(ids)].map(modeName).join(', ');
                findings.push({
                    level: 'error', code, text: `${k.sw} would switch ${names}: stored on CH${k.channel} of the flight controller`,
                    i18n: { key, params: [k.sw, names, String(k.channel)] },
                });
            };
            const ids = stored.map((r) => r.id);
            report('STORED_MODE', 'auxiliaryRadioWizardStoredMode', ids.filter((id) => knownIds.includes(id)));
            report('STORED_MODE_KEPT', 'auxiliaryRadioWizardStoredModeKept', ids.filter((id) => !knownIds.includes(id)));
        });
    }
    findings.push(...plan.findings.filter((f) => f.code === 'TOO_MANY_RANGES' || f.code === 'RANGE_LOGIC'));
    return {
        edgetx: { ...edgetx, ok: edgetx.ok && findings.length === 0 },
        findings,
        outdated: storedRanges === null || modeRangesChanged(plan.wanted, storedRanges, knownIds),
    };
}

'use strict';

// Knobs and sliders in the Modes & Radio Wizard panel: the two models of the panel (Custom model,
// preset) together with the assigned knobs, and what the choice boxes offer. Pure: no DOM, no FC, no
// MSP. Channels, steps and limits: js/radioSetup/knobs.js.

import {
    TEMPLATES, PROFILES, PRESET_STAGE, FIRST_AUX_CHANNEL, RC_CHANNEL_COUNT, KNOB_STEP_COUNTS, modeById, modeName, toFcModeRanges,
    FIRST_FREE_CHANNEL, FIRST_KNOB_CHANNEL, isKnobChannel, isKnobMode, knobLayout, planKnobs, sanitizeKnobs, presetKnobs, coreSwitches, resolveAssignment, knobArms, BOX,
    reservedEntries, hardEntries, blockedChannels, coreReservedFinding, reservedNotes, softOnly,
} from './radioSetup/index.js';
import { CUSTOM_STAGE, buildWizardView, edgetxExport, presetExport, previewRanges, steppedArm } from './radioWizardPanel.js';
import { presetAvatarView } from './radioWizardPreset.js';
import { modeRangesChanged } from './radioWizardVideo.js';
import { linkOf } from './radioWizardLink.js';

// { <TEMPLATES key>: { <knob>: assignment } }, own store key, so a setup stored before knobs could be
// assigned stays as it is. Read through normalizeKnobs().
export const RADIO_WIZARD_KNOBS_STORE_KEY = 'radioWizardKnobs';

// { <FC key>: link id }, the radio link of that aircraft (js/radioWizardLink.js; js/fcIdentity.js). The name of the key
// and of the values passed around (linkChannels) are those of the time when a link was its channel count, which the ids
// of the ExpressLRS links still are.
export const RADIO_WIZARD_LINK_STORE_KEY = 'radioWizardLinkChannels';

// ---- what a channel does ---------------------------------------------------------------------------

// Functions of the Servo Wizard's channel plan (its radioChannelPlan) with a name in the locale file.
export const SERVO_FUNCTIONS = Object.freeze(['camber', 'butterfly', 'spoiler', 'gear', 'mast', 'gimbalTilt', 'gimbalPan', 'gimbalRoll']);

// { channel: [{ function } or { name }] } from the stored Servo Wizard build of this FC ({ build,
// result }), only while the FC still has the rules that wizard wrote, by servo and input in their
// order (weights are tuned in the Mixer tab); else {}. The plan only gives names: which channels are
// needed always comes from the FC's rules. rules: used servo rules of the FC [{ target, input }].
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

// ---- choices ---------------------------------------------------------------------------------------

// Assignment <-> option value: none '' / proportional 'ch9' / steps 'steps3'.
export function encodeKnob(entry) {
    if (!entry) return '';
    return entry.steps ? `steps${entry.steps.length}` : `ch${entry.channel}`;
}

// Options of a knob: free, every channel the FC's servo rules read (none while they are not read),
// the step counts. A stored channel the FC does not read stays listed for its own knob, so the box
// shows what is set. [{ value, channel?, steps? }]
export function knobChoices(entry, servoChannels) {
    const channels = (servoChannels || []).filter(isKnobChannel);
    if (entry && entry.channel && !channels.includes(entry.channel)) channels.push(entry.channel);
    return [{ value: '' }]
        .concat(channels.map((channel) => ({ value: `ch${channel}`, channel })))
        .concat(KNOB_STEP_COUNTS.map((steps) => ({ value: `steps${steps}`, steps })));
}

// New assignments with a choice of knobChoices(); another step count keeps the modes that still have
// a step. Anything that is no choice changes nothing.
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

// New assignments with the mode of one step: its id as text, '' = none.
export function setKnobStep(template, knobs, name, pos, value) {
    const next = sanitizeKnobs(template, knobs);
    const steps = next[name] && next[name].steps;
    if (!steps || !Number.isInteger(pos) || pos < 0 || pos >= steps.length || (value !== '' && !(/^\d+$/.test(value) && isKnobMode(Number(value))))) return next;
    steps[pos] = value === '' ? null : Number(value);
    return next;
}

// ---- models ----------------------------------------------------------------------------------------

// Rows of the avatar and the table, one per knob:
//   value (option of knobChoices), steps (true = one cell per step), channel (null = not mixed),
//   edges (of the steps), functions (what the proportional channel does, servoPlanFunctions) and
//   cells: the steps as the cells of a switch; one empty cell for a proportional knob, none when free.
// arm: { sw, pos, channel } when ARM sits on a step of one of them (radioWizardPanel.js steppedArm()), else null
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

// What ExpressLRS 4.1.0 leaves on a channel it does not transmit (src/...): CH14 is a copy of the arm
// state (lib/OTA/OTA.cpp:353-354, 458), CH15 the link quality and CH16 the RSSI
// (src/rx-serial/SerialCRSF.cpp:51-66). The others are never set (common.cpp:193-197, 0xffff = 2047 in
// the 11 bit of CRSF = 2159 us), which INAV drops as an invalid pulse and stays at 1500 us
// (rx.c:274-275, 491-492). Full Res 8ch transmits CH1-8 only (OTA.cpp:243-278, 428 ff., 489-491).
const NOT_TRANSMITTED = Object.freeze([
    { key: 'center', first: 1, last: 13, text: 'with ExpressLRS the channel stays at 1500 us' },
    { key: 'arm', first: 14, last: 14, text: 'with ExpressLRS the channel follows ARM' },
    { key: 'quality', first: 15, last: 15, text: 'with ExpressLRS the channel follows the link quality' },
    { key: 'rssi', first: 16, last: RC_CHANNEL_COUNT, text: 'with ExpressLRS the channel follows the signal strength' },
]);

// FrSky (js/radioWizardLink.js): the receiver's RSSI on its channel; what it puts out on the other channels it is not
// given is not known. The first row a channel falls in counts.
function frskyNotTransmitted(link) {
    return [
        link.rssi && { key: 'frskyRssi', first: link.rssi, last: link.rssi, text: 'the receiver puts its RSSI on the channel' },
        { key: 'frskyUnknown', first: 1, last: RC_CHANNEL_COUNT, text: 'what the receiver puts out on the channel is not known' },
    ].filter(Boolean);
}

// Findings of the preset generator (radioSetup/presets.js) that speak of ExpressLRS, on another link: the note on Full
// Res 16ch goes; the limit of levels on a channel stays (the level tables end there on every link), without its reason
// "(ELRS Hybrid)". On an ExpressLRS link as they are.
function linkWording(findings, link) {
    if (link.system === 'elrs') return findings;
    return findings.filter((f) => f.code !== 'ELRS_FULL_RES_16')
        .map((f) => (f.code === 'TOO_MANY_LEVELS' ? { ...f, text: f.text.replace(/ \(ELRS Hybrid\)$/, '') } : f));
}

// Errors for switches, knobs and preset channels that switch a mode or move a servo above the channels
// of the link: a mode there would be on all the time, or go on with ARM or a weak link.
// The channels of the in-flight tuning (Adj P / Adj V of a preset) switch no mode but select and step a PID value on the
// FC: on a channel that follows ARM or the link they would step it all the time. A switch without a mode counts as well.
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

// Ranges and findings of the knobs and the radio link added to a view (buildWizardView) or preset
// (presetExport). The note on Hybrid only concerns a link that may run it (ExpressLRS with 12 channels).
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

// The Custom model, switches and knobs: { view, edgetx } as buildWizardView() and edgetxExport()
// return them, view.knobs = rows of the knobs. One plan for the preview, the ranges of the flight
// controller, the file and the SD card.
//   overrides:     cell changes on CUSTOM_STAGE (stage: only for the loader's and the tests' own use)
//   servoChannels, conditionChannels: see planKnobs(); functions: servoPlanFunctions()
//   reservedChannels: the RC channels something else uses (js/radioSetup/reserved.js), as for presetModel(); null = not
//                  read: nothing may be applied or written, like a preset. ARM on one of them is an error, as with
//                  the presets.
//   linkChannels:  id of the radio link (js/radioWizardLink.js), anything else counts as the default
//   modelName:     name in the radio file (edgetxExport())
//   board:         board of the chosen row (edgetxExport()), null = the template's
// Channels (channelMap() with a layout): the core CH5-7 (where one is taken, stabilisation and RTH move on), then only the
// switches that carry a mode in this model (stage and overrides), in inventory order, on channels nothing else uses
// (servoChannels, conditionChannels, reservedChannels); with and without knobs. A switch that has a mode only in a stage
// proposal takes none. The same channels for the view, the FC ranges and the file.
export function assignmentModel({
    transmitter, stage = CUSTOM_STAGE, overrides = {}, knobs = {}, servoChannels = null, conditionChannels = null, functions = {},
    reservedChannels = [], linkChannels, rcMap = null, existingFiles = [], modelName = '', board = null, profile = null, pins = {},
}) {
    const template = TEMPLATES[transmitter];
    const avoid = [...new Set([...(servoChannels || []), ...(conditionChannels || []), ...reservedEntries(reservedChannels).map((entry) => entry.channel)])].sort((a, b) => a - b);
    // pins: the pilot's own channels (radioWizardPanel.js sanitizeChannelPins()); profile: the proposal for the FC's platform
    const knobArm = knobArms(template, knobs);
    const layout = { stage, avoid, blocked: blockedChannels(reservedChannels), reserved: reservedChannels || [], pins: pins || {}, ...(knobArm.length ? { knobArm } : {}) };
    const proposal = profile || PROFILES[transmitter];
    const { cells } = resolveAssignment(template, proposal, stage, overrides);
    const roles = coreSwitches(template, proposal, cells, knobArm);
    const switches = withReserved(buildWizardView({ transmitter, stage, overrides, layout, profile: proposal }), reservedChannels, roles, layout.pins);
    // Stabilisation on a step of a knob is as good (MANUAL goes on none)
    if (Object.values(knobs).some((k) => k.steps?.some((id) => id === BOX.ANGLE || id === BOX.HORIZON))) {
        switches.findings = switches.findings.filter((f) => f.code !== 'NO_STAB');
    }
    const armRange = switches.ranges.find((r) => r.id === BOX.ARM);
    const plan = planKnobs({
        template, knobs, servoChannels, conditionChannels, reservedChannels: reservedChannels || [],
        takenChannels: switches.rows.filter((row) => row.channel).map((row) => row.channel).concat(armRange ? armRange.channel : []),
    });
    // What is not read is told once, for the whole model
    const knobPlan = reservedChannels === null ? { ...plan, findings: plan.findings.filter((f) => !UNREAD_CODES.includes(f.code)) } : plan;
    const used = switches.rows.filter((row) => row.channel).map((row) => {
        const pinned = layout.pins[row.sw] === row.channel;   // not so for a button of the ARM pair
        return { channel: row.channel, name: row.sw, told: pinned && !(cells[row.sw].some(Boolean) && softOnly(reservedChannels, row.channel)), ...(pinned || (row.sw === roles.arm && !roles.stepped) ? {} : { from: FIRST_AUX_CHANNEL }) };
    }).concat(roles.stepped && armRange ? { channel: armRange.channel, name: armRange.sw } : [], usedByKnobs(knobPlan));
    knobPlan.findings = knobPlan.findings.concat(reservedNotes(reservedChannels, used));
    const view = { ...withKnobs(switches, knobPlan, linkChannels), knobs: knobRows(plan, functions, roles.stepped && armRange ? { ...roles.stepped, channel: armRange.channel } : null) };
    return { view, edgetx: edgetxExport({ view, overrides, rcMap, existingFiles, modelName, layout, knobs: plan.mixes, board, profile: proposal }) };
}

// The channels of the knobs and sliders for reservedNotes(): steps look for a free one from CH8 on
const usedByKnobs = (plan) => plan.knobs.filter((k) => k.channel)
    .map(({ name, channel, entry }) => ({ channel, name, ...(entry.steps ? { from: FIRST_KNOB_CHANNEL } : { feeds: true }) }));

// What planKnobs() says of data that is not read; the model as a whole says it with SERVO_RULES_UNREAD
const UNREAD_CODES = Object.freeze(['SERVO_RULES_UNREAD', 'CONDITIONS_UNREAD']);

// The model as a whole while something on the FC that may use channels is not read
const channelsUnreadFinding = () => ({
    level: 'error', code: 'SERVO_RULES_UNREAD', text: 'What uses the RC channels of the flight controller is not read',
    i18n: { key: 'auxiliaryRadioWizardServoRulesUnread' },
});

// Errors of the switches against the channels something else uses added to a view (buildWizardView): not read
// (reservedChannels null), or a core switch on one of them: ARM, the others give way (radioSetup.js channelMap()). roles:
// radioSetup.js coreSwitches(), where the pilot has the core; a switch on a channel of his own is checked by validate.js
// (CHANNEL_RESERVED).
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

// A preset model with the pilot's knobs on channels the preset leaves free: { view, edgetx }; edgetx
// is the presetExport() result (also what planApply() reads), view the avatar view of the preset's
// stage. The preset's switches are the same with and without knobs; with knobs its channels from CH8
// on leave the same channels free as the Custom model does.
// The knob the preset takes itself (presets.js presetKnobs(), the OSD layouts on S1) is left out of the pilot's knobs
// here, they stay stored for the Custom model; its row is locked and shows the preset's steps.
// changes: the pilot's switch changes on the preset (radioWizardPanel.js presetCellChanges()); the view shows them as the
// pilot's cells, and a mode that wants a latching switch on one that does not hold warns as in the Custom model.
export function presetModel({
    transmitter, preset, knobs = {}, servoChannels = null, conditionChannels = null, functions = {}, linkChannels,
    reservedChannels = [], changes = {}, ...rest
}) {
    const template = TEMPLATES[transmitter];
    const owned = presetKnobs(template);
    const own = Object.fromEntries(Object.entries(sanitizeKnobs(template, knobs)).filter(([name]) => !owned.includes(name)));
    const layout = knobLayout({ template, stage: PRESET_STAGE[preset], knobs: own, servoChannels, conditionChannels });
    const knobArm = knobArms(template, own);
    // A soft user moves nothing in a preset, whose channels are fixed (reserved.js); the knobs leave the conditions free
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
        // As the Custom model: a channel something else uses could be taken, so nothing may be applied or written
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

// Row of a knob the preset takes: its steps as locked cells, the modes of the preset's channel on it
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

// ---- before the model goes to the radio --------------------------------------------------------------

// The radio model against the mode ranges the FC has stored, before it is saved or written. The FC
// keeps its ranges until the wizard's are applied to it, while the model may put another switch, knob or
// slider on their channels.
//   edgetx:       edgetxExport() or presetExport() result; plan: planApply() of the same model
//   storedRanges: FC.MODE_RANGES as last read or saved, null = not known (a save was not confirmed)
//   knobs:        view.knobs
// Returns { edgetx, findings, outdated }: edgetx with ok = false while a stored mode sits on the
// channel of a proportional knob, or the FC cannot hold the ranges or would combine them in another way
// (findings of the plan); findings say why. outdated: the FC has other ranges than Apply would give it. Modes Apply
// keeps or leaves out on this FC do not count.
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

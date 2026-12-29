'use strict';

// Ethos model of the Modes & Radio Wizard for the Ethos rows (radios.js ETHOS_RADIOS): the model JSON part the wizard
// sets (name and mixes), the plan to check it in the Ethos WebSimulator, and the judgement of that run. Pure: no DOM,
// no file system, no simulator; js/main/ethosSim.js runs the simulator, the tab shows and writes the result.
//
// Format: FrSky's model schema for Ethos 26.2,
// https://raw.githubusercontent.com/FrSkyRC/ethos-tools/main/model-schema/ethos-model.schema.json. The radio reads no
// JSON: the simulator of the radio's target turns base model + these keys into the model file (jsonToBin), every other
// key comes from the simulator's own default model. Its converter checks little, so the file is read back (binToJson)
// and compared, loaded as the running model and swept switch position by switch position (ethosCheckRun()).
//
// The channels are those of the Custom model the tab shows (radioWizardKnobs.js assignmentModel(), the same channels as
// the FC's ranges):
//   CH1-4    the sticks in the FC's stick order (rcmap), one free mix each: input = the stick (category analog), weight
//            100 %, no trim
//   switches one free mix per channel without input and one action per switch position: offset = the value the
//            EdgeTX model sends in that position (ranges.js positionMicros(): -100 / 0 / +100 %) while that position
//            (category switch_position) is active. One position is always active, so the channel always carries the
//            value of the position the switch is in.
//   knobs    a proportional knob or slider: one free mix, input = its analog source, weight 100 %
//   ARM on a step of a knob or slider: one free mix without input, offset +100 % while the last of these logic switches is
//            on, else -100 % (armLogic()): on once the knob stood 0.5 s outside the step since power on and
//            then 0.5 s inside it, STEP_MARGIN % clear of its borders; off as soon as it leaves the step
// Not in an Ethos model (findings say so): the arm lock, flight timer, trims only in MANUAL and switch warning of the
// EdgeTX models (edgetxBasics.js), other modes on knob steps, ARM on a pair of buttons, RF module settings.
// Output scale: 100 % = 1024 in the simulator's channel outputs (getChannelsOutputs). On the RC link it is assumed to be
// the scale of EdgeTX, 1500 us + value / 2 (988..2012 us), which the wizard's ranges use (ranges.js
// edgetxValueToMicros()); not measured on an Ethos radio.

import { findElement, isSwitch } from './templates.js';
import { positionMicros, isRangeActive, NON_AUX_CHANNEL_COUNT, RC_CHANNEL_COUNT, edgetxValueToMicros } from './ranges.js';
import { BOX } from './modes.js';
import { cleanName, parseRcmap, armStep, DEFAULT_RCMAP, DEFAULT_MODEL_NAME } from './edgetxModel.js';
import { STEP_MARGIN, ARM_STEP_DELAY } from './edgetxBasics.js';
import { KNOB_STEP_COUNTS, stepThresholds } from './knobs.js';
import { ethosBoard } from './ethosBoards.js';

export const ETHOS_MODEL_NAME_MAX = 15;       // schema: name maxLength 15
export const ETHOS_MIX_NAME_MAX = 15;         // schema: Mix.name maxLength 15
export const ETHOS_FLIGHT_MODES = 20;         // activeFlightModes of a mix active in every flight mode, as binToJson writes it
export const ETHOS_FULL_SCALE = 1024;         // channel output at 100 % (simulator getChannelsOutputs)
export const ETHOS_SWEEP_TOLERANCE = 8;       // output units (4 us) a channel may differ from the value of its position
export const ETHOS_STICKS = Object.freeze({ A: 'Aileron', E: 'Elevator', T: 'Throttle', R: 'Rudder' });
const ARM_SWEEP_WAIT_MS = 800;                // longer than ARM_STEP_DELAY (delayOn of a logic switch counts in 0.1 s too)
const STICK_NAMES = Object.freeze({ A: 'Ail', E: 'Ele', T: 'Thr', R: 'Rud' });

const ALWAYS = Object.freeze({ category: 'always_on', member: 0 });
const KINDS = Object.freeze({ '3pos': '3POS', '2pos': '2POS', momentary: 'TOGGLE' });

const finding = (level, code, text, params = []) => ({ level, code, text, i18n: { key: `auxiliaryRadioWizardEthos_${code}`, params: params.map(String) } });

function freeMix(name, channel, input, actions) {
    return {
        actions,
        activeCondition: { ...ALWAYS },
        activeFlightModes: Array.from({ length: ETHOS_FLIGHT_MODES }, (_, i) => i),
        channels: [{ index: channel, invert: false }],
        input,
        key: 'free',
        name: String(name).slice(0, ETHOS_MIX_NAME_MAX),
        operation: 0,
    };
}

const weightAction = () => ({ activeCondition: { ...ALWAYS }, key: 'weight', weight: { defaultValue: 100, rates: [] } });

// Percent of a channel value in output units (1024 = 100 %), one decimal as the schema documents it
const percent = (value) => Math.round((value * 1000) / ETHOS_FULL_SCALE) / 10;

// Output value (1024 = 100 %) of every position of a switch element, the EdgeTX values the ranges are made for
export function ethosPositionValues(element) {
    return positionMicros(element).map((us) => (us - 1500) * 2);
}

// Member of the category switch_position for position pos of a switch with the member member
export function ethosSwitchPosition(member, kind, pos) {
    return 3 * member + (kind === '3POS' ? pos : (pos === 0 ? 0 : 2));
}

// setSwitchPosition() value of a position
export function ethosSimulatorPosition(kind, pos) {
    if (kind === '3POS') return [-100, 0, 100][pos];
    return pos === 0 ? -100 : 100;
}

// Box ids of a cell value ('0', '1+28', '' = none; a non-numeric value such as 'ACRO' names no box)
const modeIds = (encoded) => String(encoded || '').split('+').filter((part) => /^\d+$/.test(part)).map(Number);

// Analog member of a knob or slider of the template: its row key (edgetxSource) through the table's keys
function knobAnalog(element, sources) {
    const key = element.edgetxSource || element.name;
    const [firmware, status] = (sources.keys && sources.keys[key]) || [null, 'unclear'];
    const member = firmware !== null && Object.hasOwn(sources.analogs, firmware) ? sources.analogs[firmware] : null;
    return { firmware, status: member === null ? 'unclear' : status, member };
}

// ethosModel({ template, view, board, rcmap, modelName })
//   template:  TEMPLATES entry of the Ethos row; view: assignmentModel().view (rows, knobs, ranges) of the same model
//   board:     ETHOS_BOARDS target whose simulator makes the file (ethosBoards.js), with a source table
//   rcmap:     INAV stick order (letter k = stick of CH(k+1)), default AETR; modelName: as the EdgeTX file's
// Returns { ok, patch: { name, mixes }, channels, findings }. channels: [{ channel, kind 'stick' | 'switch' | 'knob',
// name, member, simKind?, values? (per position), modes? (box ids per position), source? (firmware name of a knob) }].
// ok = no error finding: only then may it go to the simulator.
export function ethosModel({ template, view, board, rcmap = DEFAULT_RCMAP, modelName = DEFAULT_MODEL_NAME }) {
    const findings = [];
    const entry = ethosBoard(board);
    const sources = entry && entry.sources;
    if (!sources) {
        findings.push(finding('error', 'NO_TABLE', `No measured Ethos source table for ${board}`, [board]));
        return { ok: false, patch: null, channels: [], findings };
    }
    const channels = [];
    parseRcmap(rcmap || DEFAULT_RCMAP).forEach((letter, k) => {
        channels.push({ channel: k + 1, kind: 'stick', name: STICK_NAMES[letter], stick: letter, member: sources.analogs[ETHOS_STICKS[letter]] });
    });
    view.rows.filter((row) => row.channel).forEach((row) => {
        const element = findElement(template, row.sw);
        if (row.cells.some((cell) => cell.pair)) {
            findings.push(finding('error', 'ARM_PAIR', `ARM on a pair of buttons (${row.sw}) is not available on Ethos yet`, [row.sw]));
            return;
        }
        if (row.channel <= NON_AUX_CHANNEL_COUNT || row.channel > RC_CHANNEL_COUNT) {
            findings.push(finding('error', 'BAD_CHANNEL', `${row.sw} maps to CH${row.channel}`, [row.sw, row.channel]));
            return;
        }
        const switchEntry = Object.hasOwn(sources.switches, row.sw) ? sources.switches[row.sw] : null;
        if (!isSwitch(element) || !KINDS[element.type] || !switchEntry) {
            findings.push(finding('error', 'UNKNOWN_SWITCH', `${row.sw} is no switch of the Ethos target ${board}`, [row.sw, board]));
            return;
        }
        const [member, kind] = switchEntry;
        if (KINDS[element.type] !== kind) {
            findings.push(finding('error', 'SWITCH_KIND', `${row.sw} is ${kind} on ${board}, the radio's row says ${KINDS[element.type]}`, [row.sw, kind, board]));
            return;
        }
        channels.push({
            channel: row.channel, kind: 'switch', name: row.sw, sw: row.sw, member, simKind: kind,
            values: ethosPositionValues(element), modes: row.cells.map((cell) => modeIds(cell.value)),
        });
    });
    (view.knobs || []).filter((knob) => knob.channel).forEach((knob) => {
        if (knob.steps && knob.armOnly === undefined) {
            findings.push(finding('error', 'KNOB_STEPS', `${knob.sw}: steps are not available on Ethos yet`, [knob.sw]));
            return;
        }
        const element = findElement(template, knob.sw);
        const analog = element ? knobAnalog(element, sources) : { status: 'unclear', member: null };
        if (analog.status === 'unclear') {
            findings.push(finding('error', 'KNOB_SOURCE', `${knob.sw}: its Ethos source on ${board} is not known`, [knob.sw, board]));
            return;
        }
        if (analog.status === 'assumed') {
            findings.push(finding('warn', 'KNOB_ASSUMED', `${knob.sw} is taken as the Ethos source ${analog.firmware} (not measured)`, [knob.sw, analog.firmware]));
        }
        if (knob.steps) {
            const count = knob.cells.length;
            const { lo, hi } = armStep(template, { stepped: true, sw: knob.sw, pos: knob.armOnly, source: analog.firmware, thresholds: stepThresholds(count) });
            channels.push({
                channel: knob.channel, kind: 'arm', name: knob.sw, sw: knob.sw, source: analog.firmware, member: analog.member,
                lo, hi, count, values: [-ETHOS_FULL_SCALE, ETHOS_FULL_SCALE], modes: [[], [BOX.ARM]],
            });
            return;
        }
        channels.push({ channel: knob.channel, kind: 'knob', name: knob.sw, source: analog.firmware, member: analog.member });
    });
    const used = new Map();
    channels.forEach((c) => {
        if (used.has(c.channel)) {
            findings.push(finding('error', 'CHANNEL_TWICE', `CH${c.channel} carries ${used.get(c.channel)} and ${c.name}`, [c.channel, used.get(c.channel), c.name]));
        }
        used.set(c.channel, c.name);
    });
    channels.sort((a, b) => a.channel - b.channel);
    findings.push(channels.some((c) => c.kind === 'arm')
        ? finding('info', 'NO_BASICS_ARM_STEP', 'The arm lock of the Ethos model does not check the throttle. After a restart of the radio, also in flight, it arms only once the control has left the ARM step and come back. Until then it sends disarm. No flight timer, trim lock or switch warning; set them up on the radio if wanted')
        : finding('info', 'NO_BASICS', 'The Ethos model has no arm lock, flight timer, trim lock or switch warning; set them up on the radio if wanted'));
    findings.push(finding('warn', 'RF_NOT_SET', 'No RF module settings in the model: it transmits nothing until the module is set up on the radio'));

    const nameFindings = [];
    const name = cleanName(String(modelName || '').trim() || DEFAULT_MODEL_NAME, ETHOS_MODEL_NAME_MAX, 'Model name', nameFindings);
    findings.push(...nameFindings);
    const ok = !findings.some((f) => f.level === 'error');
    return { ok, patch: ok ? { name, ...ethosParts(channels) } : null, channels: ok ? channels : [], findings };
}

// The arm lock of a channel of kind 'arm': the logic switches of the model, in this order (member = index)
const ARM_LOGIC = Object.freeze({ outer: 0, inner: 1, away: 2, seen: 3, go: 4, hold: 5, armed: 6 });

function armLogic({ member, lo, hi }) {
    const at = (name) => ({ category: 'logic_switch', member: ARM_LOGIC[name] });
    const analog = { category: 'analog', member };
    // null = end of the travel: no border there
    const step = (margin) => {
        if (lo === null) return ['lt', [analog, hi - margin]];
        if (hi === null) return ['gt', [analog, lo + margin]];
        return ['range', [analog, lo + margin, hi - margin]];
    };
    const logic = (name, [key, values], options = {}) => ({
        activeCondition: { ...ALWAYS }, checkInterval: 10, comment: '', confirmOff: false, confirmOn: false, delayOff: 0, delayOn: 0,
        key, maxDuration: 0, minDuration: 0, name: `Arm ${name}`, negative: false, values, ...options,
    });
    return [
        logic('outer', step(0)),
        logic('inner', step(STEP_MARGIN)),
        // the delay: at power on the firmware reads the knob as centred for one pass
        logic('away', step(0), { negative: true, delayOn: ARM_STEP_DELAY }),
        logic('seen', ['or', [at('away'), at('seen')]]),
        logic('go', ['and', [at('inner'), at('seen')]], { delayOn: ARM_STEP_DELAY }),
        logic('hold', ['or', [at('go'), at('armed')]]),
        logic('armed', ['and', [at('hold'), at('outer')]]),
    ];
}

// The keys of the model the channels make: mixes, and logicSwitches with ARM on a step
export function ethosParts(channels) {
    const arm = channels.find((c) => c.kind === 'arm');
    return { mixes: ethosMixes(channels), ...(arm ? { logicSwitches: armLogic(arm) } : {}) };
}

// The mixes of channels (ethosModel().channels), one per channel in their order
export function ethosMixes(channels) {
    return channels.map((c) => {
        if (c.kind === 'switch') {
            return freeMix(c.name, c.channel, null, c.values.map((value, pos) => ({
                activeCondition: { category: 'switch_position', member: ethosSwitchPosition(c.member, c.simKind, pos) },
                key: 'offset',
                offsetActive: percent(value),
                offsetInactive: 0,
            })));
        }
        if (c.kind === 'arm') {
            return freeMix(c.name, c.channel, null, [{
                activeCondition: { category: 'logic_switch', member: ARM_LOGIC.armed }, key: 'offset', offsetActive: percent(c.values[1]), offsetInactive: percent(c.values[0]),
            }]);
        }
        return freeMix(c.name, c.channel, { category: 'analog', member: c.member }, [weightAction()]);
    });
}

const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

// Whether a model that came from elsewhere (the renderer) is one ethosModel() makes for the target with these sources:
// channels in ascending order, each once, CH1-4 the four sticks, a switch with its member and kind of the table and one
// value per position, a knob with the member of its source in the table that the sweep can move, at most one with ARM on
// one of its equal steps; and patch exactly the mixes and logic switches of these channels (ethosParts()), so the sweep plan made from the channels covers every mix.
export function ethosModelMatches({ patch, channels, sources }) {
    if (!patch || typeof patch.name !== 'string' || patch.name.length === 0 || patch.name.length > ETHOS_MODEL_NAME_MAX) return false;
    if (!Array.isArray(patch.mixes) || !Array.isArray(channels) || channels.length < NON_AUX_CHANNEL_COUNT || !sources || !sources.analogs) return false;
    const sticks = new Set();
    const fits = channels.every((c, i) => {
        if (!c || typeof c !== 'object' || !isInt(c.channel, 1, RC_CHANNEL_COUNT) || (i > 0 && c.channel <= channels[i - 1].channel)) return false;
        if (typeof c.name !== 'string' || c.name.length === 0 || !Number.isInteger(c.member)) return false;
        if (c.kind === 'stick') {
            if (c.channel > NON_AUX_CHANNEL_COUNT || !Object.hasOwn(ETHOS_STICKS, c.stick) || sticks.has(c.stick)) return false;
            sticks.add(c.stick);
            return c.member === sources.analogs[ETHOS_STICKS[c.stick]] && c.name === STICK_NAMES[c.stick];
        }
        if (c.channel <= NON_AUX_CHANNEL_COUNT) return false;
        if (c.kind === 'switch') {
            const entry = Object.hasOwn(sources.switches || {}, c.sw) ? sources.switches[c.sw] : null;
            if (!entry || entry[0] !== c.member || entry[1] !== c.simKind || c.name !== c.sw) return false;
            const count = c.simKind === '3POS' ? 3 : 2;
            return Array.isArray(c.values) && c.values.length === count && c.values.every((v) => isInt(v, -ETHOS_FULL_SCALE, ETHOS_FULL_SCALE))
                && Array.isArray(c.modes) && c.modes.length === count && c.modes.every((ids) => Array.isArray(ids) && ids.every((id) => Number.isInteger(id)));
        }
        if (c.kind === 'knob') {
            return Object.hasOwn(sources.analogs, c.source) && sources.analogs[c.source] === c.member
                && Boolean(sources.analogIndex) && Object.hasOwn(sources.analogIndex, c.member);
        }
        if (c.kind === 'arm') {
            const borders = KNOB_STEP_COUNTS.includes(c.count) ? [null, ...stepThresholds(c.count), null] : [];
            const pos = borders.findIndex((lo, i) => i < c.count && lo === c.lo && borders[i + 1] === c.hi);
            return pos >= 0 && channels.filter((other) => other && other.kind === 'arm').length === 1 && c.sw === c.name
                && JSON.stringify([c.values, c.modes]) === JSON.stringify([[-ETHOS_FULL_SCALE, ETHOS_FULL_SCALE], [[], [BOX.ARM]]])
                && Object.hasOwn(sources.analogs, c.source) && sources.analogs[c.source] === c.member
                && Boolean(sources.analogIndex) && Object.hasOwn(sources.analogIndex, c.member);
        }
        return false;
    });
    if (!fits || sticks.size !== NON_AUX_CHANNEL_COUNT) return false;
    const parts = ethosParts(channels);
    return ['mixes', 'logicSwitches'].every((key) => JSON.stringify(patch[key]) === JSON.stringify(parts[key]));
}

// What each channel must send in a state: { channel: value }, sticks and knobs at value (0 = centre unless moved)
function expectedOutputs(channels, positions, moved, armed = false) {
    const out = {};
    channels.forEach((c) => {
        if (c.kind === 'arm') {
            out[c.channel] = c.values[armed ? 1 : 0];
            return;
        }
        if (c.kind === 'switch') out[c.channel] = c.values[positions[c.sw]];
        else out[c.channel] = moved === c.channel ? ETHOS_FULL_SCALE : 0;
    });
    return out;
}

// Steps of the sweep: { switches: [[index, value]], analogs: [[index, value]], expect: { channel: value }, label }.
// First every switch up and every stick and knob centred, then each position of each switch on its own (the others
// up), then each stick and knob to its end on its own. Last a knob with ARM on a step: until then it stands centred, not
// armed even when that is the ARM step (it stood there from the start); then every other step, the ARM step after a
// wait (wait: ms before the outputs are read), and every other step again. sources: the target's table (setAnalogPosition() indexes).
export function ethosSweepPlan(channels, sources) {
    const switches = channels.filter((c) => c.kind === 'switch');
    const analogs = channels.filter((c) => c.kind !== 'switch' && c.kind !== 'arm');
    const arm = channels.find((c) => c.kind === 'arm');
    const indexOf = (member) => (sources.analogIndex && Object.hasOwn(sources.analogIndex, member) ? sources.analogIndex[member] : null);
    const positions = Object.fromEntries(switches.map((c) => [c.sw, 0]));
    const steps = [{
        label: 'start',
        switches: switches.map((c) => [c.member, ethosSimulatorPosition(c.simKind, 0)]),
        analogs: analogs.concat(arm || []).map((c) => indexOf(c.member)).filter((i) => i !== null).map((i) => [i, 0]),
        expect: expectedOutputs(channels, positions, null),
    }];
    switches.forEach((c) => {
        for (let pos = 1; pos < c.values.length; pos++) {
            positions[c.sw] = pos;
            steps.push({ label: `${c.sw} ${pos}`, sw: c.sw, pos, switches: [[c.member, ethosSimulatorPosition(c.simKind, pos)]], analogs: [], expect: expectedOutputs(channels, positions, null) });
        }
        positions[c.sw] = 0;
        steps.push({ label: `${c.sw} 0`, sw: c.sw, pos: 0, switches: [[c.member, ethosSimulatorPosition(c.simKind, 0)]], analogs: [], expect: expectedOutputs(channels, positions, null) });
    });
    analogs.forEach((c) => {
        const index = indexOf(c.member);
        if (index === null) return;
        steps.push({ label: `${c.name} max`, switches: [], analogs: [[index, 100]], expect: expectedOutputs(channels, positions, c.channel) });
        steps.push({ label: `${c.name} centre`, switches: [], analogs: [[index, 0]], expect: expectedOutputs(channels, positions, null) });
    });
    if (arm && indexOf(arm.member) !== null) {
        const borders = [-100, ...stepThresholds(arm.count), 100];
        const centres = borders.slice(1).map((hi, i) => ({ at: Math.round((borders[i] + hi) / 2), on: (arm.lo ?? -100) === borders[i] }));
        const step = ({ at, on }, wait) => steps.push({
            label: `${arm.name} ${at} %`, switches: [], analogs: [[indexOf(arm.member), at]], expect: expectedOutputs(channels, positions, null, on), ...(wait ? { wait: ARM_SWEEP_WAIT_MS } : {}),
        });
        const others = centres.filter((c) => !c.on);
        others.forEach((c, i) => step(c, i === others.length - 1));
        step(centres.find((c) => c.on), true);
        others.forEach((c) => step(c, false));
    }
    return steps;
}

const activeIds = (ranges, channel, us) => ranges.filter((r) => r.channel === channel && isRangeActive({ start: r.start, end: r.end }, us)).map((r) => r.id).sort((a, b) => a - b);

// The run of js/main/ethosSim.js against the model: { ok, problems: [{ code, text, params }] }.
//   run:      { target, readback, running, loaded, outputs, errors } of the simulator (JSON as text)
//   steps:    ethosSweepPlan(); channels: ethosModel().channels; ranges: the FC ranges of the same model (view.ranges,
//             { id, channel, start, end })
// Checks, any failure stops the write:
//   - the converter took the model (errors empty, a model file came back)
//   - read back (binToJson) the model equals the JSON sent, key by key; the model file loaded as the running model
//     (loadModel status 0) equals it as well
//   - every step: each channel within ETHOS_SWEEP_TOLERANCE of the value of its position; on every channel of a switch
//     exactly the FC ranges active that are active at the value of its position, so ARM only where the switch's cell
//     has ARM; every other channel above CH4 at 0
export function ethosCheckRun({ run, steps, channels, ranges }) {
    const problems = [];
    const problem = (code, text, params = []) => problems.push({ code, text, params: params.map(String) });
    if (!run || run.errors && run.errors.length || !run.readback) {
        problem('CONVERT', `The simulator did not take the model: ${run && run.errors ? run.errors.join(' ') : 'no answer'}`, [run && run.errors ? run.errors.join(' ') : '']);
        return { ok: false, problems };
    }
    let target;
    let readback;
    let running;
    try {
        target = JSON.parse(run.target);
        readback = JSON.parse(run.readback);
        running = JSON.parse(run.running);
    } catch {
        problem('UNREADABLE', 'The simulator returned no readable model');
        return { ok: false, problems };
    }
    const differing = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(sorted(a[k])) !== JSON.stringify(sorted(b[k])));
    const readDiff = differing(target, readback);
    if (readDiff.length) problem('READBACK', `Read back, the model file differs in ${readDiff.join(', ')}`, [readDiff.join(', ')]);
    if (!run.loaded || run.loaded.status !== 0) problem('LOAD', 'The simulator did not load the model file');
    const runDiff = differing(readback, running);
    if (runDiff.length) problem('RUNNING', `Loaded, the model differs in ${runDiff.join(', ')}`, [runDiff.join(', ')]);
    // Every step must report every channel of the model; a channel beyond what a step reports is never taken as 0
    const highest = Math.max(0, ...channels.map((c) => c.channel));
    const complete = Array.isArray(run.outputs) && run.outputs.length === steps.length && run.outputs.every((outputs) => (
        Array.isArray(outputs) && outputs.length >= highest && outputs.every((v) => Number.isFinite(v))
    ));
    if (!complete) {
        problem('SWEEP_INCOMPLETE', 'The sweep of the switch positions did not complete');
        return { ok: false, problems };
    }
    const byChannel = Object.fromEntries(channels.map((c) => [c.channel, c]));
    steps.forEach((step, i) => {
        const outputs = run.outputs[i];
        for (let channel = 1; channel <= RC_CHANNEL_COUNT; channel++) {
            const got = channel <= outputs.length ? outputs[channel - 1] : 0;
            const want = Object.hasOwn(step.expect, channel) ? step.expect[channel] : (channel <= NON_AUX_CHANNEL_COUNT ? 0 : null);
            if (want === null) {
                if (got !== 0) problem('STRAY', `${step.label}: CH${channel} sends ${percent(got)} %, nothing is assigned to it`, [step.label, channel, percent(got)]);
                continue;
            }
            const valueOff = Math.abs(got - want) > ETHOS_SWEEP_TOLERANCE;
            if (valueOff) {
                problem('VALUE', `${step.label}: CH${channel} sends ${percent(got)} % instead of ${percent(want)} %`, [step.label, channel, percent(got), percent(want)]);
            }
            const c = byChannel[channel];
            if (!c || !c.modes) continue;
            const pos = c.values.indexOf(want);
            const gotIds = activeIds(ranges, channel, edgetxValueToMicros(got));
            const wantIds = activeIds(ranges, channel, edgetxValueToMicros(want));
            // A value off is said already; within the tolerance the modes must still be the same
            if (!valueOff && JSON.stringify(gotIds) !== JSON.stringify(wantIds)) {
                problem('RANGES', `${step.label}: CH${channel} switches modes ${gotIds.join('+') || '-'} instead of ${wantIds.join('+') || '-'}`, [step.label, channel]);
            }
            const armWanted = pos >= 0 && c.modes[pos].includes(BOX.ARM);
            if (!armWanted && gotIds.includes(BOX.ARM)) problem('ARM', `${step.label}: CH${channel} arms where ${c.sw} has no ARM`, [step.label, channel, c.sw]);
        }
    });
    return { ok: problems.length === 0, problems };
}

// Keys in a fixed order, so two objects compare by content
function sorted(value) {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sorted(value[k])]));
    return value;
}

// Free model file of the radio: model01.bin .. model99.bin, the smallest number not in existing (names, any case).
// model00.bin is left out: it is the default model the simulator makes at its start (writeDefaultSettingsAndModel()),
// so the model checked there never shares its name with the model that runs before it.
export function nextEthosModelFile(existing = []) {
    const taken = new Set(existing.map((name) => String(name).toLowerCase()));
    for (let n = 1; n < 100; n++) {
        const file = `model${String(n).padStart(2, '0')}.bin`;
        if (!taken.has(file)) return file;
    }
    return null;
}

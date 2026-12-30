'use strict';

// Ethos model of the Modes & Radio Wizard for the Ethos rows (radios.js ETHOS_RADIOS): the model JSON part the wizard
// sets (name, mixes, logic switches, variables, special functions), the plan to check it in the Ethos WebSimulator, and the judgement of that run. Pure: no DOM,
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
//   presets  the channels of generatePresetModel() (presets.js), several switches on one: one free mix with the input
//            "max" and one weight per line of the channel as a rate, the highest priority first, because Ethos takes the first
//            rate whose condition is on; without any the weight is that of the base level. A line with several conditions
//            goes through an "and" logic switch, the steps of the OSD knob through "gt" ones.
//            In-flight tuning (S1 at the top for 0.5 s, not in MANUAL): the throttle trim counts the variable "Parameter" 0..5, the
//            rudder trim puts the variable "Adjust" to -100 / +100 % while it is pressed ("repurpose trim": by the stick the
//            trim belongs to, so in every stick mode) and back to 0
//            once no trim at all is pressed (trim_position goes by place, not by stick). No other mix uses a trim.
// Not in an Ethos model (findings say so): the arm lock, flight timer, trims only in MANUAL and switch warning of the
// EdgeTX models (edgetxBasics.js), other modes on knob steps than the OSD layouts of a preset, ARM on a pair of buttons, RF module settings.
// Output scale: 100 % = 1024 in the simulator's channel outputs (getChannelsOutputs). On the RC link it is assumed to be
// the scale of EdgeTX, 1500 us + value / 2 (988..2012 us), which the wizard's ranges use (ranges.js
// edgetxValueToMicros()); not measured on an Ethos radio.

import { findElement, isSwitch } from './templates.js';
import { positionMicros, isRangeActive, NON_AUX_CHANNEL_COUNT, RC_CHANNEL_COUNT, edgetxValueToMicros } from './ranges.js';
import { BOX } from './modes.js';
import { cleanName, parseRcmap, armStep, DEFAULT_RCMAP, DEFAULT_MODEL_NAME } from './edgetxModel.js';
import { STEP_MARGIN, ARM_STEP_DELAY } from './edgetxBasics.js';
import { calc100toRESX } from './elrs.js';
import { KNOB_STEP_COUNTS, stepThresholds } from './knobs.js';
import { OSD_KNOB, SOUND_FILES, ACRO_SOUND } from './presets.js';
import { isVoice, soundFiles } from './voices.js';
import { ethosBoard } from './ethosBoards.js';
import { byCodeUnit } from './util.js';

export const ETHOS_MODEL_NAME_MAX = 15;       // schema: name maxLength 15
export const ETHOS_MIX_NAME_MAX = 15;         // schema: Mix.name maxLength 15
export const ETHOS_FLIGHT_MODES = 20;         // activeFlightModes of a mix active in every flight mode, as binToJson writes it
export const ETHOS_FULL_SCALE = 1024;         // channel output at 100 % (simulator getChannelsOutputs)
export const ETHOS_SWEEP_TOLERANCE = 8;       // output units (4 us) a channel may differ from the value of its position
export const ETHOS_STICKS = Object.freeze({ A: 'Aileron', E: 'Elevator', T: 'Throttle', R: 'Rudder' });
// Ethos stores the variables with the model: at power on this delay (0.1 s) lets "not tuning" put them back to 0
const TUNING_DELAY = ARM_STEP_DELAY;
const RATES_MAX = 9;                          // rates of one weight; with more the converter gives no model back (measured, 26.2.1)
const ARM_SWEEP_WAIT_MS = 800;                // longer than ARM_STEP_DELAY (delayOn of a logic switch counts in 0.1 s too)
const STICK_NAMES = Object.freeze({ A: 'Ail', E: 'Ele', T: 'Thr', R: 'Rud' });

const ALWAYS = Object.freeze({ category: 'always_on', member: 0 });
const MAX = Object.freeze({ category: 'special', member: 'SPECIAL_VALUE_MAX' });
const source = (category, member) => ({ category, member });
const not = (condition) => ({ ...condition, options: 1 });      // options bit 0: inverted
// In-flight tuning of a preset. trim: members of the category trim, in the order of the sticks; button: index of
// setTrimPressed() in the simulator (its sticks stand in mode 2)
const TUNING_TRIMS = Object.freeze({ select: { trim: 2, button: 1 }, value: { trim: 0, button: 0 } });
const TRIM_BUTTONS = 8;                       // both ends of the four stick trims (category trim_position)
const PARAMETER = source('var', 0);
const ADJUST = source('var', 1);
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

// ethosModel({ template, view, board, rcmap, modelName, preset, voice })
//   template:  TEMPLATES entry of the Ethos row; view: assignmentModel().view (rows, knobs, ranges) of the same model
//   board:     ETHOS_BOARDS target whose simulator makes the file (ethosBoards.js), with a source table
//   rcmap:     INAV stick order (letter k = stick of CH(k+1)), default AETR; modelName: as the EdgeTX file's
//   preset:    the channels of a preset (generatePresetModel()), which then stand for those of the switches of view and of its
//             OSD knob; null = Custom model
//   voice:     id of the voice (voices.js) that announces the modes of a preset, false = none
// Returns { ok, patch: { name, ...ethosParts() }, channels, findings }. channels: [{ channel, kind 'stick' | 'switch' | 'knob' | 'levels',
// name, member, simKind?, values? (per position), modes? (box ids per position), says? (announcement
// per position, <voice id><sound> or null), source? (firmware name of a knob) }].
// ok = no error finding: only then may it go to the simulator.
export function ethosModel({ template, view, board, rcmap = DEFAULT_RCMAP, modelName = DEFAULT_MODEL_NAME, preset = null, voice = false }) {
    const findings = [];
    const entry = ethosBoard(board);
    const sources = entry && entry.sources;
    if (!sources) {
        findings.push(finding('error', 'NO_TABLE', `No measured Ethos source table for ${board}`, [board]));
        return { ok: false, patch: null, channels: [], findings };
    }
    const channels = [];
    // Announcements per level: what the voice says there, where it says anything on the channel
    const saysOf = (levels) => {
        const says = levels.map(({ say }) => (voice && say ? `${voice}${say}` : null));
        return says.some(Boolean) ? { says } : {};
    };
    parseRcmap(rcmap || DEFAULT_RCMAP).forEach((letter, k) => {
        channels.push({ channel: k + 1, kind: 'stick', name: STICK_NAMES[letter], stick: letter, member: sources.analogs[ETHOS_STICKS[letter]] });
    });
    // The channel of one switch
    const addSwitch = (name, channel, modes, says = {}) => {
        const element = findElement(template, name);
        const entryOf = Object.hasOwn(sources.switches, name) ? sources.switches[name] : null;
        if (!isSwitch(element) || !KINDS[element.type] || !entryOf) {
            findings.push(finding('error', 'UNKNOWN_SWITCH', `${name} is no switch of the Ethos target ${board}`, [name, board]));
            return;
        }
        const [member, kind] = entryOf;
        if (KINDS[element.type] !== kind) {
            findings.push(finding('error', 'SWITCH_KIND', `${name} is ${kind} on ${board}, the radio's row says ${KINDS[element.type]}`, [name, kind, board]));
            return;
        }
        channels.push({ channel, kind: 'switch', name, sw: name, member, simKind: kind, values: ethosPositionValues(element), modes, ...says });
    };
    if (preset) presetChannels({ template, sources, board, preset, findings, addSwitch, saysOf }).forEach((c) => channels.push(c));
    else view.rows.filter((row) => row.channel).forEach((row) => {
        if (row.cells.some((cell) => cell.pair)) {
            findings.push(finding('error', 'ARM_PAIR', `ARM on a pair of buttons (${row.sw}) is not available on Ethos yet`, [row.sw]));
            return;
        }
        if (row.channel <= NON_AUX_CHANNEL_COUNT || row.channel > RC_CHANNEL_COUNT) {
            findings.push(finding('error', 'BAD_CHANNEL', `${row.sw} maps to CH${row.channel}`, [row.sw, row.channel]));
            return;
        }
        addSwitch(row.sw, row.channel, row.cells.map((cell) => modeIds(cell.value)));
    });
    (view.knobs || []).filter((knob) => knob.channel).forEach((knob) => {
        const steps = channels.find((c) => c.knob === knob.sw);     // the OSD knob of a preset
        if (knob.steps && knob.armOnly === undefined && !steps) {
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
        if (steps) {
            steps.member = analog.member;
            steps.source = analog.firmware;
            return;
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
    channels.filter((c) => c.kind === 'levels' && rateLines(c).length > RATES_MAX).forEach((c) => {
        findings.push(finding('error', 'TOO_MANY_LINES', `CH${c.channel} has more switch positions than one Ethos mix takes`, [c.channel]));
    });
    const used = new Map();
    channels.forEach((c) => {
        if (used.has(c.channel)) {
            findings.push(finding('error', 'CHANNEL_TWICE', `CH${c.channel} carries ${used.get(c.channel)} and ${c.name}`, [c.channel, used.get(c.channel), c.name]));
        }
        used.set(c.channel, c.name);
    });
    channels.sort((a, b) => a.channel - b.channel);
    if (channels.some((c) => c.kind === 'arm')) {
        findings.push(finding('info', 'NO_BASICS_ARM_STEP', 'The arm lock of the Ethos model does not check the throttle. After a restart of the radio, also in flight, it arms only once the control has left the ARM step and come back. Until then it sends disarm. No flight timer, stick trims or switch warning; set them up on the radio if wanted'));
    } else {
        findings.push(finding('info', 'NO_BASICS', 'The Ethos model has no arm lock, flight timer, stick trims or switch warning; set them up on the radio if wanted'));
    }
    if (preset) findings.push(finding('info', 'NO_BASICS_PRESET', 'The Ethos model of a preset has no button for stick commands yet'));
    findings.push(finding('warn', 'RF_NOT_SET', 'No RF module settings in the model: it transmits nothing until the module is set up on the radio'));

    const nameFindings = [];
    const name = cleanName(String(modelName || '').trim() || DEFAULT_MODEL_NAME, ETHOS_MODEL_NAME_MAX, 'Model name', nameFindings);
    findings.push(...nameFindings);
    const ok = !findings.some((f) => f.level === 'error');
    return { ok, patch: ok ? { name, ...ethosParts(channels) } : null, channels: ok ? channels : [], findings };
}

// The channels of a preset for ethosModel(): the one of a switch as addSwitch() makes it, every other one of kind 'levels':
// { channel, kind, name, base, values, modes (both per level), lines: [{ when, level }], knob? (its name; member and source
// come with the knob) }. when: positions as [switch, member of switch_position], the names of the generator as text ('@armed').
// ARM on a step of a knob is the knob's own channel.
function presetChannels({ template, sources, board, preset, findings, addSwitch, saysOf }) {
    const out = [];
    preset.filter((c) => !c.step).forEach((c) => {
        const modes = c.levels.map((level) => level.modes.slice());
        if (c.pair) {
            findings.push(finding('error', 'ARM_PAIR', `ARM on a pair of buttons (${c.pair.join(' + ')}) is not available on Ethos yet`, [c.pair.join(' + ')]));
            return;
        }
        if (c.source) {
            addSwitch(c.source, c.channel, modes, saysOf(c.levels));
            return;
        }
        const conditions = c.lines.flatMap((l) => l.when);
        if (conditions.some((w) => /^!?@left/.test(w))) {
            findings.push(finding('error', 'LAUNCH_THEN', `${c.name}: NAV LAUNCH and another navigation mode on one position are not available on Ethos yet`, [c.name]));
            return;
        }
        const condition = (w) => {
            const [sw, pos] = [w.slice(0, -1), Number(w.slice(-1))];
            return w.startsWith('@') || w.startsWith('Trim') ? w : [sw, 3 * sources.switches[sw][0] + pos];
        };
        const unknown = conditions.map((w) => w.slice(0, -1)).find((sw, i) => !/^(@|Trim)/.test(conditions[i]) && (!findElement(template, sw) || !Object.hasOwn(sources.switches, sw)));
        if (unknown) {
            findings.push(finding('error', 'UNKNOWN_SWITCH', `${unknown} is no switch of the Ethos target ${board}`, [unknown, board]));
            return;
        }
        out.push({
            channel: c.channel, kind: 'levels', name: c.name, base: c.base, values: c.levels.map((level) => calc100toRESX(level.weight)), modes, ...saysOf(c.levels),
            lines: c.role === 'OSD' ? stepThresholds(c.levels.length).map((_, k) => ({ when: [`@step${k + 1}`], level: k + 1 }))
                : c.lines.map((l) => ({ when: l.when.map(condition), level: l.level })),
            ...(c.role === 'OSD' ? { knob: OSD_KNOB } : {}),
        });
    });
    return out;
}

// The arm lock of a channel of kind 'arm': the logic switches of the model, in this order (member = index)
const ARM_LOGIC = Object.freeze({ outer: 0, inner: 1, away: 2, seen: 3, go: 4, hold: 5, armed: 6 });

const logicSwitch = (name, [key, values], options = {}) => ({
    activeCondition: { ...ALWAYS }, checkInterval: 10, comment: '', confirmOff: false, confirmOn: false, delayOff: 0, delayOn: 0,
    key, maxDuration: 0, minDuration: 0, name, negative: false, values, ...options,
});

function armLogic({ member, lo, hi }) {
    const at = (name) => ({ category: 'logic_switch', member: ARM_LOGIC[name] });
    const analog = { category: 'analog', member };
    // null = end of the travel: no border there
    const step = (margin) => {
        if (lo === null) return ['lt', [analog, hi - margin]];
        if (hi === null) return ['gt', [analog, lo + margin]];
        return ['range', [analog, lo + margin, hi - margin]];
    };
    const logic = (name, test, options) => logicSwitch(`Arm ${name}`, test, options);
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

// The keys of the model the channels make: mixes, logicSwitches with ARM on a step or a preset, vars with in-flight
// tuning, functions with announcements
export function ethosParts(channels) {
    const arm = channels.find((c) => c.kind === 'arm');
    const logicSwitches = arm ? armLogic(arm) : [];
    const { rateOf, vars } = levelLogic(channels, logicSwitches);
    const mixes = ethosMixes(channels, rateOf);
    const functions = announcements(channels, logicSwitches);
    return { mixes, ...(logicSwitches.length ? { logicSwitches } : {}), ...(vars ? { vars } : {}), ...(functions.length ? { functions } : {}) };
}

// One special function per run of neighbouring levels with the same announcement: it plays once when the channel comes into
// the window of these levels (whole %: Ethos stores no others for a channel), not when the model is loaded. voice 0 = the main voice of the radio; its user files lie in
// audio/<language>/<voice>/, names without folder and extension (js/main/ethosStorage.js puts them there)
function announcements(channels, logicSwitches) {
    return channels.filter((c) => c.says).flatMap((c) => c.says.flatMap((say, lo) => {
        if (!say || c.says[lo - 1] === say) return [];
        let hi = lo;
        while (c.says[hi + 1] === say) hi++;
        if (lo === 0 && hi === c.says.length - 1) return [];     // on every level: nothing changes that could be said
        const member = logicSwitches.push(logicSwitch(`Say ${say}`, ['range', [source('channel', c.channel - 1), ...levelWindow(c, lo, hi).map(Math.round)]])) - 1;
        return [{
            enable: true, activeCondition: source('logic_switch', member), key: 'play_audio', repeat: 0, skipOnModelLoad: 1, priority: 0,
            resetCondition: null, voice: 0, elements: [{ key: 0, filename: say, haptic: false }],
        }];
    }));
}

// The announcements a patch of ethosModel() plays (soundFiles()), each once
export const ethosSounds = ({ functions = [] }) => soundFiles([...new Set(functions.flatMap((f) => f.elements.map((e) => e.filename)))]);

// The lines of a channel of kind 'levels' for its rates, the highest priority first: one each, with more than RATES_MAX
// those of the same level next to each other together
function rateLines({ lines }) {
    const each = lines.map((l) => [l]).reverse();
    if (each.length <= RATES_MAX) return each;
    return each.reduce((out, [l]) => {
        if (out.length && out.at(-1)[0].level === l.level) out.at(-1).push(l);
        else out.push([l]);
        return out;
    }, []);
}

const armSwitchOf = (channels) => channels.find((c) => c.kind === 'switch' && c.modes.some((ids) => ids.includes(BOX.ARM)));
const holds = (c, name) => c.lines.some((l) => l.when.includes(name));

// Levels lo..hi of a channel as [from, to] in %, half way to the neighbours
const levelWindow = ({ values }, lo, hi) => [lo > 0 ? percent((values[lo - 1] + values[lo]) / 2) : -110, hi < values.length - 1 ? percent((values[hi] + values[hi + 1]) / 2) : 110];

// The conditions of the lines of the channels of kind 'levels': adds their logic switches to logicSwitches; rateOf(lines)
// = the source that is on while one of these lines is. vars: the variables of the in-flight tuning, null without
function levelLogic(channels, logicSwitches) {
    const levels = channels.filter((c) => c.kind === 'levels');
    const add = (name, test, options) => source('logic_switch', logicSwitches.push(logicSwitch(name, test, options)) - 1);
    const named = new Map();
    const arm = armSwitchOf(channels);
    if (arm) named.set('@armed', source('switch_position', ethosSwitchPosition(arm.member, arm.simKind, arm.modes.findIndex((ids) => ids.includes(BOX.ARM)))));
    else if (channels.some((c) => c.kind === 'arm')) named.set('@armed', source('logic_switch', ARM_LOGIC.armed));
    const knob = levels.find((c) => c.knob);
    if (knob) stepThresholds(knob.values.length).forEach((t, k) => named.set(`@step${k + 1}`, add(`${knob.name} ${k + 2}`, ['gt', [source('analog', knob.member), t]])));
    const select = levels.find((c) => holds(c, '@sel1'));
    let vars = null;
    if (select && knob) {
        const manual = channels.filter((c) => c.kind === 'levels' || c.kind === 'switch').flatMap((c) => c.modes.map((ids, i) => (ids.includes(BOX.MANUAL) ? add('Manual', ['range', [source('channel', c.channel - 1), ...levelWindow(c, i, i)]]) : null))).filter(Boolean);
        // Ethos drops an "and" with a single condition
        const tuning = add('Tuning', ['and', [named.get(`@step${knob.values.length - 1}`), ...(manual.length ? manual.map(not) : [{ ...ALWAYS }])]], { delayOn: TUNING_DELAY });
        named.set('@tuning', tuning);
        select.lines.forEach((l, k) => named.set(`@sel${k + 1}`, add(`Parameter ${k + 1}`, ['gt', [{ ...PARAMETER }, k]])));
        named.set('@chosen', named.get('@sel1'));
        named.set('TrimRudLeft', add('Adjust down', ['lt', [{ ...ADJUST }, -50]]));
        named.set('TrimRudRight', add('Adjust up', ['gt', [{ ...ADJUST }, 50]]));
        const pressed = add('Trim pressed', ['or', Array.from({ length: TRIM_BUTTONS }, (_, i) => source('trim_position', i))]);
        // numbers of a variable count in 0.1
        const set0 = (condition) => ({ condition, function: 0, source: 0, step: 10 });
        const trim = ({ trim: member }, step) => ({ condition: { ...tuning }, function: 8, source: source('trim', member), step });
        const variable = (name, min, max, actions) => ({ key: 0, name, comment: '', values: { defaultValue: 0, rates: [] }, min, max, actions });
        vars = [
            variable('Parameter', 0, 10 * select.lines.length, [trim(TUNING_TRIMS.select, 10), set0(not(tuning))]),
            variable('Adjust', -1000, 1000, [trim(TUNING_TRIMS.value, 1000), set0(not(pressed)), set0(not(tuning))]),
        ];
    }
    const single = (w) => (Array.isArray(w) ? source('switch_position', w[1]) : { ...named.get(w) });
    const conditionOf = (when) => {
        const key = when.join();
        if (when.length > 1 && !named.has(key)) named.set(key, add(when.map((w) => (Array.isArray(w) ? w[0] : w.replace('@', ''))).join('+').slice(0, ETHOS_MIX_NAME_MAX), ['and', when.map(single)]));
        return when.length > 1 ? { ...named.get(key) } : single(when[0]);
    };
    const rateOf = (lines) => (lines.length === 1 ? conditionOf(lines[0].when)
        : add(lines.map((l) => conditionOf(l.when).member).join('/').slice(0, ETHOS_MIX_NAME_MAX), ['or', lines.map((l) => conditionOf(l.when))]));
    return { rateOf, vars };
}

// The mixes of channels (ethosModel().channels), one per channel in their order. rateOf: levelLogic()
export function ethosMixes(channels, rateOf = null) {
    return channels.map((c) => {
        if (c.kind === 'levels') {
            const rates = rateLines(c).map((lines) => ({ condition: rateOf(lines), value: percent(c.values[lines[0].level]) }));
            return freeMix(c.name, c.channel, { ...MAX }, [{ activeCondition: { ...ALWAYS }, key: 'weight', weight: { defaultValue: percent(c.values[c.base]), rates } }]);
        }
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
// one of its equal steps; and patch exactly the parts of these channels (ethosParts()), so the sweep
// plan made from the channels covers every mix.
export function ethosModelMatches({ patch, channels, sources }) {
    if (!patch || typeof patch.name !== 'string' || patch.name.length === 0 || patch.name.length > ETHOS_MODEL_NAME_MAX) return false;
    if (!Array.isArray(patch.mixes) || !Array.isArray(channels) || channels.includes(undefined) || channels.length < NON_AUX_CHANNEL_COUNT || !sources || !sources.analogs) return false;
    const sticks = new Set();
    const fits = channels.every((c, i) => {
        if (!c || typeof c !== 'object' || !isInt(c.channel, 1, RC_CHANNEL_COUNT) || (i > 0 && c.channel <= channels[i - 1].channel)) return false;
        if (typeof c.name !== 'string' || c.name.length === 0 || (c.kind !== 'levels' && !Number.isInteger(c.member))) return false;
        if ((c.kind === 'stick' || c.kind === 'knob') && c.modes !== undefined) return false;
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
        if (c.kind === 'levels') return levelsMatch(c, sources);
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
    if (!fits || sticks.size !== NON_AUX_CHANNEL_COUNT || channels.filter((c) => c.knob).length > 1) return false;
    // a condition that needs a channel the model does not have
    const levels = channels.filter((c) => c.kind === 'levels');
    if (!channels.every((c) => c.says === undefined || (c.modes && saysMatch(c)))) return false;
    const select = levels.some((c) => c.knob) ? levels.find((c) => holds(c, '@sel1')) : null;
    const given = (c, w) => {
        if (w === '@armed') return channels.some((other) => other.kind === 'arm') || Boolean(armSwitchOf(channels));
        if (w.startsWith('@step')) return Boolean(c.knob);
        return w.startsWith('@sel') ? c === select : Boolean(select);
    };
    if (levels.some((c) => c.lines.some((l) => l.when.some((w) => !Array.isArray(w) && !given(c, w))))) return false;
    const parts = ethosParts(channels);
    return ['mixes', 'logicSwitches', 'vars', 'functions'].every((key) => JSON.stringify(patch[key]) === JSON.stringify(parts[key]));
}

// The announcements of a channel: null, or the sound of a mode of that level, or the one for none
const saysMatch = ({ says, modes, kind }) => kind !== 'arm' && Array.isArray(says) && says.length === modes.length
    && says.every((say, i) => say === null || (typeof say === 'string' && isVoice(say.slice(0, 2))
        && (modes[i].length ? modes[i].some((id) => SOUND_FILES[id] === say.slice(2)) : say.slice(2) === ACRO_SOUND)));

const NAMED_CONDITION = /^(@armed|@tuning|@chosen|@sel[1-5]|@step[1-5]|TrimRudLeft|TrimRudRight)$/;

// A channel of kind 'levels' as presetChannels() makes it: never with ARM, every condition a position of a switch of the
// table or one of the names above
function levelsMatch(c, sources) {
    const count = Array.isArray(c.values) ? c.values.length : 0;
    const position = ([sw, member]) => {
        const entry = Object.hasOwn(sources.switches || {}, sw) ? sources.switches[sw] : null;
        return Boolean(entry) && isInt(member, 0, Infinity) && Math.floor(member / 3) === entry[0] && (entry[1] === '3POS' || member % 3 !== 1);
    };
    return count > 0 && c.values.every((v, i) => isInt(v, -ETHOS_FULL_SCALE, ETHOS_FULL_SCALE) && (i === 0 || v > c.values[i - 1])) && isInt(c.base, 0, count - 1)
        && Array.isArray(c.modes) && c.modes.length === count && c.modes.every((ids) => Array.isArray(ids) && ids.every((id) => Number.isInteger(id) && id !== BOX.ARM))
        && Array.isArray(c.lines) && c.lines.every((l) => l && isInt(l.level, 0, count - 1) && Array.isArray(l.when) && l.when.length > 0
            && l.when.every((w) => (Array.isArray(w) ? w.length === 2 && position(w) : NAMED_CONDITION.test(w))))
        && c.lines.every((l, k) => l.when.every((w) => !/^@s(el|tep)/.test(w) || w.endsWith(String(k + 1))))
        && (c.knob === undefined || (Object.hasOwn(sources.analogs, c.source) && sources.analogs[c.source] === c.member && KNOB_STEP_COUNTS.includes(count) && c.lines.length < count
            && Boolean(sources.analogIndex) && Object.hasOwn(sources.analogIndex, c.member)));
}

// Position of a switch as the category switch_position counts it: 0 up, 1 middle, 2 down
const positionIn = (kind, pos) => ethosSwitchPosition(0, kind, pos);

// What each channel must send in a state: { channel: value }, sticks and knobs at value (0 = centre unless moved).
// positions: { switch: 0 up | 1 middle | 2 down }.
// at: the state for the channels of kind 'levels': knob (% of the OSD knob), parameter (0..5), adjust (-1, 0, 1)
function expectedOutputs(channels, positions, moved, armed = false, at = {}) {
    const { knob = 0, parameter = 0, adjust = 0 } = at;
    const out = {};
    const arm = armSwitchOf(channels);
    const osd = channels.find((c) => c.knob);
    const top = osd ? stepThresholds(osd.values.length).at(-1) : null;
    const indexAt = (c) => (c.simKind === '3POS' ? positions[c.sw] : positions[c.sw] / 2);
    const isOn = (w) => {
        if (Array.isArray(w)) return positions[w[0]] === w[1] % 3;
        if (w === '@armed') return arm ? arm.modes[indexAt(arm)].includes(BOX.ARM) : armed;
        if (w.startsWith('@step')) return knob > stepThresholds(osd.values.length)[Number(w.slice(5)) - 1];
        if (w === '@tuning') return knob > top;
        if (w.startsWith('Trim')) return adjust === (w === 'TrimRudLeft' ? -1 : 1);
        return parameter >= (w === '@chosen' ? 1 : Number(w.slice(4)));
    };
    channels.forEach((c) => {
        if (c.kind === 'arm') {
            out[c.channel] = c.values[armed ? 1 : 0];
            return;
        }
        if (c.kind === 'levels') {
            const on = c.lines.filter((l) => l.when.every(isOn));
            out[c.channel] = c.values[on.length ? on.at(-1).level : c.base];
            return;
        }
        if (c.kind === 'switch') out[c.channel] = c.values[indexAt(c)];
        else out[c.channel] = moved === c.channel ? ETHOS_FULL_SCALE : 0;
    });
    return out;
}

// Steps of the sweep: { switches: [[index, value]], analogs: [[index, value]], expect: { channel: value }, label }.
// First every switch up and every stick and knob centred, then each position of each switch on its own (the others
// up), then each stick and knob to its end on its own. Last a knob with ARM on a step: until then it stands centred, not
// armed even when that is the ARM step (it stood there from the start); then every other step, the ARM step after a
// wait (wait: ms before the outputs are read), and every other step again. A preset: levelSteps() before that. sources: the target's table (setAnalogPosition() indexes).
export function ethosSweepPlan(channels, sources) {
    const switches = channels.filter((c) => c.kind === 'switch');
    const analogs = channels.filter((c) => c.kind === 'stick' || c.kind === 'knob');
    const levels = channels.filter((c) => c.kind === 'levels');
    const osd = levels.find((c) => c.knob);
    const arm = channels.find((c) => c.kind === 'arm');
    const indexOf = (member) => (sources.analogIndex && Object.hasOwn(sources.analogIndex, member) ? sources.analogIndex[member] : null);
    const kinds = new Map(switches.map((c) => [c.sw, [c.member, c.simKind]]));
    levels.forEach((c) => c.lines.forEach((l) => l.when.filter(Array.isArray).forEach(([sw]) => kinds.set(sw, sources.switches[sw]))));
    const positions = Object.fromEntries([...kinds.keys()].map((sw) => [sw, 0]));
    const switchesNow = () => [...kinds].map(([sw, [member]]) => [member, [-100, 0, 100][positions[sw]]]);
    const steps = [{
        label: 'start',
        switches: switchesNow(),
        analogs: analogs.concat(arm || [], osd || []).map((c) => indexOf(c.member)).filter((i) => i !== null).map((i) => [i, 0]),
        expect: expectedOutputs(channels, positions, null),
    }];
    switches.forEach((c) => {
        for (let pos = 1; pos < c.values.length; pos++) {
            positions[c.sw] = positionIn(c.simKind, pos);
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
    if (levels.length) steps.push(...levelSteps({ channels, levels, osd, kinds, positions, switchesNow, knobIndex: osd ? indexOf(osd.member) : null }));
    if (arm && indexOf(arm.member) !== null) {
        const borders = [-100, ...stepThresholds(arm.count), 100];
        const centres = borders.slice(1).map((hi, i) => ({ at: Math.round((borders[i] + hi) / 2), on: (arm.lo ?? -100) === borders[i] }));
        const step = ({ at, on }, wait) => steps.push({
            label: `${arm.name} ${at} %`, switches: [], analogs: [[indexOf(arm.member), at]], expect: expectedOutputs(channels, positions, null, on), ...(wait ? { wait: ARM_SWEEP_WAIT_MS } : {}),
        });
        const others = centres.filter((c) => !c.on);
        others.forEach((c, i) => step(c, i === others.length - 1));
        step(centres.find((c) => c.on), true);
        // the lines of a preset that need ARM (MULTI FUNCTION), armed
        levels.flatMap((c) => c.lines).filter((l) => l.when.includes('@armed')).forEach((l) => {
            const at = l.when.filter(Array.isArray);
            [2, 0].forEach((back) => {
                at.forEach(([sw, member]) => { positions[sw] = back ? member % 3 : 0; });
                steps.push({ label: `${arm.name} + ${at.map(([sw]) => sw).join(' + ')} ${back}`, switches: switchesNow(), analogs: [], expect: expectedOutputs(channels, positions, null, true) });
            });
        });
        others.forEach((c) => step(c, false));
    }
    return steps;
}

// The steps for the channels of kind 'levels': the switches of each channel in every combination (in every combination of two
// of them where that is more than SWEEP_COMBINATIONS), the steps of the OSD knob, and at its top the in-flight tuning
// (taps: trim buttons pressed shortly, trims: held or released before the outputs are read): the parameters up and
// down, the values, both in MANUAL, and none left after the knob was turned back
const SWEEP_COMBINATIONS = 100;
function levelSteps({ channels, levels, osd, kinds, positions, switchesNow, knobIndex }) {
    const steps = [];
    const at = { knob: 0, parameter: 0, adjust: 0 };
    const push = (label, more = {}) => steps.push({ label, switches: switchesNow(), analogs: [], expect: expectedOutputs(channels, positions, null, false, at), ...more });
    const place = (combination) => Object.keys(positions).forEach((sw) => { positions[sw] = combination[sw] || 0; });
    const armSwitch = (armSwitchOf(channels) || {}).sw;
    const combinations = (names) => names.reduce((list, sw) => list.flatMap((c) => (kinds.get(sw)[1] === '3POS' ? [0, 1, 2] : [0, 2]).map((pos) => ({ ...c, [sw]: pos }))), [{}]);
    const switchesOf = (c) => [...new Set(c.lines.flatMap((l) => l.when.flatMap((w) => (Array.isArray(w) ? [w[0]] : w === '@armed' && armSwitch ? [armSwitch] : []))))];
    const all = (c) => combinations(switchesOf(c));
    const seen = new Set([Object.values(positions).join()]);         // all up: the start of the sweep
    levels.forEach((c) => {
        const names = switchesOf(c);
        const every = all(c);
        const list = every.length <= SWEEP_COMBINATIONS ? every
            : names.flatMap((a, i) => names.slice(i + 1).flatMap((b) => combinations([a, b])));
        list.forEach((combination) => {
            place(combination);
            const key = Object.values(positions).join();
            if (!seen.has(key)) push(names.map((sw) => `${sw} ${positions[sw]}`).join(' '));
            seen.add(key);
        });
    });
    place({});
    if (!osd || knobIndex === null) return steps;
    const borders = [-100, ...stepThresholds(osd.values.length), 100];
    const turn = (value, more) => { at.knob = value; push(`${osd.name} ${value} %`, { analogs: [[knobIndex, value]], ...more }); };
    borders.slice(1).forEach((hi, i) => turn(Math.round((borders[i] + hi) / 2)));
    if (levels.some((c) => holds(c, '@sel1'))) {
        const sends = (parameter) => expectedOutputs(channels, positions, null, false, { ...at, parameter });
        const flies = (id) => channels.some((c) => c.modes && c.kind !== 'arm' && c.modes[c.values.indexOf(sends(0)[c.channel])].includes(id));
        const find = (test) => levels.flatMap(all).concat(channels.filter((c) => c.kind === 'switch').flatMap((c) => combinations([c.sw])))
            .find((combination) => { place(combination); return test(); });
        const chosen = levels.find((c) => holds(c, '@chosen'));
        // tuning modes on, so the chosen parameter must take them away
        const tuning = find(() => !flies(BOX.MANUAL) && Boolean(chosen) && sends(0)[chosen.channel] !== sends(1)[chosen.channel]) || find(() => !flies(BOX.MANUAL)) || {};
        const manual = find(() => flies(BOX.MANUAL));
        const { select, value } = TUNING_TRIMS;
        const last = channels.find((c) => c.kind === 'levels' && holds(c, '@sel1')).lines.length;
        const tap = (direction, parameter) => { at.parameter = parameter; push(`${osd.name} top, parameter ${parameter}`, { taps: [[select.button, direction]] }); };
        const hold = (direction, adjust, label) => { at.adjust = adjust; push(`${osd.name} top, ${label}`, { trims: [[value.button, direction]] }); };
        const wait = { wait: ARM_SWEEP_WAIT_MS };        // TUNING_DELAY
        place(tuning);
        push(`${osd.name} top`, wait);
        for (let k = 1; k <= last; k++) tap(1, k);
        tap(1, last);
        tap(-1, last - 1);
        [-1, 1].forEach((direction) => { hold(direction, direction, `adjust ${direction}`); hold(0, 0, 'adjust released'); });
        if (manual) {
            place(manual);
            at.parameter = 0;
            push(`${osd.name} top, MANUAL`);
            tap(1, 0);
            hold(1, 0, 'adjust in MANUAL');
            hold(0, 0, 'adjust released in MANUAL');
            place(tuning);
            push(`${osd.name} top, tuning again`, wait);
            tap(1, 1);
        }
        at.parameter = 0;
        turn(0);
        turn(Math.round((borders.at(-2) + 100) / 2), wait);
        place({});
    }
    turn(0);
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
            // the levels of a preset: the ranges must be those of the modes the wizard shows
            if (c.kind === 'levels' && JSON.stringify(wantIds) !== JSON.stringify([...(c.modes[pos] || [])].sort((a, b) => a - b))) {
                problem('RANGES', `${step.label}: CH${channel} has ranges for ${wantIds.join('+') || '-'}, the wizard shows ${(c.modes[pos] || []).join('+') || '-'}`, [step.label, channel]);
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
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort(byCodeUnit).map((k) => [k, sorted(value[k])]));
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

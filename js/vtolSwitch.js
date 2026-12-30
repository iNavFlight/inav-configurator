'use strict';

/*
 * One three position switch for a VTOL: fixed wing | multirotor | multirotor holding position
 * and altitude. Moving it between fixed wing and multirotor runs the transition.
 *
 * Pure module: no DOM, no MSP, no i18n.
 *
 * The switch channel alone cannot do it: while a navigation mode is active the firmware
 * refuses to change the mixer profile (mixer_profile.c outputProfileHotSwitch), so NAV POSHOLD
 * directly on the third position would leave an airplane circling that is switched there from
 * fixed wing. Logic conditions therefore put the state of the aircraft on a helper channel
 * (RC_CHANNEL_OVERRIDE), and the modes listen to that:
 *   REST        airplane
 *   LEAVING     transition over, the airplane profile takes over next
 *   TRANSITION  multirotor profile with MIXER TRANSITION
 *   HOVER       multirotor
 *   HOLD        multirotor, switch in the third position
 *
 * controller: the firmware runs the transition (vtol_autotransition_always, boards with more
 * than 512 KB flash). HOVER is on as long as the multirotor profile is, so ANGLE stays on until
 * the airplane profile takes over, although the switch has left the multirotor positions.
 *
 * Otherwise the logic conditions run it by time, as a pilot does with MIXER TRANSITION. Tail
 * sitters need this: the firmware's controller does not bring them back to hover without an
 * airspeed sensor (mixer_profile.c mixerATReadyForHotSwitch). Arming resets all logic
 * conditions (fc_core.c tryArm), so a running time alone must never mean a transition: every
 * state but REST needs the multirotor profile, and a transition to hover needs the switch to
 * have been on fixed wing since arming. Disarmed the profile follows the switch at once, as with
 * the controller (time is 0 then).
 *
 * Logic conditions run at 10 Hz, modes with every RC frame. The multirotor positions of the
 * switch therefore also select the profile and ANGLE directly, and the helper channel holds
 * both until the conditions have seen the switch leave.
 */

import { LC, SW_LIMITS, logicCondition, operand, isFreeLogicCondition, linkedLogicConditions, sameLogicCondition, rcChannelsInRules,
    EMPTY_LOGIC_CONDITION, PLATFORM } from './servoWizardGenerator.js';
import { sameLogicCondition as sameWithFlags } from './servoWizardSession.js';

// Permanent box ids, src/main/fc/fc_msp_box.c
const BOX = { ANGLE: 1, NAV_ALTHOLD: 3, NAV_POSHOLD: 11, MIXER_PROFILE_2: 62, MIXER_TRANSITION: 63 };

const RANGE_MAX = 2100;
const HOVER_PROFILE = 2;    // operand ACTIVE_MIXER_PROFILE counts from 1
const isHoverPlatform = (platform) => [PLATFORM.MULTIROTOR, PLATFORM.TRICOPTER].includes(platform);
/*
 * mixer_switch_trans_timer in 0.1 s for a profile (from 0) where it is at its default 0: the profile
 * would change at once. The firmware reads the one of the profile the transition starts in
 * (mixer_profile.c mixerATReadyForHotSwitch): that of the airplane profile is the time to hover.
 * ramp: of the profile, in ms, 0 where the transition runs without it or without the dynamic mixer.
 * With the one the servo wizard gives a tilt rotor (js/vtolBuild.js TILT_RAMP) the way to hover is
 * shorter: once the motors are up, the airplane profile only half controls it. A longer ramp of the
 * user's own keeps the longer time, or more where it needs it, up to the highest the FC takes, in
 * either profile: else the profile changes before the ramp has ended. Any other VTOL has the longer
 * time both ways.
 */
const TRANSITION_TIMER = 50;
const TILT_TIMER_TO_HOVER = 30;
const TIMER_MAX = 200;      // settings.yaml mixer_switch_trans_timer
const RAMP_PER_TIMER = 80;  // ms of the ramp per 0.1 s of the timer: it ends after 80 % (js/vtolWrite.js fitTransition)
// The smallest timer for this ramp
const shortestTimer = (ramp) => Math.ceil(ramp / RAMP_PER_TIMER);
function transitionTimer(index, ramp) {
    if (!ramp) return TRANSITION_TIMER;
    const shortest = shortestTimer(ramp);
    if (index === 0 && shortest <= TILT_TIMER_TO_HOVER) return TILT_TIMER_TO_HOVER;
    return Math.min(Math.max(TRANSITION_TIMER, shortest), TIMER_MAX);
}

// Helper channel: value of each state and the edges of its mode ranges (25 us grid)
const REST_US = 1500;
const STATE = {
    LEAVING: { value: 1575, start: 1550, end: 1600 },
    TRANSITION: { value: 1650, start: 1600, end: 1700 },
    HOVER: { value: 1750, start: 1700, end: 1800 },
    HOLD: { value: 1850, start: 1800, end: 1900 },
};

// us, and ms where mixer_switch_trans_timer is 0
const DEFAULTS = { low: 1300, high: 1700, toFixedWing: 5000, toHover: 2000 };

const overrideChannel = (index, activator, channel, value) =>
    logicCondition(index, activator, LC.OP_OVERRIDE_RC_CHANNEL, operand.value(channel), operand.value(value));

// Switch at or above a zone limit, as the mode ranges (start <= us < end)
const above = (index, activator, s, limit) =>
    logicCondition(index, activator, LC.OP_GREATER_THAN, operand.channel(s.channel), operand.value(limit - 1));

const inHoverProfile = (index, activator) =>
    logicCondition(index, activator, LC.OP_EQUAL, operand.flight(LC.FLIGHT_ACTIVE_MIXER_PROFILE), operand.value(HOVER_PROFILE));

function controllerConditions([profile, rest, hover, hold, holdState], s) {
    return [
        inHoverProfile(profile, -1),
        overrideChannel(rest, -1, s.helper, REST_US),
        overrideChannel(hover, profile, s.helper, STATE.HOVER.value),
        above(hold, profile, s, s.high),
        overrideChannel(holdState, hold, s.helper, STATE.HOLD.value),
    ];
}

function timedConditions([wanted, unwanted, time, airplane, settled, changing, profile, rest, hover, hold, holdState,
    moving, transition, left, leaving], s) {
    const both = (index, a, b) => logicCondition(index, -1, LC.OP_AND, operand.lc(a), operand.lc(b));
    return [
        above(wanted, -1, s, s.low),
        logicCondition(unwanted, -1, LC.OP_NOT, operand.lc(wanted), operand.value(0)),
        logicCondition(time, -1, LC.OP_MUL, operand.flight(LC.FLIGHT_IS_ARMED), operand.value(s.toFixedWing)),
        logicCondition(airplane, -1, LC.OP_DELAY, operand.lc(unwanted), operand.lc(time)),
        logicCondition(settled, -1, LC.OP_DELAY, operand.lc(wanted), operand.value(s.toHover)),
        logicCondition(changing, time, LC.OP_STICKY, operand.lc(unwanted), operand.lc(settled)),
        inHoverProfile(profile, -1),
        // the last active override wins
        overrideChannel(rest, -1, s.helper, REST_US),
        overrideChannel(hover, profile, s.helper, STATE.HOVER.value),
        above(hold, profile, s, s.high),
        overrideChannel(holdState, hold, s.helper, STATE.HOLD.value),
        both(moving, profile, changing),
        overrideChannel(transition, moving, s.helper, STATE.TRANSITION.value),
        both(left, profile, airplane),
        overrideChannel(leaving, left, s.helper, STATE.LEAVING.value),
    ];
}

const CONTROLLER_COUNT = 5;
const TIMED_COUNT = 15;
const conditionsFor = (slots, s) => (s.controller ? controllerConditions : timedConditions)(slots, s);

function modeRanges(s) {
    const range = (id, channel, start, end) => ({ id, auxChannelIndex: channel - SW_LIMITS.RC_CHANNEL_MIN, range: { start, end } });
    const helper = (id, from, to) => range(id, s.helper, from.start, to.end);
    const switched = (id) => range(id, s.channel, s.low, RANGE_MAX);
    const hold = [BOX.NAV_POSHOLD, BOX.NAV_ALTHOLD].map((id) => helper(id, STATE.HOLD, STATE.HOLD)); // ALTHOLD: without GPS
    return s.controller
        ? [switched(BOX.MIXER_PROFILE_2), switched(BOX.ANGLE), helper(BOX.ANGLE, STATE.HOVER, STATE.HOLD), ...hold]
        : [switched(BOX.MIXER_PROFILE_2), helper(BOX.MIXER_PROFILE_2, STATE.TRANSITION, STATE.HOLD),
            switched(BOX.ANGLE), helper(BOX.ANGLE, STATE.LEAVING, STATE.HOLD),
            helper(BOX.MIXER_TRANSITION, STATE.TRANSITION, STATE.TRANSITION), ...hold];
}

const isUsedRange = (r) => r.range.start < r.range.end;
const changesProfile = (r) => [BOX.MIXER_PROFILE_2, BOX.MIXER_TRANSITION].includes(r.id);
const sameRange = (a, b) => a.id === b.id && a.auxChannelIndex === b.auxChannelIndex
    && a.range.start === b.range.start && a.range.end === b.range.end;

/*
 * The switch the FC holds, or null. conditions: all slots as plain objects, ranges:
 * FC.MODE_RANGES. Found by its HOLD override, then accepted only if every condition and range
 * is the one this module writes for these values.
 * Returns the settings of planVtolSwitch and { slots }.
 */
function readVtolSwitch(conditions, ranges) {
    const isOverride = (c, value) => c.enabled && c.operation === LC.OP_OVERRIDE_RC_CHANNEL && c.operandBValue === value;
    for (let last = 0; last < conditions.length; last++) {
        if (!isOverride(conditions[last], STATE.HOLD.value)) continue;
        const hold = conditions[conditions[last].activatorId];
        if (!hold) continue;
        const helper = conditions[last].operandAValue;
        const channel = hold.operandAValue;
        const direct = ranges.find((r) => r.id === BOX.MIXER_PROFILE_2 && r.auxChannelIndex === channel - SW_LIMITS.RC_CHANNEL_MIN);
        if (!direct) continue;
        const found = matchSlots(conditions, last, { channel, helper, low: direct.range.start, high: hold.operandBValue + 1 });
        if (found && modeRanges(found).every((want) => ranges.some((r) => sameRange(r, want)))) return found;
    }
    return null;
}

// Follows the references between the conditions back from the HOLD override
function matchSlots(conditions, holdState, base) {
    const override = (state) => conditions.findIndex((c) => c.enabled && c.operation === LC.OP_OVERRIDE_RC_CHANNEL
        && c.operandAValue === base.helper && c.operandBValue === state);
    const at = (i) => conditions[i] ?? {};
    const hold = at(holdState).activatorId;
    const profile = at(hold).activatorId;
    const [rest, hover, transition, leaving] = [REST_US, STATE.HOVER.value, STATE.TRANSITION.value, STATE.LEAVING.value].map(override);
    const controller = transition < 0;
    const moving = at(transition).activatorId;
    const left = at(leaving).activatorId;
    const changing = at(moving).operandBValue;
    const airplane = at(left).operandBValue;
    const { operandAValue: unwanted, operandBValue: settled } = at(changing);
    const time = at(airplane).operandBValue;
    const slots = controller ? [profile, rest, hover, hold, holdState]
        : [at(unwanted).operandAValue, unwanted, time, airplane, settled, changing, profile, rest, hover, hold, holdState, moving, transition, left, leaving];
    if (!slots.every((i) => conditions[i])) return null;
    const s = { ...DEFAULTS, ...base, controller };
    if (!controller) Object.assign(s, { toFixedWing: at(time).operandBValue, toHover: at(settled).operandBValue });
    return conditionsFor(slots, s).every((c) => sameLogicCondition(conditions[c.index], c)) ? { ...s, slots } : null;
}

/*
 * What to write for the switch.
 * wanted:     { channel, helper, controller, low?, high?, toFixedWing?, toHover? }
 *             channels from 1, helper from helperChannel(); null removes the switch
 * conditions: all slots of the FC; ranges: FC.MODE_RANGES without empty ones
 * current:    readVtolSwitch() of both
 * kept:       without current, a switch that is written anew (js/vtolWrite.js writeFinalVtol): its
 *             slots and its channel stay its own
 * rules:      servo rules [{ rate, condition }]; an empty slot they or other conditions refer to is not free
 * maxRanges:  ranges the FC can hold
 * Returns { conditions: [{ index, ... }] to write, ranges: the complete new list,
 * problems: [{ code, ... }] }; with problems nothing to write.
 */
function planVtolSwitch(wanted, { conditions, ranges, current, maxRanges, rules = [], kept = current }) {
    const own = current ? modeRanges(current) : [];
    const others = ranges.filter((r) => !own.some((o) => sameRange(o, r)));
    const cleared = (slots) => slots.map((index) => ({ index, ...EMPTY_LOGIC_CONDITION }));
    if (!wanted) return { conditions: cleared(current?.slots ?? []), ranges: others, problems: [] };

    const s = { ...DEFAULTS, ...wanted };
    const count = s.controller ? CONTROLLER_COUNT : TIMED_COUNT;
    const usable = new Set(current?.slots);
    const linked = linkedLogicConditions(conditions.map((c, i) => (usable.has(i) ? null : c)), rules);
    kept?.slots.forEach((i) => linked.delete(i));
    const slots = conditions.map((c, i) => (usable.has(i) || (isFreeLogicCondition(c) && !linked.has(i)) ? i : -1)).filter((i) => i >= 0).slice(0, count);
    const mine = modeRanges(s);
    const problems = [];
    if (slots.length < count) problems.push({ code: 'NO_FREE_LOGIC_CONDITIONS', needed: count, free: slots.length });
    if (others.length + mine.length > maxRanges) problems.push({ code: 'NO_FREE_MODE_RANGES', needed: mine.length, free: maxRanges - others.length });
    // any other range of these modes could change the profile behind the switch
    others.filter(changesProfile).forEach((r) => problems.push({ code: 'MODE_ALREADY_USED', id: r.id }));
    // another mode on its channel would switch with it. A switch that keeps its channel may share it, as set up before
    others.filter((r) => kept?.channel !== s.channel && !changesProfile(r) && isUsedRange(r) && r.auxChannelIndex === s.channel - SW_LIMITS.RC_CHANNEL_MIN)
        .forEach((r) => problems.push({ code: 'CHANNEL_USED_BY_MODE', id: r.id }));
    if (problems.length) return { conditions: [], ranges, problems };

    return {
        conditions: [...cleared([...usable].filter((i) => !slots.includes(i))), ...conditionsFor(slots, s)],
        ranges: [...others, ...mine],
        problems,
    };
}

// Channels nothing else uses: servo rules, logic conditions, adjustments and RSSI count like mode ranges
function freeChannels({ channelCount, conditions, ranges, current, rules, adjustments, rssi }) {
    const used = new Set([rssi, ...ranges.map((r) => r.auxChannelIndex + SW_LIMITS.RC_CHANNEL_MIN), ...rcChannelsInRules(rules)]);
    conditions.filter((c, i) => c.enabled && !current?.slots.includes(i)).forEach((c) => {
        if (c.operandAType === LC.OPERAND_RC_CHANNEL || c.operation === LC.OP_OVERRIDE_RC_CHANNEL) used.add(c.operandAValue);
        if (c.operandBType === LC.OPERAND_RC_CHANNEL) used.add(c.operandBValue);
    });
    adjustments.filter(isUsedRange)
        .forEach((a) => [a.auxChannelIndex, a.auxSwitchChannelIndex].forEach((i) => used.add(i + SW_LIMITS.RC_CHANNEL_MIN)));
    const last = Math.min(channelCount, SW_LIMITS.RC_CHANNEL_MAX);
    return Array.from({ length: Math.max(0, last - SW_LIMITS.RC_CHANNEL_MIN + 1) }, (_, i) => SW_LIMITS.RC_CHANNEL_MIN + i).filter((c) => !used.has(c));
}

// The highest free channel next to the one of the switch, or null. The helper channel of the
// current switch is kept while it is free.
function helperChannel(channel, state) {
    const free = freeChannels(state).filter((c) => c !== channel);
    return free.includes(state.current?.helper) ? state.current.helper : free.at(-1) ?? null;
}

// part: what the FC does not have as it should, for the message (servoWizardPart_<part>)
const differs = (part) => Object.assign(new Error(`${part} differs`), { part });
const refuse = (problems) => Object.assign(new Error(problems.map((p) => p.code).join(', ')), { problems });

const sameSwitch = (a, b) => (a && b ? ['channel', 'low', 'high'].every((k) => a[k] === b[k]) : !a && !b);

/*
 * What the Mixer tab shows of a VTOL. The servo wizard writes the VTOL preset (js/model.js, field
 * vtol) into both mixer profiles, the hover profile keeps its own platform (js/vtolBuild.js
 * vtolProfiles): the tab shows the airplane in either. In hover, platform and preset are locked:
 * a change would go into the hover profile.
 *   platformType: of the active profile (MSP2_INAV_MIXER), vtolPreset: its preset is a VTOL preset,
 *   mixerProfile: the active one from 0, -1 while unknown, vtolSwitch: readVtolSwitch() or null,
 *   ranges: the mode ranges, for a switch of the user's own on MIXER PROFILE 2,
 *   otherUsed: the other mixer profile has motor rules
 * Returns { platform: the one to show, locked, mode }. mode, for a VTOL: { hover, profile: from 1,
 * channel: of the switch or null, offered: the Modes tab offers the VTOL switch (tabs/vtolSwitch.js
 * isVtolAircraft) }, else null. A VTOL has the preset, the switch or, set up by hand,
 * two profiles in use; a multirotor in the first of two is no sign of one.
 */
function vtolMixerView({ platformType, vtolPreset, mixerProfile, vtolSwitch, ranges = [], otherUsed }) {
    const hover = isHoverPlatform(Number(platformType));
    const locked = !!vtolPreset && hover;
    const own = ranges.find((r) => r.id === BOX.MIXER_PROFILE_2 && isUsedRange(r));
    const channel = vtolSwitch?.channel ?? (own ? own.auxChannelIndex + SW_LIMITS.RC_CHANNEL_MIN : null);
    const vtol = vtolPreset || channel !== null || (otherUsed && !(hover && mixerProfile === 0));
    const offered = !!vtolPreset || !!vtolSwitch || mixerProfile === 1;
    const mode = vtol && mixerProfile >= 0 ? { hover, profile: mixerProfile + 1, channel, offered } : null;
    return { platform: locked ? PLATFORM.AIRPLANE : Number(platformType), locked, mode };
}

// A change the FC refuses because it is armed looks like any other answer
async function selectProfile(index, io) {
    await io.selectProfile(index);
    if ((await io.readProfiles()).mixer !== index) throw differs('profile');
}

// list: [{ index, ... }]
async function writeConditions(list, io) {
    if (!list.length) return;
    await io.writeConditions(list);
    const now = await io.readConditions();
    if (!list.every((c) => sameWithFlags(now[c.index], c))) throw differs('logicConditions');
}

/*
 * Writes all mode ranges with the switch (wanted: { channel, low, high }, a switch as of
 * readVtolSwitch() to write again, or null) and saves.
 * state: { conditions, ranges, current } as read from the FC, kept (planVtolSwitch), others: the ranges
 * of all other modes to save, maxRanges, profile: the active mixer profile from 0, and what helperChannel needs.
 * io: isArmed(), selectProfile(index), readProfiles() -> { mixer } (active one from 0),
 * getSetting(name) -> number or undefined, setSetting(name, value), readConditions(),
 * writeConditions(list), writeRanges(used) -> all slots, rejects if they differ afterwards, save().
 *
 * A new switch first looks at both mixer profiles. Selecting one makes the FC save, so this is
 * done before the switch is written; a switch that only changes keeps its variant and times, and
 * until save() a restart brings back the old one. On any failure the FC gets back what it had.
 * Throws an Error, with problems if the switch is refused.
 */
async function applyVtolSwitch(wanted, state, io) {
    const { conditions, current, others, maxRanges, profile } = state;
    const written = { conditions: new Set(), settings: [], ranges: false, profile: false };
    const setSetting = async (name, value, index = null) => {
        const before = await io.getSetting(name);
        if (before === undefined || before === value) return;
        written.settings.unshift({ name, before, index });
        await io.setSetting(name, value);
    };
    const write = async (plan) => {
        if (plan.problems.length) throw refuse(plan.problems);
        plan.conditions.forEach((c) => written.conditions.add(c.index));
        await writeConditions(plan.conditions, io);
        written.ranges = true;
        await io.writeRanges(plan.ranges);
        await io.save();
    };
    const plan = (s) => planVtolSwitch(s, { conditions, ranges: others, current, maxRanges, rules: state.rules, kept: state.kept });

    try {
        if (sameSwitch(wanted, current)) {
            // a switch of the user's own for the profile modes besides this one: never both
            const problems = current ? others.filter(changesProfile).map((r) => ({ code: 'MODE_ALREADY_USED', id: r.id })) : [];
            await write({ conditions: [], ranges: [...others, ...(current ? modeRanges(current) : [])], problems });
            return;
        }
        if (await io.isArmed()) throw refuse([{ code: 'ARMED' }]);
        if (!wanted) {
            if (current.controller) await setSetting('vtol_autotransition_always', 0);
            await write(plan(null));
            return;
        }
        if (await io.getSetting('mode_range_logic_operator')) throw refuse([{ code: 'MODES_AND' }]);
        const helper = helperChannel(wanted.channel, { ...state, ranges: others });
        if (helper === null) throw refuse([{ code: 'NO_FREE_CHANNEL' }]);
        const { problems } = plan({ ...wanted, helper, controller: true }); // what no variant can do
        if (problems.length) throw refuse(problems);
        let variant = current && { controller: current.controller, toFixedWing: current.toFixedWing, toHover: current.toHover };
        if (!variant) {
            // with a range for it the radio would switch back the profile that is being read
            if (state.ranges.some((r) => r.id === BOX.MIXER_PROFILE_2 && isUsedRange(r))) {
                written.ranges = true;
                await io.writeRanges(others);
            }
            written.profile = true;
            variant = await prepareProfiles(profile, io, setSetting);
            // the times of a timed switch that is written again (js/vtolWrite.js writeFinalVtol)
            if (wanted.controller === false) Object.assign(variant, { toFixedWing: wanted.toFixedWing, toHover: wanted.toHover });
        }
        await setSetting('vtol_autotransition_always', variant.controller ? 1 : 0);
        await write(plan({ ...wanted, ...variant, helper }));
    } catch (e) {
        try {
            await restore(written, state, io);
        } catch {
            e.restoreFailed = true;
        }
        throw e;
    }
}

async function restore(written, { conditions, ranges, others, profile }, io) {
    if (written.ranges && written.profile) await io.writeRanges(others); // no range for the profiles, as above
    for (const { name, before, index } of written.settings) {
        if (index !== null) await selectProfile(index, io);
        await io.setSetting(name, before);
    }
    if (written.profile) await selectProfile(profile, io);
    await writeConditions([...written.conditions].map((index) => ({ ...conditions[index], index })), io);
    if (written.ranges) await io.writeRanges(ranges);
    if (written.ranges || written.settings.length) await io.save();
}

// The board has the transition controller of the firmware (USE_AUTO_TRANSITION, more than 512 KB flash)
const hasAutotransition = async (io) => await io.getSetting('vtol_autotransition_always') !== undefined;

// Checks both mixer profiles and sets what the transition needs in them. Returns the variant.
async function prepareProfiles(profile, io, setSetting) {
    const profiles = [];
    for (const index of [0, 1]) {
        await selectProfile(index, io);
        profiles[index] = {
            platform: await io.getSetting('platform_type'),
            tailsitter: await io.getSetting('tailsitter_orientation_offset'),
            timer: await io.getSetting('mixer_switch_trans_timer'),
            // both undefined on a board without them
            ramp: await io.getSetting('mixer_vtol_transition_dynamic_mixer') && await io.getSetting('mixer_vtol_transition_scale_ramp_time_ms'),
        };
    }
    if (profiles[0].platform !== PLATFORM.AIRPLANE || !isHoverPlatform(profiles[1].platform)) throw refuse([{ code: 'PROFILES' }]);
    const autotransition = await hasAutotransition(io);
    const controller = autotransition && !profiles[1].tailsitter;
    for (const index of [0, 1]) {
        await selectProfile(index, io);
        if (controller && !profiles[index].timer) await setSetting('mixer_switch_trans_timer', transitionTimer(index, profiles[index].ramp), index);
        // would start the controller from MIXER TRANSITION
        if (!controller) await setSetting('mixer_vtol_manualswitch_autotransition_controller', 0, index);
    }
    await selectProfile(profile, io);
    // Timed: the timer of the profile the transition starts in, as with the controller. Not to hover on
    // a board with the controller: that timer may be left from a tilt rotor, and counts up to the change
    // of the profile, toHover from it on; the firmware does not use it for a tail sitter either
    // (docs/VTOL.md, manual tailsitter auto-transition).
    const toHover = autotransition ? 0 : profiles[0].timer * 100;
    return { controller, toFixedWing: profiles[1].timer * 100 || DEFAULTS.toFixedWing, toHover: toHover || DEFAULTS.toHover };
}

export { BOX as VTOL_BOX, DEFAULTS as VTOL_SWITCH_DEFAULTS, transitionTimer, shortestTimer, RAMP_PER_TIMER, hasAutotransition, modeRanges as vtolModeRanges, isHoverPlatform, isUsedRange, changesProfile, sameRange,
    readVtolSwitch, planVtolSwitch, freeChannels, helperChannel, sameSwitch, vtolMixerView, applyVtolSwitch, selectProfile, writeConditions, differs, refuse };

'use strict';

/*
 * The VTOL switch in the Modes tab (logic: js/vtolSwitch.js): its three positions as mode boxes on
 * one channel with shared limits, cloned from the tab's templates. The mode ranges it consists of
 * are not shown with their modes and go back to the FC with the tab's Save.
 */

import wNumb from 'wnumb/wNumb';
import noUiSlider from 'nouislider';

import mspHelper from './../js/msp/MSPHelper';
import MSPCodes from './../js/msp/MSPCodes';
import FC from './../js/fc';
import GUI from './../js/gui';
import i18n from './../js/localization';
import { mustWaitForSaves } from './../js/heldSaves';
import { mixer } from './../js/model';
import { SW_LIMITS } from './../js/servoWizardGenerator.js';
import { VTOL_BOX, VTOL_SWITCH_DEFAULTS, vtolModeRanges, isUsedRange, changesProfile, sameRange, sameSwitch, readVtolSwitch, applyVtolSwitch, differs } from './../js/vtolSwitch.js';
import { LC_COUNT } from './../js/servoWizardLcOwners.js';
import servoWizard, { mspCall, loadLogicConditions, readLogicConditionsPlain, writeLogicConditionSlots, withPollPaused, withTimeout, MSP_TIMEOUT_MS } from './servoWizard.js';

const RANGE = { min: 900, max: 2100 };
const STEP = 25;
const MIN_WIDTH = 50;
// Limits each box shows; null: end of the range
const BOXES = [
    { key: 'fixedWing', from: null, to: 'low' },
    { key: 'multirotor', from: 'low', to: 'high' },
    { key: 'hold', from: 'high', to: null },
];

let conditions = [];
let current = null;  // the switch on the FC
let limits = null;   // { low, high } in the boxes, null without a switch
let saving = false;

// The firmware has this mode only with a second mixer profile (fc_msp_box.c)
const hasHoverProfile = () => FC.AUX_CONFIG_IDS.includes(VTOL_BOX.MIXER_PROFILE_2);

// A VTOL: its switch on the FC, the hover profile active, or a VTOL preset in the active profile.
// The preset belongs to the mixer profile: a VTOL hovering at connect reports its multirotor preset.
// Valid after load().
const isVtolAircraft = () => hasHoverProfile()
    && (!!current || FC.CONFIG.mixer_profile === 1 || !!mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset)?.vtol);

const owns = (range) => !!current && vtolModeRanges(current).some((own) => sameRange(own, range));

const shows = () => conditions.length > 0 && isVtolAircraft();

// The plain profile modes have no row where the switch replaces them. A mode the FC uses keeps its row.
const hidesMode = (id) => shows() && changesProfile({ id }) && !FC.MODE_RANGES.some((r) => r.id === id && isUsedRange(r) && !owns(r));

const $boxes = () => $('.tab-auxiliary .vtol-switch');
const modeOn = (name) => FC.AUX_CONFIG.includes(name) && FC.isModeEnabled(name);

async function readConditions() {
    await loadLogicConditions();
    const list = readLogicConditionsPlain();
    if (list.length !== LC_COUNT) throw differs('logicConditions');
    return list;
}

async function readRanges() {
    await mspCall(MSPCodes.MSP_MODE_RANGES);
    return FC.MODE_RANGES.map(({ id, auxChannelIndex, range }) => ({ id, auxChannelIndex, range: { ...range } }));
}

// Status without the reload of the tab a changed profile causes (MSPHelper, GUI.updateProfileChange)
function quietStatus() {
    Object.assign(FC.CONFIG, { profile: -1, mixer_profile: -1 });
    return servoWizard.fc.isArmed();
}

// A range as the FC stores it. A slider gives 1975.0000000000002, a range still on AUTO has channel -1
const rangeBytes = ({ id, auxChannelIndex, range }) =>
    [id, auxChannelIndex & 0xff, ...[range.start, range.end].map((us) => Math.round((us - RANGE.min) / STEP))];

const vtolSwitchIo = {
    isArmed: quietStatus,
    selectProfile: (index) => mspCall(MSPCodes.MSP2_INAV_SELECT_MIXER_PROFILE, [index]),
    readProfiles: async () => {
        await quietStatus();
        return { mixer: FC.CONFIG.mixer_profile, control: FC.CONFIG.profile };
    },
    getSetting: (name) => servoWizard.fc.getSetting(name),
    setSetting: async (name, value) => mspCall(MSPCodes.MSPV2_SET_SETTING, await withTimeout(mspHelper.encodeSetting(name, value), MSP_TIMEOUT_MS, name)),
    readConditions,
    writeConditions: (list) => writeLogicConditionSlots(list),
    readRanges,
    writeRanges: async (ranges) => {
        if (!FC.MODE_RANGES.length) await readRanges(); // right after connecting (vtolReorderRecovery) no tab has read them
        if (ranges.length > FC.MODE_RANGES.length) throw new Error(i18n.getMessage('auxiliaryVtolTooManyRanges', [FC.MODE_RANGES.length]));
        const all = padded(ranges, FC.MODE_RANGES.length);
        FC.MODE_RANGES = all;
        const sent = all.map(rangeBytes);
        for (const [index, bytes] of sent.entries()) await mspCall(MSPCodes.MSP_SET_MODE_RANGE, [index, ...bytes]);
        if (String((await readRanges()).map(rangeBytes)) !== String(sent)) throw differs('modes');
    },
    save: () => mspCall(MSPCodes.MSP_EEPROM_WRITE),
};

// The FC keeps every range that is not overwritten
function padded(ranges, count) {
    const empty = { id: 0, auxChannelIndex: 0, range: { start: RANGE.min, end: RANGE.min } };
    return [...ranges, ...Array.from({ length: count - ranges.length }, () => empty)];
}

function showLimits() {
    BOXES.forEach(({ from, to }, i) => {
        const $range = $boxes().eq(i).find('.range');
        $range.find('.lowerLimitValue').text(limits[from] ?? RANGE.min);
        $range.find('.upperLimitValue').text(limits[to] ?? RANGE.max);
    });
}

function addRange($box, { from, to }, channel) {
    const $range = $('#tab-auxiliary-templates .range').clone();
    $box.find('.ranges').append($range);
    const handles = [from, to].filter(Boolean);
    const slider = $range.find('.channel-slider')[0];
    noUiSlider.create(slider, {
        start: handles.map((h) => limits[h]),
        behaviour: 'snap',
        step: STEP,
        connect: handles.length === 2 ? true : [!from, !to],
        ...(handles.length === 2 ? { margin: MIN_WIDTH } : {}),
        range: RANGE,
        format: wNumb({ decimals: 0 }),
        pips: { mode: 'values', values: [900, 1000, 1200, 1400, 1500, 1600, 1800, 2000, 2100], density: 4, stepped: true },
    });
    // the boxes share their limits: the others follow, the one that is moved stops at its neighbour
    const move = (released) => (values, handle) => {
        const us = Number(values[handle]);
        limits = handles[handle] === 'low'
            ? { ...limits, low: Math.max(RANGE.min + MIN_WIDTH, Math.min(us, limits.high - MIN_WIDTH)) }
            : { ...limits, high: Math.min(RANGE.max - MIN_WIDTH, Math.max(us, limits.low + MIN_WIDTH)) };
        $boxes().find('.channel-slider').each((i, s) => {
            if (s !== slider || released) s.noUiSlider.set([BOXES[i].from, BOXES[i].to].filter(Boolean).map((h) => limits[h]));
        });
        showLimits();
    };
    slider.noUiSlider.on('slide', move(false));
    slider.noUiSlider.on('change', move(true));
    const $channel = $range.find('.channel');
    // the receiver may have fewer channels than when the switch was saved
    if (!$channel.find(`option[value="${channel}"]`).length) $channel.append($('<option>').val(channel).text(`CH ${channel + SW_LIMITS.RC_CHANNEL_MIN}`));
    $channel.val(channel).on('change', function () {
        $boxes().find('.channel').val($(this).val());
    });
    $range.find('a.deleteRange').on('click', () => {
        limits = null;
        $boxes().removeClass('on inRange off').find('.range').remove();
    });
}

function addSwitch(values, channel) {
    if (limits) return;
    limits = { low: values.low, high: values.high };
    BOXES.forEach((box, i) => addRange($boxes().eq(i), box, channel));
    showLimits();
}

// What the boxes say, null without a switch
function wantedSwitch() {
    return limits && { ...limits, channel: Number.parseInt($boxes().find('.channel').val(), 10) + SW_LIMITS.RC_CHANNEL_MIN };
}

async function write(wanted, others) {
    let changed = false;
    try {
        // A switch to plan goes against what the FC holds now, not the conditions the tab read when it opened
        if (!sameSwitch(wanted, current)) {
            conditions = await readConditions();
            current = readVtolSwitch(conditions, await readRanges());
        }
        changed = !sameSwitch(wanted, current);
        if (changed && wanted) {
            await mspCall(MSPCodes.MSP2_INAV_SERVO_MIXER);
            await mspCall(MSPCodes.MSP_ADJUSTMENT_RANGES);
        }
        await applyVtolSwitch(wanted, {
            conditions, current, others, ranges: FC.MODE_RANGES, maxRanges: FC.MODE_RANGES.length, profile: FC.CONFIG.mixer_profile,
            channelCount: FC.RC.active_channels, adjustments: FC.ADJUSTMENT_RANGES, rssi: FC.MISC.rssi_channel,
            rules: [...FC.SERVO_RULES.get(), ...FC.SERVO_RULES.getInactive()]
                .map((r) => ({ input: r.getInput(), rate: r.getRate(), condition: r.getConditionId() })),
        }, vtolSwitchIo);
    } finally {
        if (changed) conditions = await readConditions().catch(() => conditions);
        current = readVtolSwitch(conditions, FC.MODE_RANGES);
    }
}

// Saves others (the ranges of all other modes, without those of owns()) with the switch: the one
// in the boxes, or wanted ({ channel from 1, low, high } or null) from a wizard, against what the
// FC holds now. Resolves to null when saved, else to the text of the problem.
async function save(others, ...given) {
    const wanted = given.length ? given[0] : wantedSwitch();
    if (wanted && !(wanted.channel >= SW_LIMITS.RC_CHANNEL_MIN)) return i18n.getMessage('auxiliaryVtolProblem_NO_CHANNEL');
    if (mustWaitForSaves()) return i18n.getMessage('auxiliaryVtolNotSaved');
    saving = true;
    GUI.connect_lock = true; // no tab change, no disconnect
    try {
        await withPollPaused(() => write(wanted, others)); // the poll would reload the tab while the profiles are read
        return null;
    } catch (e) {
        console.error(e);
        return [i18n.getMessage(e.restoreFailed ? 'auxiliaryVtolRestoreFailed' : 'auxiliaryVtolNotSaved'), reasonText(e)].join('\n\n');
    } finally {
        GUI.connect_lock = false;
        saving = false;
    }
}

// Texts of the problems applyVtolSwitch() refuses with
function problemTexts(problems) {
    // a mode this configurator does not know by its id
    const mode = (id) => (id === undefined ? '' : FC.AUX_CONFIG[FC.AUX_CONFIG_IDS.indexOf(id)] ?? `#${id}`);
    const params = ({ needed, free, id }) => [needed ?? mode(id), free ?? ''];
    return [...new Set(problems.map((p) => i18n.getMessage(`auxiliaryVtolProblem_${p.code}`, params(p))))];
}

// Why reading or writing the switch failed
function reasonText(e) {
    if (e.problems) return problemTexts(e.problems).join(' ');
    return e.part ? i18n.getMessage('servoWizardVtolDiffers', [i18n.getMessage(`servoWizardPart_${e.part}`)]) : e.message;
}

const vtolSwitch = {
    // Reads the switch; FC.MODE_RANGES and the box ids are loaded. Never fails: without an answer
    // the tab shows the plain ranges.
    async load() {
        limits = null;
        current = null;
        conditions = [];
        if (!hasHoverProfile()) return;
        try {
            await mspCall(MSPCodes.MSP2_INAV_MIXER); // the preset of the active profile, not the one another tab read
            conditions = await readConditions();
            current = readVtolSwitch(conditions, FC.MODE_RANGES);
        } catch (e) {
            console.error(e);
        }
    },

    shows,

    // The boxes, at the end of $body
    render($body) {
        BOXES.forEach(({ key }) => {
            const $box = $('#tab-auxiliary-templates .mode').clone().addClass('vtol-switch').appendTo($body);
            $box.find('.name').text(i18n.getMessage(`auxiliaryVtol_${key}`));
            $box.find('.info').attr('title', i18n.getMessage(`auxiliaryVtolHelp_${key}`));
            $box.find('a.addRange').on('click', () => addSwitch(VTOL_SWITCH_DEFAULTS, -1));
        });
        if (current) addSwitch(current, current.channel - SW_LIMITS.RC_CHANNEL_MIN);
    },

    owns,
    hidesMode,

    // on: what the aircraft does, inRange: what the switch asks for. Returns whether there is a switch.
    update() {
        const wanted = wantedSwitch();
        if (!wanted) return false;
        const us = wanted.channel >= SW_LIMITS.RC_CHANNEL_MIN ? FC.RC.channels[wanted.channel - 1] : NaN;
        const asked = [us < wanted.low, us >= wanted.low && us < wanted.high, us >= wanted.high];
        const hover = modeOn('MIXER PROFILE 2');
        const hold = hover && (modeOn('NAV POSHOLD') || modeOn('NAV ALTHOLD'));
        const active = current ? [!hover, hover && !hold, hold] : [];
        BOXES.forEach((_, i) => $boxes().eq(i).toggleClass('on', !!active[i])
            .toggleClass('inRange', !active[i] && asked[i]).toggleClass('off', !active[i] && !asked[i]));
        return true;
    },

    save,

    isSaving: () => saving,
};

export { hasHoverProfile, vtolSwitchIo, problemTexts, reasonText };
export default vtolSwitch;

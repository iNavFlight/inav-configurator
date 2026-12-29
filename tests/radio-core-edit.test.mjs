/**
 * The core of the Modes & Radio Wizard is only filled in, never locked, the channel of a switch is the
 * pilot's to choose in a Custom model, "Reverse Switch Direction", and the wizard on a multirotor. Expected values by hand
 * from js/radioSetup/profiles.js (Horus: SF Down ARM, SA ANGLE / ACRO / MANUAL, SD Down RTH; GX12: SA + SG pressed ARM),
 * js/radioSetup/edgetxBasics.js (arm lock: L1 throttle down, L4 primed, L3 "!<ARM position>,L4") and inav fc_msp_box.c.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    TEMPLATES, PROFILES, BOX, ACRO, generatePresetModel, platformProfile, wizardPlatform, sanitizeKnobs, channelMap,
} from '../js/radioSetup/index.js';
import {
    setCellOverride, normalizeWizardSetup, channelChoices, presetsOffered, sanitizeChannelPins, setChannelPin,
} from '../js/radioWizardPanel.js';
import { assignmentModel, presetModel } from '../js/radioWizardKnobs.js';
import { evaluate, tabSource } from './helpers/tabSource.mjs';
import { loadRealMspStack } from './helpers/realMspStack.mjs';
import { openControl, applyControl, reverseValues, presetEditVerdict, modeGroups, hasVtolMode, vtolOffered, vtolValues } from '../js/radioWizardEdit.js';

const COMMON = { servoChannels: [], conditionChannels: [], triggerChannels: [], linkChannels: 12 };
const custom = (overrides, more = {}) => assignmentModel({ ...COMMON, transmitter: 'horus', overrides, ...more });
const errors = (findings) => findings.filter((f) => f.level === 'error').map((f) => f.code);
const codes = (findings) => findings.map((f) => f.code);
const range = (view, id) => view.fcRanges.filter((r) => r.id === id).map((r) => [r.auxChannelIndex + 5, r.range.start, r.range.end]);
// ARM from SF Down to SB Down: SF free
const ARM_ON_SB = { SF: { 1: null }, SB: { 2: BOX.ARM } };

describe('core cells editable', () => {
    test('Custom: ARM moved from SF Down to SB Down, the stabilisation to HORIZON; SB takes CH5, no error', () => {
        const overrides = setCellOverride(TEMPLATES.horus, PROFILES.horus, setCellOverride(TEMPLATES.horus, PROFILES.horus, ARM_ON_SB, 'SA', 1, String(BOX.HORIZON)), 'SA', 1, String(BOX.HORIZON));
        const { view, edgetx } = custom(overrides);
        assert.deepEqual(errors(view.findings), []);
        assert.equal(edgetx.ok, true);
        // SB 3-pos Down = 1750..2100 on CH5; SA CH6 Mid HORIZON 1250..1750; SD CH7 Down RTH
        assert.deepEqual(range(view, BOX.ARM), [[5, 1750, 2100]]);
        assert.deepEqual(range(view, BOX.HORIZON), [[6, 1250, 1750]]);
        assert.deepEqual(range(view, BOX.NAV_RTH), [[7, 1750, 2100]]);
        assert.equal(view.rows.find((r) => r.sw === 'SF').channel, null);
    });

    test('Preset: ARM moved to SB (Maiden & Tuning does not use SB): CH5 is SB now, the arm lock on SB2', () => {
        const r = generatePresetModel({ template: TEMPLATES.horus, preset: 'maidenTuning', changes: ARM_ON_SB });
        assert.deepEqual(errors(r.findings), []);
        assert.deepEqual([r.channels[0].channel, r.channels[0].source], [5, 'SB']);
        assert.match(r.yaml, /def: "!SB2,L\d+"/);
        assert.doesNotMatch(r.yaml, /SF[0-2]/);
        // the same change on Flight & Navigation, where SB carries CRUISE / WP: ARM_CHANNEL, the way to Custom
        const nav = generatePresetModel({ template: TEMPLATES.horus, preset: 'flightNav', changes: ARM_ON_SB });
        assert.deepEqual(nav.findings.filter((f) => f.level === 'error').map((f) => [f.code, f.reason]), [['PRESET_EDIT', 'ARM_CHANNEL']]);
    });

    test('Preset: RTH moved from SD Down to SD Up: the SD Up line is the top line, no error', () => {
        const r = generatePresetModel({ template: TEMPLATES.horus, preset: 'maidenTuning', changes: { SD: { 0: BOX.NAV_RTH, 2: null } } });
        assert.deepEqual(errors(r.findings), []);
        const mode = r.channels.find((c) => c.role === 'MODE');
        const last = mode.lines[mode.lines.length - 1];
        assert.deepEqual([last.when, mode.levels[last.level].modes.slice().sort((a, b) => a - b)], [['SD0'], [BOX.ANGLE, BOX.NAV_RTH]]);
        // RTH gone from the preset: the way to Custom (NO_RTH), where no RTH is a warning
        const none = generatePresetModel({ template: TEMPLATES.horus, preset: 'maidenTuning', changes: { SD: { 2: null } } });
        assert.deepEqual(none.findings.filter((f) => f.level === 'error').map((f) => [f.code, f.reason]), [['PRESET_EDIT', 'NO_RTH']]);
    });
});

describe('every safety rule is an error, not a lock', () => {
    const check = (overrides) => custom(overrides).view.findings;
    test('no ARM, ARM twice, ARM on a single push button, a mode next to the ARM pair', () => {
        assert.ok(errors(check({ SF: { 1: null } })).includes('ARM_COUNT'));
        assert.ok(errors(check({ SB: { 2: BOX.ARM } })).includes('ARM_COUNT'));
        assert.ok(errors(check({ SF: { 1: null }, SH: { 1: BOX.ARM } })).includes('ARM_NOT_LATCHING'));
        // a 6-position switch holds its position: no error; next to another mode in that position: as on a switch
        assert.deepEqual(errors(check({ SF: { 1: null }, '6POS': { 0: BOX.ARM } })), []);
        assert.ok(errors(check({ SF: { 1: null }, '6POS': { 0: [BOX.ARM, BOX.BEEPER] } })).includes('OVERLAP_ARM'));
        assert.ok(errors(check({ SF: { 1: [BOX.ARM, BOX.BEEPER] } })).includes('OVERLAP_ARM'));
        const gx12 = assignmentModel({ ...COMMON, transmitter: 'gx12', overrides: { SG: { 0: BOX.BEEPER } } }).view.findings;
        assert.ok(errors(gx12).includes('ARM_PAIR'));
    });

    test('no RTH: a warning, Apply stays possible; RTH on a push button: the warning of before', () => {
        const findings = check({ SD: { 2: null } });
        assert.deepEqual([errors(findings), codes(findings).includes('NO_RTH')], [[], true]);
        assert.equal(findings.find((f) => f.code === 'NO_RTH').level, 'warn');
        assert.equal(check({ SD: { 2: null }, SH: { 1: BOX.NAV_RTH } }).find((f) => f.code === 'NEEDS_LATCHING').level, 'warn');
    });

    test('RTH and MANUAL never on a knob or slider: the knob store drops them, ARM stays', () => {
        assert.deepEqual(sanitizeKnobs(TEMPLATES.horus, { S1: { steps: [BOX.ARM, BOX.NAV_RTH, BOX.MANUAL] } }), { S1: { steps: [BOX.ARM, null, null] } });
    });

    test('a preset with ARM on a single push button is refused (CORE_ARM)', () => {
        const before = presetModel({ ...COMMON, transmitter: 'horus', preset: 'maidenTuning' }).edgetx.findings;
        const after = presetModel({ ...COMMON, transmitter: 'horus', preset: 'maidenTuning', changes: { SF: { 1: null }, SH: { 1: BOX.ARM } } }).edgetx.findings;
        assert.equal(presetEditVerdict(before, after).kind, 'refused');
        assert.ok(errors(after).includes('CORE_ARM'));
        // a second ARM on SB next to SF: on the way from one to the other, kept with the error (nothing can be written)
        const twice = presetModel({ ...COMMON, transmitter: 'horus', preset: 'maidenTuning', changes: { SB: { 2: BOX.ARM } } }).edgetx.findings;
        assert.deepEqual([presetEditVerdict(before, twice).kind, errors(twice)], ['ok', ['ARM_COUNT']]);
    });
});

describe('the arm lock follows ARM', () => {
    test('Custom: ARM on SB Down, the lock reads SB2 and leaves SF alone', () => {
        const { edgetx } = custom(ARM_ON_SB);
        assert.match(edgetx.yaml, /def: "!SB2,L4"/);
        assert.doesNotMatch(edgetx.yaml, /"!?SF[0-2]/);
    });

    test('GX12 Custom: the pair moved from SA + SG to SD + SH: the lock on both, CH5 theirs', () => {
        const overrides = { SA: { 1: null }, SG: { 1: null }, SD: { 1: BOX.ARM }, SH: { 1: BOX.ARM } };
        const { view, edgetx } = assignmentModel({ ...COMMON, transmitter: 'gx12', overrides });
        assert.deepEqual(errors(view.findings), []);
        assert.deepEqual(['SD', 'SH', 'SA'].map((sw) => view.rows.find((r) => r.sw === sw).channel), [5, 5, null]);
        assert.match(edgetx.yaml, /def: "SD2,SH2"/);
        assert.doesNotMatch(edgetx.yaml, /"SA2,SG2"/);
    });
});

describe('multirotor', () => {
    test('platform from FC.MIXER_CONFIG.platformType; presets only for a fixed wing or an unknown platform', () => {
        assert.deepEqual([0, 1, 3, 4, 5, undefined].map(wizardPlatform), ['multirotor', 'airplane', 'multirotor', 'other', 'other', null]);
        assert.deepEqual(['multirotor', 'other', 'airplane', null].map(presetsOffered), [false, false, true, true]);
    });

    test('MR proposal: ANGLE / HORIZON / ACRO on the stabilisation switch, never MANUAL; only boxes the FC offers', () => {
        const all = [BOX.ARM, BOX.ANGLE, BOX.HORIZON, BOX.NAV_RTH];
        const mr = platformProfile(PROFILES.horus, 'multirotor', all);
        assert.deepEqual(mr.core.STAB.modes, [BOX.ANGLE, BOX.HORIZON, ACRO]);
        assert.deepEqual(mr.core.RTH, PROFILES.horus.core.RTH);
        // no accelerometer, no GPS (fc_msp_box.c:205-209, 245-248): no ANGLE / HORIZON, no RTH
        const bare = platformProfile(PROFILES.horus, 'multirotor', [BOX.ARM]);
        assert.deepEqual([bare.core.STAB.modes, bare.core.RTH], [[null, null, ACRO], null]);
        const { view } = custom({}, { profile: bare });
        assert.deepEqual(view.rows.find((r) => r.sw === 'SA').cells.map((c) => c.value), ['', '', ACRO]);
        assert.deepEqual([view.fcRanges.some((r) => r.id === BOX.NAV_RTH || r.id === BOX.MANUAL), errors(view.findings)], [false, []]);
        assert.ok(codes(view.findings).includes('NO_RTH'));
        // rover / boat: the fixed-wing modes the FC offers (MANUAL, no ANGLE)
        assert.deepEqual(platformProfile(PROFILES.horus, 'other', [BOX.ARM, BOX.MANUAL]).core.STAB.modes, [null, ACRO, BOX.MANUAL]);
    });

    test('fixed wing unchanged: the profile itself, the same view', () => {
        assert.equal(platformProfile(PROFILES.horus, 'airplane', [BOX.ARM]), PROFILES.horus);
        assert.equal(platformProfile(PROFILES.horus, null, null), PROFILES.horus);
        assert.deepEqual(custom({}, { profile: platformProfile(PROFILES.horus, 'airplane', []) }).view, custom({}).view);
    });
});

describe('the pilot\'s own channel of a switch', () => {
    test('SD pinned to CH9: the others fill CH5.. around it without a gap', () => {
        const { view } = custom({ SB: { 0: BOX.BEEPER } }, { pins: { SD: 9 } });
        assert.deepEqual(['SF', 'SA', 'SD', 'SB'].map((sw) => view.rows.find((r) => r.sw === sw).channel), [5, 6, 9, 7]);
        assert.deepEqual([errors(view.findings), range(view, BOX.NAV_RTH)], [[], [[9, 1750, 2100]]]);
        // a pin onto CH6: SA moves on to CH7, SB to CH8
        assert.deepEqual(channelMap(TEMPLATES.horus, PROFILES.horus, { SB: { 0: BOX.BEEPER } }, { stage: 'none', avoid: [], pins: { SD: 6 } }),
            { SF: 5, SA: 7, SD: 6, SB: 8 });
    });

    test('conflicts: a servo channel (CHANNEL_RESERVED), the channel of another pinned switch (CHANNEL_TAKEN)', () => {
        assert.ok(errors(custom({}, { servoChannels: [9], pins: { SD: 9 } }).view.findings).includes('CHANNEL_RESERVED'));
        assert.ok(errors(custom({}, { pins: { SD: 6, SA: 6 } }).view.findings).includes('CHANNEL_TAKEN'));
        // the dropdown: servo channels and those pinned elsewhere shown but marked; CH5 .. last channel of the link
        const choices = channelChoices({ sw: 'SD', pins: { SA: 8, SD: 9 }, avoid: [10], lastChannel: 12 });
        assert.deepEqual(choices.map((c) => [c.value, c.reason]), [['', null], ['5', null], ['6', null], ['7', null], ['8', 'pinned'], ['9', null],
            ['10', 'servo'], ['11', null], ['12', null]]);
    });

    test('stored with the setup and read back; garbage dropped; set and cleared in the dialog', () => {
        const stored = JSON.parse(JSON.stringify(normalizeWizardSetup({ channels: { horus: { SD: 9, SA: 99, S1: 8, XX: 7 } } })));
        assert.deepEqual(normalizeWizardSetup(stored).channels.horus, { SD: 9 });
        assert.deepEqual(sanitizeChannelPins(TEMPLATES.horus, { SD: '9' }), {});
        assert.deepEqual(setChannelPin(TEMPLATES.horus, { SD: 9 }, 'SD', ''), {});
        const state = { transmitter: 'horus', model: 'assignment', setup: normalizeWizardSetup({}), knobs: {}, customs: {} };
        const dialog = openControl(state, custom({}).view, 'SD');
        assert.deepEqual([dialog.channel, dialog.pin], [7, null]);
        const next = applyControl(state, dialog, {}, '9');
        assert.deepEqual([next.status, next.state.setup.channels.horus], ['changed', { SD: 9 }]);
        assert.equal(applyControl(next.state, openControl(next.state, custom({}, { pins: { SD: 9 } }).view, 'SD'), {}, '9').status, 'unchanged');
    });

    test('a switch without a mode: no channel by itself, its own one is sent and switches nothing on the FC', () => {
        const before = custom({}).view;
        assert.equal(before.rows.find((r) => r.sw === 'SB').channel, null);
        const { view, edgetx } = custom({}, { pins: { SB: 8 } });
        assert.equal(view.rows.find((r) => r.sw === 'SB').channel, 8);
        assert.deepEqual([errors(view.findings), edgetx.ok, view.fcRanges], [[], true, before.fcRanges]);
        assert.match(edgetx.yaml, / -\r\n {3}destCh: 7\r\n {3}srcRaw: "SB"\r\n {3}weight: 100\r\n/);
        assert.equal((edgetx.yaml.match(/"SB/g) || []).length - (custom({}).edgetx.yaml.match(/"SB/g) || []).length, 2, 'mix line and channel name only');
        // the automatic channels go around it, also those of the core
        const { view: moved } = custom({ SC: { 0: BOX.BEEPER } }, { pins: { SB: 6 } });
        assert.deepEqual(['SF', 'SA', 'SD', 'SB', 'SC'].map((sw) => moved.rows.find((r) => r.sw === sw).channel), [5, 7, 8, 6, 9]);
        assert.deepEqual(errors(moved.findings), []);
    });

    test('a switch without a mode gets past no rule of the channels', () => {
        const found = (pins, more = {}) => custom({}, { pins, ...more });
        // CH5: ARM moves on and both warnings of any other switch there come
        const first = found({ SB: 5 });
        assert.deepEqual([range(first.view, BOX.ARM)[0][0], codes(first.view.findings).includes('ARM_NOT_FIRST_AUX'), codes(first.view.findings).includes('CH5_ONE_BIT')], [6, true, true]);
        // for a servo rule or a logic condition is what such a channel is there for; without a mode is said
        ['servoChannels', 'conditionChannels'].forEach((by) => {
            const { view, edgetx } = found({ SB: 9 }, { [by]: [9] });
            assert.deepEqual([errors(view.findings), codes(view.findings).includes('CHANNEL_WITHOUT_MODE'), edgetx.ok], [[], true, true], by);
        });
        assert.equal(codes(found({ SD: 9 }).view.findings).includes('CHANNEL_WITHOUT_MODE'), false);
        // above the channels of the link
        const beyond = found({ SB: 14 });
        assert.deepEqual([errors(beyond.view.findings), beyond.edgetx.ok], [['LINK_CHANNELS'], false]);
        // a mode on a servo channel or one a logic condition reads, a channel shared with another switch: errors, nothing is written
        [[{ SD: 9 }, { servoChannels: [9] }, 'CHANNEL_RESERVED'], [{ SD: 9 }, { conditionChannels: [9] }, 'CHANNEL_RESERVED'], [{ SB: 8, SC: 8 }, {}, 'CHANNEL_TAKEN'],
            [{ SB: 6, SA: 6 }, {}, 'CHANNEL_TAKEN']].forEach(([pins, more, code]) => {
            const { view, edgetx } = found(pins, more);
            assert.deepEqual([errors(view.findings).includes(code), edgetx.ok], [true, false], JSON.stringify(pins));
        });
        // a stepped knob takes the next free channel after it
        const knob = custom({}, { pins: { SB: 8 }, knobs: { S1: { steps: [BOX.BEEPER, null] } } });
        assert.equal(knob.view.knobs.find((k) => k.sw === 'S1').channel, 9);
    });

    test('the dialog offers the channel of a switch without a mode; a preset keeps its shared channels', () => {
        const state = { transmitter: 'horus', model: 'assignment', setup: normalizeWizardSetup({}), knobs: {}, customs: {} };
        const dialog = openControl(state, custom({}).view, 'SB');
        assert.deepEqual([dialog.channel, dialog.pin, dialog.idle], [null, null, true]);
        assert.equal(openControl(state, custom({}).view, 'SD').idle, false);
        const next = applyControl(state, dialog, {}, '8');
        assert.deepEqual([next.status, next.state.setup.channels.horus, next.state.setup.overrides.horus], ['changed', { SB: 8 }, {}]);
        const again = openControl(next.state, custom({}, { pins: { SB: 8 } }).view, 'SB');
        assert.deepEqual([again.channel, again.pin, again.idle], [8, 8, true]);
        assert.deepEqual(applyControl(next.state, again, {}, '').state.setup.channels.horus, {});
        const preset = { ...state, model: 'flightNav' };
        const view = presetModel({ ...COMMON, transmitter: 'horus', preset: 'flightNav' }).view;
        assert.equal(applyControl(preset, openControl(preset, view, 'SG'), {}, '8').status, 'unchanged');
    });

    test('ARM pinned to CH8: its range and the arm lock\'s line on CH8, a warning that ARM is not on CH5', () => {
        const { view, edgetx } = custom({}, { pins: { SF: 8 } });
        assert.deepEqual(range(view, BOX.ARM), [[8, 1500, 2100]]);
        assert.deepEqual([errors(view.findings), codes(view.findings).includes('ARM_NOT_FIRST_AUX')], [[], true]);
        // SA (3-pos, ANGLE / ACRO / MANUAL) takes CH5, which ExpressLRS sends as one bit: a warning
        assert.deepEqual([view.rows.find((r) => r.sw === 'SA').channel, view.findings.find((f) => f.code === 'CH5_ONE_BIT').level], [5, 'warn']);
        // block line of the lock: MAX REPL to SF Up (-100) on destCh 7 = CH8
        assert.match(edgetx.yaml, / -\r\n {3}destCh: 7\r\n {3}srcRaw: "MAX"\r\n {3}mltpx: REPL\r\n {3}weight: -100\r\n/);
    });
});

describe('the switch of a VTOL (inav docs/MixerProfile.md)', () => {
    const { MIXER_PROFILE_2: P2, MIXER_TRANSITION: TR } = BOX;   // 62, 63
    const state = { transmitter: 'horus', model: 'assignment', setup: normalizeWizardSetup({}), knobs: {}, customs: {} };
    const offered = (sw, overrides = {}, ids = null) => { const { view } = custom(overrides); return vtolOffered(openControl(state, view, sw), view, ids); };

    test('Up airplane, Mid both modes, Down profile 2; profiles the other way round: the ends swapped', () => {
        assert.deepEqual(vtolValues(), { 0: '', 1: '62+63', 2: '62' });
        assert.deepEqual(vtolValues(true), { 0: '62', 1: '63', 2: '' });
        const { view } = custom({});
        const next = applyControl(state, openControl(state, view, 'SB'), vtolValues());
        assert.equal(next.status, 'changed');
        const made = custom(next.state.setup.overrides.horus);
        // SB is the first switch after the core: CH8. The two ranges of profile 2 may be one or two, on from Mid to Down
        assert.deepEqual([errors(made.view.findings), made.edgetx.ok], [[], true]);
        assert.deepEqual(range(made.view, TR), [[8, 1250, 1750]]);
        const on = (id, us) => range(made.view, id).some(([ch, start, end]) => ch === 8 && us >= start && us < end);
        assert.deepEqual([1000, 1500, 2000].map((us) => [on(P2, us), on(TR, us)]), [[false, false], [true, true], [true, false]]);
    });

    test('offered on a free 3-position switch, when the FC has both modes and no other switch has them', () => {
        assert.deepEqual(['SB', 'SC', 'SA', 'SF', 'SH'].map((sw) => offered(sw)), [true, true, false, false, false]);
        assert.equal(offered('SB', { SB: { 2: BOX.BEEPER } }), false);
        assert.equal(offered('SB', { SB: { 2: P2 } }), true);
        assert.equal(offered('SB', { SC: { 2: P2 } }), false);
        assert.deepEqual([[P2, TR], [P2], []].map((ids) => offered('SB', {}, ids)), [true, false, false]);
        assert.deepEqual(['', ACRO, '62', '62+63', '13'].map(hasVtolMode), [false, false, true, true, false]);
    });

    test('the choice of a position has both modes together, a knob has neither', () => {
        const shown = [{ id: BOX.ANGLE, name: 'ANGLE', section: 'Flight Modes' }, { id: P2, name: 'MIXER PROFILE 2', section: 'VTOL' }, { id: TR, name: 'MIXER TRANSITION', section: 'VTOL' }];
        assert.deepEqual(modeGroups(shown)[1], { section: 'VTOL', modes: [{ value: '62', label: 'MIXER PROFILE 2' }, { value: '63', label: 'MIXER TRANSITION' },
            { value: '62+63', label: 'MIXER PROFILE 2 + MIXER TRANSITION' }] });
        assert.deepEqual(modeGroups(shown.slice(0, 2)).map((g) => g.modes.length), [1, 1]);
        assert.deepEqual(modeGroups(shown, { knob: true }).map((g) => g.section), ['Flight Modes']);
    });

    test('which profile is the multirotor, from the profile the platform was read with; the active one follows the switch', () => {
        const first = (platform, mixerProfile, active = mixerProfile) => evaluate([tabSource('radioWizardMultirotorFirst')], { radioWizardPlatform: () => platform, FC: { CONFIG: { mixer_profile: active }, MIXER_CONFIG: { mixerProfile } } }, 'radioWizardMultirotorFirst()');
        assert.deepEqual([first('airplane', 0), first('multirotor', 1), first('multirotor', 0), first('airplane', 1), first(null, -1)], [false, false, true, true, false]);
        assert.deepEqual([first('airplane', 0, 1), first('multirotor', 0, 1), first('airplane', -1, 0)], [false, true, null]);
    });

    test('the profile of the platform: the one it was read with, also read before the first status (Setup tab)', async () => {
        const FC = { PIDs: [], CONFIG: { mixer_profile: -1 }, MIXER_CONFIG: { mixerProfile: -1 }, MOTOR_RULES: { setMotorCount() {} }, SERVO_RULES: { setServoCount() {} } };
        const { mspHelper, MSPCodes, GUI } = await loadRealMspStack(import.meta.url, 'radio-core-edit.test.mjs', 'radio-core-edit-', FC);
        Object.assign(GUI, { PROFILES_CHANGED: {}, updateStatusBar() {}, updateProfileChange() {} });
        const receive = (code, length, last) => {
            const bytes = new Uint8Array(length);
            bytes[length - 1] = last;
            mspHelper.processData({ code, message_buffer: bytes.buffer, message_length_expected: length, unsupported: 0, callbacks: [] });
            return FC.MIXER_CONFIG.mixerProfile;
        };
        const status = (profile) => receive(MSPCodes.MSPV2_INAV_STATUS, 22, profile);
        const mixer = () => receive(MSPCodes.MSP2_INAV_MIXER, 9, 0);
        // read, first status, the pilot's switch, read again
        assert.deepEqual([mixer(), status(0), status(1), mixer(), status(0)], [-1, 0, 0, 1, 1]);
    });
});

describe('Reverse Switch Direction', () => {
    const state = { transmitter: 'horus', model: 'assignment', setup: normalizeWizardSetup({}), knobs: {}, customs: {} };
    const dialog = (sw, view = custom({}).view, s = state) => openControl(s, view, sw);

    test('3-pos, 2-pos and 6-pos reversed; twice is the start again; a push button is not offered', () => {
        assert.deepEqual(reverseValues(dialog('SA')), { 0: String(BOX.MANUAL), 1: ACRO, 2: String(BOX.ANGLE) });
        assert.deepEqual(reverseValues(dialog('SF')), { 0: String(BOX.ARM), 1: '' });
        const six = dialog('6POS', custom({ '6POS': { 0: BOX.OSD_ALT_1, 1: BOX.OSD_ALT_2 } }).view);
        assert.deepEqual(reverseValues(six), { 0: '', 1: '', 2: '', 3: '', 4: String(BOX.OSD_ALT_2), 5: String(BOX.OSD_ALT_1) });
        const sa = dialog('SA');
        assert.deepEqual(reverseValues(sa, reverseValues(sa)), { 0: String(BOX.ANGLE), 1: ACRO, 2: String(BOX.MANUAL) });
        assert.deepEqual(['SA', 'SF', '6POS', 'SH'].map((sw) => dialog(sw).reversible), [true, true, true, false]);
    });

    test('Custom: SF reversed moves ARM to SF Up as one change, the arm lock follows', () => {
        const d = dialog('SF');
        const next = applyControl(state, d, reverseValues(d));
        assert.deepEqual([next.status, next.state.setup.overrides.horus.SF], ['changed', { 0: BOX.ARM, 1: null }]);
        const { view, edgetx } = custom(next.state.setup.overrides.horus);
        assert.deepEqual([errors(view.findings), range(view, BOX.ARM)], [[], [[5, 900, 1500]]]);
        assert.match(edgetx.yaml, /def: "!SF0,L4"/);
    });

    test('Preset: SC of Maiden & Tuning reversed (AUTO TUNE Up, AUTO LEVEL TRIM Down) is taken as a preset change', () => {
        const ps = { ...state, model: 'maidenTuning' };
        const view = presetModel({ ...COMMON, transmitter: 'horus', preset: 'maidenTuning' }).view;
        const d = openControl(ps, view, 'SC');
        const next = applyControl(ps, d, reverseValues(d));
        const changes = next.state.setup.presetChanges.horus.maidenTuning;
        assert.deepEqual(changes, { SC: { 0: BOX.AUTO_TUNE, 2: BOX.AUTO_LEVEL_TRIM } });
        const before = presetModel({ ...COMMON, transmitter: 'horus', preset: 'maidenTuning' }).edgetx.findings;
        const after = presetModel({ ...COMMON, transmitter: 'horus', preset: 'maidenTuning', changes }).edgetx.findings;
        assert.equal(presetEditVerdict(before, after).kind, 'ok');
    });
});

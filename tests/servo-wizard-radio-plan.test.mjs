#!/usr/bin/env node
/**
 * What the servo wizard hands to the radio wizard: the RC channels of the build
 * besides the sticks, with function, kind of control and what a high value does, and the
 * channel numbers the FC's servo rules read (for a mixer without a wizard build).
 * Option channels start at CH8, after the fixed core of the radio wizard (CH5 ARM,
 * CH6 stabilisation, CH7 RTH).
 *
 * Expected values by hand: sign convention at the top of js/servoWizardGenerator.js,
 * mixer inputs RC_CH5 = 8, RC_CH9 = 15, RC_CH17 = 42 (servos.h).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { radioChannelPlan, rcChannelsInRules, normalizeBuild, AUTO_CHANNEL_START, generate, buildMixer, wizardLogicConditions } from '../js/servoWizardGenerator.js';

test('option channels start after the radio wizard core', () => {
    assert.equal(AUTO_CHANNEL_START, 8);
    const b = normalizeBuild({ flaps: 1, camberFlaps: true, spoilers: 'wing', gear: true, drive: 'mast', tail: 'conventional' });
    assert.ok(Object.values(b.channels).every((c) => c >= 8), JSON.stringify(b.channels));
});

test('full glider: every option channel with its control and high side, sorted', () => {
    const plan = radioChannelPlan({
        flaps: 1, camberFlaps: true, spoilers: 'wing', gear: true, drive: 'mast', tail: 'conventional',
        gimbal: { axes: 2, source: 'rc' }, free: [{ name: 'TOW' }],
    });
    assert.deepEqual(plan.map((p) => [p.channel, p.function, p.control, p.high]), [
        [8, 'spoiler', 'proportional', 'extended'],
        [9, 'camber', 'switch3', 'speed'],
        [10, 'butterfly', 'switch2', 'on'],
        [11, 'gear', 'switch2', 'extended'],
        [12, 'mast', 'switch2', 'extended'],
        [13, 'gimbalTilt', 'proportional', 'up'],
        [14, 'gimbalPan', 'proportional', 'right'],
        [15, 'free1', 'proportional', 'follows'],
    ], JSON.stringify(plan));
    assert.equal(plan.find((p) => p.function === 'free1').name, 'TOW');
});

test('channels the user set are kept', () => {
    const plan = radioChannelPlan({ flaps: 1, camberFlaps: true, channels: { camber: 6 }, tail: 'conventional' });
    // butterfly (on by default with flaps) gets the next free channel
    assert.deepEqual(plan.map((p) => [p.channel, p.function]), [[6, 'camber'], [8, 'butterfly']]);
});

test('plain airplane: no option channel', () => {
    assert.deepEqual(radioChannelPlan({ tail: 'conventional', drive: 'nose' }), []);
});

test('rcChannelsInRules: RC inputs of the FC rules, rate 0 ends nothing but counts as unused', () => {
    const rules = [
        { input: 0, rate: 100 }, { input: 8, rate: 100 }, { input: 11, rate: -50 }, { input: 15, rate: 100 },
        { input: 22, rate: 100 }, { input: 42, rate: 100 }, { input: 49, rate: 100 }, { input: 9, rate: 0 }, null,
    ];
    assert.deepEqual(rcChannelsInRules(rules), [5, 8, 9, 16, 17, 24]);
    assert.deepEqual(rcChannelsInRules(undefined), []);
});

test('the plan matches the rules and conditions the wizard writes (camber: MAX rules on HIGH / LOW of its channel)', () => {
    const build = { flaps: 1, camberFlaps: true, spoilers: 'wing', gear: true, drive: 'mast', tail: 'conventional', free: [{ name: 'X' }] };
    const g = generate(build);
    const empty = Array.from({ length: 64 }, () => ({ enabled: 0, operation: 0, operandAValue: 0, operandBValue: 0 }));
    const lc = wizardLogicConditions(build, empty);
    const m = buildMixer(g, g.surfaces.map((s) => ({ surface: s.id, measured: 1 })), { conditions: lc.ruleConditions });
    const fcLcs = empty.map((c, i) => lc.conditions.find((x) => x.index === i) || c);
    assert.deepEqual(rcChannelsInRules(m.rules, fcLcs), radioChannelPlan(build).map((p) => p.channel));
    // without the conditions the camber channel is not seen: no rule reads it directly
    assert.ok(!rcChannelsInRules(m.rules).includes(normalizeBuild(build).channels.camber));
});

test('a function on CH5-7 is a warning (radio wizard core)', () => {
    const g = generate({ flaps: 1, camberFlaps: true, spoilers: 'wing', tail: 'conventional', channels: { camber: 6, spoiler: 7 } });
    const core = g.problems.filter((p) => p.code === 'CHANNEL_RADIO_CORE');
    assert.deepEqual(core.map((p) => [p.channel, p.severity, p.functions]), [[6, 'warning', ['camber']], [7, 'warning', ['spoiler']]]);
    assert.equal(generate({ flaps: 1, camberFlaps: true, tail: 'conventional' }).problems.filter((p) => p.code === 'CHANNEL_RADIO_CORE').length, 0);
});

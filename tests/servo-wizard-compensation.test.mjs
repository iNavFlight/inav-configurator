#!/usr/bin/env node
/**
 * Elevator and V-tail in the butterfly brake: the wizard writes nothing there, the pilot's own
 * compensation (a MAX rule on the butterfly condition) survives the next run. Expected values
 * by hand.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cut, cutLoose, read } from './helpers/cut.mjs';
import {
    generate, buildMixer, planLogicConditions, controlChecks, skipElements, provisionalMixer, EMPTY_LOGIC_CONDITION, SW_INPUT, startBuild,
} from '../js/servoWizardGenerator.js';
import { generateBuild, vtolMixers, vtolChecks } from '../js/vtolBuild.js';

const { MAX, STABILIZED_PITCH: PITCH, STABILIZED_YAW: YAW, STABILIZED_ROLL: ROLL } = SW_INPUT;
const GLIDER = { ailerons: 1, flaps: 1, butterfly: true, tail: 'conventional', drive: 'none' };
const VTAIL = { ...GLIDER, tail: 'vtail' };
// servos in build order: flap1L 1, aileron1L 2, flap1R 3, aileron1R 4, then elevator 5, rudder 6
// or vtailL 5, vtailR 6. Logic conditions on an empty FC: speed 0, thermal 1, mid 2, butterfly 3,
// NOT butterfly 4, helpers 5-7, failsafe gate 8.
const BUTTERFLY = 3;
const max = (target, rate, condition = BUTTERFLY, speed = 0) => ({ target, input: MAX, rate, speed, condition });
const empty = () => Array.from({ length: 64 }, () => ({ ...EMPTY_LOGIC_CONDITION }));

// One run on the FC as it is: { lcs, rules, stored }; stored: what the run before saved, or null
function run(build, { lcs = empty(), rules = [], stored = null, measured = {}, skipped = [], assignment, maxRules } = {}) {
    const g = skipElements(generate(build), skipped);
    const all = generate(build).surfaces;
    const lc = planLogicConditions(g.lcBuild, lcs, stored && { lc: stored.lc, roles: stored.lcRoles });
    assert.deepEqual(lc.problems, []);
    const a = assignment || all.map((s) => (skipped.includes(s.id) ? null : { surface: s.id, measured: measured[s.id] || 1 }));
    const servoConfig = Object.fromEntries(a.map((_, i) => [i + 1, { min: 1000, max: 2000, middle: 1500, rate: 100 }]));
    const m = buildMixer(g, a, { servoConfig, rules, maxRules, conditions: lc.ruleConditions, before: { conditions: lcs,
        trigger: lc.all.find((c) => c.role === 'butterfly'), role: stored?.lcRoles?.butterfly, servos: stored?.servos } });
    const after = lcs.map((c) => ({ ...c }));
    [...lc.conditions, ...lc.clears].forEach(({ index, role, ...c }) => { after[index] = c; });
    return { g, lc, m, fc: { lcs: after, rules: m.rules.map(({ target, input, rate, speed, condition }) => ({ target, input, rate, speed, condition })),
        stored: { lc: lc.all, lcRoles: lc.roles, servos: Object.fromEntries(a.flatMap((x, i) => (x ? [[x.surface, i + 1]] : []))) } } };
}
// The FC after a first run, plus rules of the pilot
const flown = (build, ...extra) => {
    const { fc } = run(build);
    return { ...fc, rules: [...fc.rules, ...extra] };
};
const tailMax = (r) => r.m.rules.filter((x) => x.input === MAX && x.target >= 5).map((x) => [x.target, x.rate, x.condition]);
const lostOf = (r) => r.m.compensation.lost.map((x) => [x.target, x.rate, x.condition]);
const told = (r) => Object.fromEntries(Object.entries(r.m.compensation).map(([k, list]) => [k, list.map((x) => x.target)]));
// servos 1.. wired to these surfaces, all moving the measured +1 way
const wired = (...ids) => ids.map((surface) => ({ surface, measured: 1 }));

describe('a new run: no butterfly rule on the tail', () => {
    test('elevator, V-tail, elevator without rudder: only the stick rules, no rate 0 either', () => {
        const tail = (build) => generate(build).surfaces.filter((s) => ['elevator', 'vtail'].includes(s.role)).map((s) => s.rules);
        assert.deepEqual(tail(GLIDER), [[{ input: PITCH, weight: -100 }]]);
        assert.deepEqual(tail({ ...GLIDER, tail: 'noRudder' }), [[{ input: PITCH, weight: -100 }]]);
        assert.deepEqual(tail(VTAIL), [[{ input: PITCH, weight: -50 }, { input: YAW, weight: -50 }], [{ input: PITCH, weight: -50 }, { input: YAW, weight: 50 }]]);
        const r = run(GLIDER);
        assert.deepEqual(tailMax(r), []);
        assert.deepEqual(r.m.compensation, { kept: [], dropped: [], lost: [] });
    });

    test('flying wing: elevons roll and pitch only, no MAX rule', () => {
        for (const tail of ['none', 'wingRudder']) {
            const s = generate({ tail, ailerons: 1, flaps: 1, butterfly: true }).surfaces.filter((x) => x.role === 'elevon');
            assert.deepEqual(s.map((x) => x.rules.map((r) => r.input)), [[ROLL, PITCH], [ROLL, PITCH]]);
        }
    });

    test('the check "butterfly": flaps down, ailerons up, the tail stays', () => {
        for (const build of [GLIDER, VTAIL]) {
            assert.deepEqual(controlChecks(generate(build)).find((c) => c.id === 'butterfly').expected,
                { flap1L: -1, aileron1L: 1, flap1R: -1, aileron1R: 1 });
        }
    });

    test('flaps skipped, one servo for both ailerons: nothing left for butterfly, no condition for it', () => {
        const g = skipElements(generate({ ...GLIDER, singleAileron: true }), ['flap1L', 'flap1R']);
        assert.equal(g.lcBuild.butterfly, false);
    });
});

describe('the wizard\'s old default is dropped, and told', () => {
    test('elevator -4, V-tail -2 on both sides', () => {
        const e = run(GLIDER, flown(GLIDER, max(5, -4)));
        assert.deepEqual([tailMax(e), told(e)], [[], { kept: [], dropped: [5], lost: [] }]);
        const v = run(VTAIL, flown(VTAIL, max(5, -2), max(6, -2)));
        assert.deepEqual([tailMax(v), told(v)], [[], { kept: [], dropped: [5, 6], lost: [] }]);
    });

    test('also when the next run has no butterfly any more: no warning about it', () => {
        const r = run({ ...GLIDER, butterfly: false }, flown(GLIDER, max(5, -4)));
        assert.deepEqual(told(r), { kept: [], dropped: [5], lost: [] });
    });

    test('-2 on the elevator or -4 on the V-tail is not the default: kept', () => {
        assert.deepEqual(tailMax(run(GLIDER, flown(GLIDER, max(5, -2)))), [[5, -2, BUTTERFLY]]);
        assert.deepEqual(tailMax(run(VTAIL, flown(VTAIL, max(5, -4), max(6, -4)))), [[5, -4, BUTTERFLY], [6, -4, BUTTERFLY]]);
    });
});

describe('the pilot\'s compensation is kept', () => {
    test('elevator: rate, speed and servo stay, after the elevator\'s own rule; also in the run after', () => {
        const second = run(GLIDER, flown(GLIDER, max(5, -7, BUTTERFLY, 10)));
        assert.deepEqual(second.fc.rules.filter((r) => r.target === 5), [
            { target: 5, input: PITCH, rate: -100, speed: 0, condition: -1 }, { target: 5, input: MAX, rate: -7, speed: 10, condition: 3 }]);
        assert.deepEqual(told(second), { kept: [5], dropped: [], lost: [] });
        assert.deepEqual(second.fc.rules.map((r) => r.target), [...second.fc.rules.map((r) => r.target)].sort((a, b) => a - b), 'rules stay in servo order');
        assert.deepEqual(tailMax(run(GLIDER, second.fc)), [[5, -7, BUTTERFLY]]);
    });

    test('a positive rate too, and the check shows the elevator moving with it', () => {
        const r = run(GLIDER, flown(GLIDER, max(5, 6)));
        const checks = controlChecks(r.m);
        assert.equal(checks.find((c) => c.id === 'butterfly').expected.elevator, 1);
        assert.deepEqual(checks.find((c) => c.id === 'pitchDown').expected.elevator, -1);
        assert.equal(controlChecks(r.g).find((c) => c.id === 'butterfly').expected.elevator, undefined, 'generate() itself unchanged');
    });

    test('V-tail: one side tuned, the other still at -2: both stay, else the brake would yaw', () => {
        const r = run(VTAIL, flown(VTAIL, max(5, -3), max(6, -2)));
        assert.deepEqual(tailMax(r), [[5, -3, BUTTERFLY], [6, -2, BUTTERFLY]]);
        assert.deepEqual(told(r), { kept: [5, 6], dropped: [], lost: [] });
    });

    test('nothing stored (another computer): the condition is recognised by what it tests, the rule moves to the run\'s', () => {
        const fc = flown(GLIDER, max(5, -7));
        const r = run(GLIDER, { ...fc, stored: null });
        // the old slots 0-8 stay as foreign; the run's: speed 9, thermal 10, mid 11, butterfly 12
        assert.equal(r.lc.ruleConditions.butterfly, 12);
        assert.deepEqual(tailMax(r), [[5, -7, 12]]);
    });

    test('an older setup without the failsafe gate: kept, the condition gets the gate', () => {
        const fc = flown(GLIDER, max(5, -7));
        [0, 1, 3].forEach((i) => { fc.lcs[i].activatorId = -1; });
        fc.lcs[8] = { ...EMPTY_LOGIC_CONDITION };
        const r = run(GLIDER, fc);
        assert.deepEqual(tailMax(r), [[5, -7, BUTTERFLY]]);
        assert.equal(r.fc.lcs[r.fc.lcs[BUTTERFLY].activatorId].operandAValue, 24, 'IS_FAILSAFE');
    });

    test('butterfly moved on the Modes tab (channel 12 above 1750): the slot stays, so does the rule', () => {
        const fc = flown(GLIDER, max(5, -7));
        Object.assign(fc.lcs[BUTTERFLY], { operandAValue: 12, operandBValue: 1750 });
        assert.deepEqual(tailMax(run(GLIDER, fc)), [[5, -7, BUTTERFLY]]);
    });

    test('the linkage reversed since (servo rate on the FC still +100, measured -1): pitch rule and rate turn together, kept', () => {
        const r = run(GLIDER, { ...flown(GLIDER, max(5, -7)), measured: { elevator: -1 } });
        assert.deepEqual([tailMax(r), lostOf(r)], [[[5, -7, BUTTERFLY]], []]);
    });

    test('V-tail panels swapped: still V-tail servos, each keeps its rate', () => {
        const r = run(VTAIL, { ...flown(VTAIL, max(5, -3), max(6, -4)), assignment: wired('flap1L', 'aileron1L', 'flap1R', 'aileron1R', 'vtailR', 'vtailL') });
        assert.deepEqual([tailMax(r), lostOf(r)], [[[5, -3, BUTTERFLY], [6, -4, BUTTERFLY]], []]);
    });
});

describe('what cannot be matched is reported, not lost silently', () => {
    test('another condition (camber speed, the pilot\'s own): not taken over, listed with rate and condition', () => {
        const fc = flown(GLIDER, max(5, 3, 5), max(5, -6, 20));
        fc.lcs[20] = { ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 7, operandAType: 4, operandAValue: BUTTERFLY, operandBType: 4, operandBValue: 21 };
        const r = run(GLIDER, fc);
        assert.deepEqual([tailMax(r), lostOf(r)], [[], [[5, 3, 5], [5, -6, 20]]]);
    });

    test('beside a compensation that is kept', () => {
        const r = run(GLIDER, flown(GLIDER, max(5, -7), max(5, 3, 5)));
        assert.deepEqual([tailMax(r), lostOf(r)], [[[5, -7, BUTTERFLY]], [[5, 3, 5]]]);
    });

    test('the slot was reused, or tests something else, or hangs on the pilot\'s activator', () => {
        const cases = [
            (lcs) => { lcs[BUTTERFLY] = { ...lcs[BUTTERFLY], operation: 29 }; },          // no longer a trigger
            (lcs) => { lcs[BUTTERFLY] = { ...EMPTY_LOGIC_CONDITION }; },
            (lcs) => { lcs[BUTTERFLY].operandBValue = 1400; },
            (lcs) => { lcs[BUTTERFLY].activatorId = 30; lcs[30] = { ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 2, operandAType: 1, operandAValue: 14, operandBValue: 1500 }; },
        ];
        for (const change of cases) {
            const fc = flown(GLIDER, max(5, -7));
            change(fc.lcs);
            const r = run(GLIDER, { ...fc, stored: null });
            assert.deepEqual([tailMax(r), lostOf(r)], [[], [[5, -7, BUTTERFLY]]]);
        }
    });

    test('a rule on an empty slot that this run takes for butterfly is no compensation', () => {
        const rules = [{ target: 5, input: PITCH, rate: -100, speed: 0, condition: -1 }, max(5, -7)];
        const r = run(GLIDER, { rules });
        assert.equal(r.lc.ruleConditions.butterfly, BUTTERFLY);
        assert.deepEqual([tailMax(r), lostOf(r)], [[], [[5, -7, BUTTERFLY]]]);
    });

    test('butterfly switched off in the build: the tuned rule is reported', () => {
        const r = run({ ...GLIDER, butterfly: false }, flown(GLIDER, max(5, -7)));
        assert.deepEqual([tailMax(r), lostOf(r)], [[], [[5, -7, BUTTERFLY]]]);
    });

    test('the servo moved an aileron before: its butterfly throw never lands on the elevator', () => {
        // with the stored run it is known as the wizard's aileron rule: nothing of the tail is lost
        for (const [stored, lost] of [[true, []], [false, [[2, 32, BUTTERFLY]]]]) {
            const fc = flown(GLIDER);
            const r = run(GLIDER, { ...fc, stored: stored ? fc.stored : null, assignment: wired('flap1L', 'elevator', 'flap1R', 'aileron1R', 'aileron1L', 'rudder') });
            assert.deepEqual(r.m.rules.filter((x) => x.target === 2 && x.input === MAX), []);
            assert.deepEqual(lostOf(r), lost);
        }
    });

    test('the servo moved a flap before that follows the elevator (snap flaps): not a tail rule by the stored run, else by its pitch sign', () => {
        // pitch 30 and butterfly -40 on servo 1
        const snap = { ...GLIDER, camberFlaps: false, snapFlaps: true, fullSpanAilerons: false };
        const assignment = wired('elevator', 'aileron1L', 'flap1R', 'aileron1R', 'flap1L', 'rudder');
        for (const [stored, lost] of [[true, []], [false, [[1, -40]]]]) {
            const fc = flown(snap);
            const r = run(snap, { ...fc, stored: stored ? fc.stored : null, assignment });
            assert.deepEqual(r.m.rules.filter((x) => x.target === 1).map((x) => [x.input, x.rate]), [[PITCH, -100]]);
            assert.deepEqual(r.m.compensation.lost.map((x) => [x.target, x.rate]), lost);
        }
    });

    test('the stored run does not name the servo: an elevon\'s (pitch and roll) is not taken for an elevator\'s, a plain pitch servo\'s is', () => {
        const nameless = (...extra) => {
            const fc = flown(GLIDER, max(5, -7), ...extra);
            const { elevator, ...servos } = fc.stored.servos;
            return { ...fc, stored: { ...fc.stored, servos } };
        };
        assert.deepEqual(tailMax(run(GLIDER, nameless())), [[5, -7, BUTTERFLY]]);
        const r = run(GLIDER, nameless({ target: 5, input: ROLL, rate: -50, speed: 0, condition: -1 }));
        assert.deepEqual([tailMax(r), lostOf(r)], [[], [[5, -7, BUTTERFLY]]]);
        // named as the elevator, with a roll rule added by hand: still the elevator
        const known = run(GLIDER, flown(GLIDER, max(5, -7), { target: 5, input: ROLL, rate: -10, speed: 0, condition: -1 }));
        assert.deepEqual([tailMax(known), lostOf(known)], [[[5, -7, BUTTERFLY]], []]);
    });

    test('nothing stored and the servo did not follow pitch before (a rudder): not an elevator', () => {
        const r = run(GLIDER, { ...flown(GLIDER, max(6, 9)), stored: null, assignment: wired('flap1L', 'aileron1L', 'flap1R', 'aileron1R', 'rudder', 'elevator') });
        assert.deepEqual([tailMax(r), lostOf(r)], [[], [[6, 9, BUTTERFLY]]]);
    });

    test('the elevator plugged elsewhere, skipped, or gone (flying wing, V-tail): the rate on its old servo is reported', () => {
        const fc = () => flown(GLIDER, max(5, -7));
        const cases = [
            run(GLIDER, { ...fc(), assignment: wired('flap1L', 'aileron1L', 'flap1R', 'aileron1R', 'rudder', 'elevator') }),
            run(GLIDER, { ...fc(), skipped: ['elevator'] }),
            run({ ailerons: 1, tail: 'none', drive: 'none' }, fc()),
            run(VTAIL, fc()),
        ];
        for (const r of cases) assert.deepEqual([tailMax(r), lostOf(r)], [[], [[5, -7, BUTTERFLY]]]);
    });

    test('-4 on another condition is not the wizard\'s default: reported', () => {
        const r = run(GLIDER, flown(GLIDER, max(5, -4, 20)));
        assert.deepEqual([r.m.compensation.dropped, lostOf(r)], [[], [[5, -4, 20]]]);
    });

    // a pitch rule of the other sign (mixer set up by hand): the run writes the pitch rule the
    // wizard's way, so the compensation would act the other way round
    const pitchTurned = (fc, target) => ({ ...fc, rules: fc.rules.map((r) => (r.target === target && r.input === PITCH ? { ...r, rate: -r.rate } : r)) });

    test('pitch rule of the other sign on the FC: not kept', () => {
        for (const measured of [1, -1]) {
            const r = run(GLIDER, { ...pitchTurned(flown(GLIDER, max(5, 7)), 5), measured: { elevator: measured } });
            assert.deepEqual([tailMax(r), lostOf(r)], [[], [[5, 7, BUTTERFLY]]]);
        }
    });

    test('V-tail: one side cannot be kept, so neither is', () => {
        const r = run(VTAIL, pitchTurned(flown(VTAIL, max(5, -3), max(6, 3)), 6));
        assert.deepEqual([tailMax(r), lostOf(r)], [[], [[5, -3, BUTTERFLY], [6, 3, BUTTERFLY]]]);
    });

    test('no room within the 36 rules of a mixer profile: reported, never a rule too many', () => {
        // 4 segments x 2 x 3 = 24, flaps 2 x 4 = 8, elevator 1, rudder 1 = 34; free channels fill up
        const build = (free) => ({ ...GLIDER, ailerons: 4, aileronFactors: [40, 60, 80, 100], free: Array.from({ length: free }, (_, i) => `f${i}`) });
        const servo = 11; // 2 x (flap + 4 ailerons), then the elevator
        const one = run(build(1), flown(build(1), max(servo, -7)));
        assert.deepEqual([one.m.rules.length, told(one).kept], [36, [servo]]);
        const none = run(build(2), flown(build(2), max(servo, -7)));
        assert.deepEqual([none.m.rules.length, lostOf(none)], [36, [[servo, -7, BUTTERFLY]]]);
        // an FC that reports 72 rules a profile has the room
        const h7 = run(build(2), { ...flown(build(2), max(servo, -7)), maxRules: 72 });
        assert.deepEqual([h7.m.rules.length, told(h7).kept], [37, [servo]]);
        // nothing on servo 1 (flap1L skipped, 4 rules less): one rule goes to keep the lowest servo
        const four = run(build(4), { ...flown(build(4), max(servo, -7)), skipped: ['flap1L'] });
        assert.deepEqual([four.m.rules.length, told(four).kept], [36, [servo]]);
        const five = run(build(5), { ...flown(build(5), max(servo, -7)), skipped: ['flap1L'] });
        assert.deepEqual([five.m.rules.length, lostOf(five)], [36, [[servo, -7, BUTTERFLY]]]);
    });

    test('any other input than roll, pitch and yaw on the tail: reported, never kept, also on the butterfly condition', () => {
        const ch9 = (rate, condition) => ({ target: 5, input: 15, rate, speed: 0, condition }); // RC channel 9 directly
        const r = run(GLIDER, flown(GLIDER, ch9(-7, -1), max(5, -5, -1), ch9(-4, BUTTERFLY)));
        assert.deepEqual(r.m.rules.filter((x) => x.target === 5).map((x) => [x.input, x.rate]), [[PITCH, -100]]);
        assert.deepEqual(r.m.compensation.lost.map((x) => [x.input, x.rate, x.condition]), [[15, -7, -1], [MAX, -5, -1], [15, -4, BUTTERFLY]]);
        const beside = run(GLIDER, flown(GLIDER, max(5, -7), ch9(-3, BUTTERFLY)));
        assert.deepEqual([tailMax(beside), beside.m.compensation.lost.map((x) => x.input)], [[[5, -7, BUTTERFLY]], [15]]);
    });

    test('not looked at: roll, pitch and yaw in any form, rate 0, other surfaces, the wizard\'s placeholder rules', () => {
        const stick = [ROLL, PITCH, YAW, 23, 24, 25, 26, 27, 28].map((input) => ({ target: 5, input, rate: 20, speed: 0, condition: -1 }));
        const r = run(GLIDER, flown(GLIDER, ...stick, max(5, 0), max(6, 9)));
        assert.deepEqual(told(r), { kept: [], dropped: [], lost: [] });
        // the provisional mixer of an interrupted run whose backup is gone
        assert.deepEqual(told(run(GLIDER, { rules: provisionalMixer(6).map((x) => ({ ...x, condition: -1 })) })), { kept: [], dropped: [], lost: [] });
        // the Flaperon Mode input by hand is not a placeholder
        const flaperon = run(GLIDER, flown(GLIDER, { target: 5, input: 14, rate: 20, speed: 0, condition: -1 }));
        assert.deepEqual(told(flaperon).lost, [5]);
    });
});

describe('Apply page', () => {
    const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
    const source = ['function compensationNotes() {', 'function contentApply() {'].map((start) => {
        const from = tab.indexOf(start);
        return tab.slice(from, tab.indexOf('\n}', from) + 2);
    }).join('\n');
    const html = (compensation, ruleConditions = {}) => {
        // input names as in js/fc.js getServoMixInputNames
        const env = { FC: { getServoMixInputName: (i) => ({ 15: 'RC Channel 9', 29: 'Fixed Value' })[i] }, t: (k, a = []) => `[${[k, ...a].join('|')}]`, noteP: (x) => `<note>${x}</note>`, warningP: (x) => `<warn>${x}</warn>`,
            W: { mixer: { servos: [], rules: [], compensation }, lostRules: [], lc: { conditions: [], clears: [], ruleConditions }, motorSlots: 0, gen: { build: { channels: {} } } },
            lostMotorsNote: () => '', twinWarning: () => '', spoilerWarnings: () => '', button: () => '', abortButton: () => '', cliBlock: () => '', mixerSetLines: () => [], presetFor: () => 0, tuningKind: () => null, WIZARD_HAS_FLAPS: false };
        return new Function(...Object.keys(env), `${source}; return contentApply;`)(...Object.values(env))();
    };

    test('no butterfly and nothing to tell, or the compensation kept: no sentence', () => {
        assert.doesNotMatch(html({ kept: [], dropped: [], lost: [] }, { camberSpeed: 0 }), /Compensation|Butterfly/);
        assert.doesNotMatch(html({ kept: [max(5, -7)], dropped: [], lost: [] }, { butterfly: 3 }), /Compensation|Butterfly/);
    });

    test('butterfly and nothing kept: the tail stays neutral, with the condition for a compensation (slot 0 too)', () => {
        for (const butterfly of [0, 3]) {
            assert.ok(html({ kept: [], dropped: [], lost: [] }, { butterfly }).includes(`<note>[servoWizardApplyButterflyNeutral|${butterfly}]</note>`));
        }
    });

    test('dropped default: a note; lost rules: a warning with servo, input, rate and condition', () => {
        assert.match(html({ kept: [], dropped: [max(5, -4)], lost: [] }), /<note>\[servoWizardApplyCompensationDropped\]<\/note>/);
        assert.ok(html({ kept: [], dropped: [], lost: [max(5, -6, 20), { target: 6, input: 15, rate: 3, condition: -1 }, max(6, 2, 0)] })
            .includes('<warn>[servoWizardApplyCompensationLost|S5: Fixed Value -6 % (LC 20), S6: RC Channel 9 3 %, S6: Fixed Value 2 % (LC 0)]</warn>'));
    });

    test('the input names are those of the Mixer tab: MAX is "Fixed Value" there, 15 "RC Channel 9"', () => {
        const fc = readFileSync(new URL('../js/fc.js', import.meta.url), 'utf8');
        assert.match(fc, /'Fixed Value', +\/\/ 29/);
        assert.match(fc, /'RC Channel 9', +\/\/ 15/);
        assert.match(fc, /getServoMixInputName: function \(input\)/);
    });

    test('texts in en and de; no text calls the compensation a placeholder any more', () => {
        for (const lang of ['en', 'de']) {
            const m = JSON.parse(readFileSync(new URL(`../locale/${lang}/messages.json`, import.meta.url), 'utf8'));
            assert.ok(m.servoWizardApplyCompensationDropped.message);
            // the caution comes last: the servo may drive something else by now
            assert.match(m.servoWizardApplyCompensationLost.message, /\$1.*(Check servo, direction and logic condition|Prüfe Servo, Richtung und Logic Condition)[^.]*\.$/);
            assert.match(m.servoWizardApplyButterflyNeutral.message, /MANUAL.*Fixed Value.*\$1/);
            assert.equal(m.servoWizardApplyNoteButterfly, undefined);
            assert.doesNotMatch(m.servoWizardButterflyHelp.message, /placeholder|Platzhalter/);
        }
    });
});

describe('VTOL', () => {
    test('quadplane: the pilot\'s compensation is kept in the airplane profile and its check, hover has none', () => {
        const build = { ...startBuild(null, 45), ailerons: 1, flaps: 1, butterfly: true };
        const g = generateBuild(build);
        const assignment = g.surfaces.map((s) => ({ surface: s.id, measured: 1 }));
        const elevator = g.surfaces.findIndex((s) => s.id === 'elevator') + 1;
        assert.ok(elevator > 0);
        const first = planLogicConditions(g.lcBuild ?? skipElements(g, []).lcBuild, empty(), null);
        const lcs = empty();
        first.conditions.forEach(({ index, role, ...c }) => { lcs[index] = c; });
        const condition = first.roles.butterfly;
        const rules = [{ target: elevator, input: PITCH, rate: -100, speed: 0, condition: -1 }, max(elevator, -7, condition)];
        const [airplane, hover] = vtolMixers(g, assignment, { servoConfig: {}, rules, conditions: first.ruleConditions,
            before: { conditions: lcs, trigger: first.all.find((c) => c.role === 'butterfly'), role: condition, servos: { elevator } } }, {});
        const onTail = (m) => m.rules.filter((r) => r.target === elevator && r.input === MAX).map((r) => r.rate);
        assert.deepEqual([onTail(airplane), onTail(hover)], [[-7], []]);
        // the check page, from the page's own list of checks, names the elevator only with the compensation
        const page = read('tabs/servoWizardVtol.js');
        const moves = (surfaces) => {
            const W = { mixer: { surfaces }, reached: 'butterfly', checks: {} };
            const runChecks = cut(read('tabs/servoWizard.js'), 'const runChecks = ', { W, isVtol: () => true, vtolChecks, runGen: () => g }, ';\n');
            const none = Object.fromEntries(['checkTable', 'checkRows', 'warningP', 'button', 'redoButton', 'abortButton', 'cliBlock', 'servoLines', 'runServoConfigs'].map((name) => [name, () => '']));
            return cutLoose(page, 'function contentControl() {', { ...none, W, runChecks, t: (k, a = []) => [k, ...a].join(' '), isPosed: () => true, hasTilt: () => false,
                surfaceById: (id) => id, surfaceName: (id) => id, dirsFor: () => [[1, 'up'], [-1, 'down']] })().match(/servoWizardVtolExpected ([^<]*)/)[1];
        };
        assert.match(moves(airplane.surfaces), /elevator: down/);
        assert.doesNotMatch(moves(g.surfaces), /elevator/);
        assert.match(page, /await showCheck\(runChecks\(\)\[0\]\.id\);/);
    });
});

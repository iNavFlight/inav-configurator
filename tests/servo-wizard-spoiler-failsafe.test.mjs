import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

/*
 * Spoilers in RC failsafe (js/servoWizardGenerator.js planLogicConditions): INAV holds the last
 * channel values (rx.c:504-510), so pulled spoilers would stay out. Two logic conditions put
 * the spoiler channel at its retracted end while the failsafe is active:
 *   A: FLIGHT IS_FAILSAFE EQUAL 1
 *   B: OVERRIDE RC CHANNEL(spoiler channel, 1000), activator A
 * The spoiler rules stay as they are.
 */

import {
    generate, buildMixer, planLogicConditions, skipElements, normalizeBuild, presetFor, rcChannelsInRules, endStopServos,
    EMPTY_LOGIC_CONDITION,
} from '../js/servoWizardGenerator.js';
import { wizardPreview, logicLines } from '../js/servoWizardUi.js';
import { lcOwners, wizardLinkedSlots, applyWizardLcOwners } from '../js/servoWizardLcOwners.js';

const WING = { ailerons: 1, spoilers: 'wing' };         // spoiler channel CH8, the first automatic one
const CENTER = { ailerons: 1, spoilers: 'center' };
const GLIDER = { ailerons: 1, flaps: 1, butterfly: true, camberFlaps: true, spoilers: 'wing' };

const empty = () => Array.from({ length: 64 }, () => ({ ...EMPTY_LOGIC_CONDITION }));
const lc = (activatorId, operation, aType, aValue, bType, bValue) => ({ enabled: 1, activatorId, operation,
    operandAType: aType, operandAValue: aValue, operandBType: bType, operandBValue: bValue, flags: 0 });
const inFailsafe = () => lc(-1, 1, 2, 24, 0, 1);
const override = (activatorId, channel, us = 1000) => lc(activatorId, 38, 0, channel, 0, us);
const USER = lc(-1, 2, 1, 9, 0, 1234);                  // a condition of the user's

const plain = ({ index, role, ...c }) => c;
const apply = (fc, plan) => [...plan.conditions, ...plan.clears].forEach((c) => { fc[c.index] = plain(c); });
const previous = (plan) => ({ lc: plan.all, roles: plan.roles });
const isUsed = (c) => !!c.enabled;
const overrides = (fc) => fc.filter((c) => c.enabled && c.operation === 38);
// The same assignment for every build: servo 1.. in build order, all measured +1 unless told
const assign = (g, reversed = []) => g.surfaces.map((s) => ({ surface: s.id, measured: reversed.includes(s.id) ? -1 : 1 }));

/*
 * The FC as in the firmware: conditions with activator (logic_condition.c:567-603), the RC
 * override (:438-443, rx.c:685-692), then the servo mix (servos.c:816-874). rc: channel -> us.
 * Returns the outputs by servo number.
 */
function firmware(fc, mixer, rc, failsafe) {
    const value = (i) => {
        const c = fc[i];
        if (!c.enabled || (c.activatorId >= 0 && !value(c.activatorId))) return 0;
        const operand = (type, v) => (type === 1 ? rc[v] ?? 1500 : type === 2 && v === 24 ? Number(failsafe) : type === 4 ? value(v) : v);
        const a = operand(c.operandAType, c.operandAValue);
        const b = operand(c.operandBType, c.operandBValue);
        switch (c.operation) {
            case 1: return Number(a === b);
            case 2: return Number(a > b);
            case 3: return Number(a < b);
            case 7: return Number(!!a && !!b);
            case 11: return Number(!(a || b));
            case 12: return Number(!a);
            case 38: return 1;
            default: throw new Error(`operation ${c.operation}`);
        }
    };
    const channels = { ...rc };
    fc.forEach((c, i) => { if (c.enabled && c.operation === 38 && value(i)) channels[c.operandAValue] = c.operandBValue; });
    const input = (i) => (i === 29 ? 500 : i >= 8 && i <= 11 ? (channels[i - 3] ?? 1500) - 1500 : i >= 15 && i <= 22 ? (channels[i - 6] ?? 1500) - 1500 : 0);
    return Object.fromEntries(mixer.servos.map((s) => {
        const mix = mixer.rules.filter((r) => r.target === s.index && (r.condition < 0 || value(r.condition)))
            .reduce((sum, r) => sum + Math.trunc(input(r.input) * r.rate / 100), 0) * s.rate / 100;
        const us = s.middle + Math.trunc(mix * (mix > 0 ? s.max - s.middle : s.middle - s.min) / 500);
        return [s.index, Math.max(s.min, Math.min(s.max, us))];
    }));
}

// The wizard's run for a build on an FC: { fc, plan, mixer, out(lever us, failsafe) of the spoilers }
function run(build, { reversed, servoConfig, fc = empty() } = {}) {
    const g = generate(build);
    const plan = planLogicConditions(g.build, fc, null);
    assert.deepEqual(plan.problems, []);
    apply(fc, plan);
    const mixer = buildMixer(g, assign(g, reversed), { conditions: plan.ruleConditions, servoConfig });
    const spoilers = g.surfaces.flatMap((s, i) => (s.role === 'spoiler' ? [i + 1] : []));
    const out = (us, failsafe) => {
        const all = firmware(fc, mixer, { [g.build.channels.spoiler]: us }, failsafe);
        return spoilers.map((i) => all[i]);
    };
    return { g, fc, plan, mixer, out };
}

describe('spoilers retract in RC failsafe', () => {
    test('two conditions, no rule: IS_FAILSAFE, and the spoiler channel at 1000 while it is on', () => {
        for (const build of [WING, CENTER]) {
            const { plan, mixer } = run(build);
            assert.deepEqual(plan.conditions, [{ index: 0, ...inFailsafe() }, { index: 1, ...override(0, 8) }]);
            assert.deepEqual(logicLines(plan.conditions), ['logic 0 1 -1 1 2 24 0 1 0', 'logic 1 1 0 38 0 8 0 1000 0']);
            assert.deepEqual([plan.roles, plan.ruleConditions, plan.clears, plan.spoilerShared], [{}, {}, [], false]);
            // the rules as ever: the channel at 100 %, without condition
            const rules = mixer.rules.filter((r) => r.input === 11);
            assert.equal(rules.length, build === WING ? 2 : 1);
            assert.ok(rules.every((r) => r.rate === 100 && r.condition === -1));
        }
    });

    // servos: aileron1L 1, spoilerL 2, aileron1R 3, spoilerR 4
    const servoConfig = { 2: { min: 1100, max: 1800, middle: 1400 }, 4: { min: 1050, max: 1950, middle: 1600 } };

    test('failsafe: slider half or fully out goes to the retracted endpoint, reversed servo included', () => {
        const { out } = run(WING, { reversed: ['spoilerR'], servoConfig });
        for (const lever of [1000, 1250, 1500, 1750, 2000]) {
            assert.deepEqual(out(lever, true), [1100, 1950], `lever at ${lever}`);
        }
        const center = run(CENTER);                      // spoiler is servo 3, 1000 / 1500 / 2000
        assert.deepEqual([center.out(2000, false), center.out(2000, true)], [[2000], [1000]]);
    });

    test('no failsafe: the servos follow the channel exactly as without the conditions', () => {
        const { out } = run(WING, { reversed: ['spoilerR'], servoConfig });
        assert.deepEqual(out(1000, false), [1100, 1950]);
        assert.deepEqual(out(1500, false), [1400, 1600]);
        assert.deepEqual(out(1750, false), [1600, 1325]);
        assert.deepEqual(out(2000, false), [1800, 1050]);
    });

    test('with camber and butterfly: behind the failsafe gate, which stays as it is', () => {
        const { fc, plan } = run(GLIDER);
        // roles 0-3, helpers 4-7, gate 8
        assert.deepEqual([fc[8], fc[9], fc[10]], [lc(-1, 12, 2, 24, 0, 0), inFailsafe(), override(9, 8)]);
        assert.equal(fc.filter(isUsed).length, 11);
        assert.equal(plan.conditions.length, 11);
    });

    test('no spoilers, or all of them skipped: no such condition; one side left: still there', () => {
        assert.deepEqual(planLogicConditions({ ailerons: 1 }, empty(), null).conditions, []);
        const g = generate(WING);
        const plan = (ids) => planLogicConditions(skipElements(g, ids).lcBuild, empty(), null);
        assert.deepEqual(plan(['spoilerL', 'spoilerR']).conditions, []);
        assert.equal(plan(['spoilerL']).conditions.length, 2);
    });
});

describe('the spoiler channel does something else too: nothing else is moved', () => {
    // as the page does it: the shared channel is known from generate(), less the skipped elements
    const plan = (build, modeRanges, fc = empty(), prev = null, skipped = []) =>
        planLogicConditions(skipElements(generate(build, { modeRanges }), skipped).lcBuild, fc, prev);

    test('a free channel, gear or mast on the same channel: no override, told on the page', () => {
        for (const other of [{ free: [{ name: 'Light', channel: 8 }], channels: { spoiler: 8 } }, { gear: true, channels: { spoiler: 8, gear: 8 } },
            { drive: 'mast', motorLock: false, channels: { spoiler: 8, mast: 8 } }]) {
            const p = plan({ ...WING, ...other });
            assert.deepEqual([p.conditions, p.spoilerShared], [[], true]);
        }
        const own = plan({ ...WING, gear: true, free: [{ name: 'Light' }] });
        assert.deepEqual([own.conditions.length, own.spoilerShared], [2, false]);
    });

    test('a mode on the channel: no override; on another channel: no matter', () => {
        assert.deepEqual([plan(WING, [{ channel: 8, permanentId: 12, name: 'MANUAL' }]).conditions.length,
            plan(WING, [{ channel: 9, permanentId: 12, name: 'MANUAL' }]).conditions.length], [0, 2]);
        assert.equal(plan({ ailerons: 1 }, [{ channel: 8 }]).spoilerShared, false, 'no spoilers');
        // ARM (permanent id 0) is an error on the build page, but the plan does not rely on that
        assert.equal(plan(WING, [{ channel: 8, permanentId: 0, name: 'ARM' }]).spoilerShared, true);
    });

    test('other functions share a channel, or switch a mode: no matter for the spoilers', () => {
        const build = { ...WING, gear: true, free: [{ name: 'Light', channel: 10 }], channels: { spoiler: 8, gear: 10 } };
        assert.deepEqual([plan(build).conditions.length, plan(build, [{ channel: 10, permanentId: 12, name: 'MANUAL' }]).conditions.length], [2, 2]);
    });

    test('butterfly or camber on the spoiler switch: off and neutral in failsafe anyway, so the spoilers still retract', () => {
        for (const channels of [{ spoiler: 9, butterfly: 9, camber: 8 }, { spoiler: 9, butterfly: 8, camber: 9 }]) {
            const p = plan({ ...GLIDER, channels });
            assert.equal(p.spoilerShared, false);
            assert.deepEqual(plain(p.conditions.at(-1)), override(9, 9));
            assert.deepEqual([p.overrides, p.readers], [[], []], 'the wizard\'s own conditions are not told');
        }
    });

    test('the other function is skipped: the channel is the spoilers\' alone; one of two skipped: still shared', () => {
        const gear = { ...WING, gear: true, channels: { spoiler: 8, gear: 8 } };
        assert.deepEqual([plan(gear).conditions.length, plan(gear, [], empty(), null, ['gear']).conditions.length], [0, 2]);
        assert.equal(plan(gear, [], empty(), null, ['spoilerL', 'spoilerR']).spoilerShared, false, 'the spoilers skipped: nothing to tell');
        const light = { ...gear, free: [{ name: 'Light', channel: 8 }] };
        assert.equal(plan(light, [], empty(), null, ['gear']).conditions.length, 0);
        const lightId = generate(light).surfaces.find((s) => s.role === 'free').id;
        assert.equal(plan(light, [], empty(), null, ['gear', lightId]).conditions.length, 2);
    });

    test('mode ranges not read (null): an error, no override; not given at all or empty: none in use', () => {
        const codes = (modeRanges, build = WING) => generate(build, { modeRanges }).problems.map((p) => p.code);
        assert.deepEqual([codes(null), codes([]), codes(undefined)], [['MODE_RANGES_UNKNOWN'], [], []]);
        assert.deepEqual(codes(null, { ailerons: 1 }), [], 'no option channel: no matter');
        assert.deepEqual([generate(WING, { modeRanges: null }).ok, generate(WING, { modeRanges: [] }).ok], [false, true], 'no "Next" before a clean read');
        assert.deepEqual([plan(WING, null).conditions, plan(WING, null).spoilerShared], [[], true]);
    });

    // input 11 = CH8; spoiler servos of WING: 2 and 4
    const other = (target, rate = 100, input = 11) => [{ target, input, rate, speed: 0, condition: -1 }];

    test('the other mixer profile moves another servo with the channel: no override', () => {
        const p = (rules, servos = [2, 4]) => planLogicConditions(WING, empty(), null, rules, servos);
        assert.deepEqual([p(other(9)).conditions, p(other(9)).spoilerShared], [[], true]);
        assert.equal(p([...other(2), ...other(9)]).spoilerShared, true);
        // a copy of this profile: the spoilers themselves
        assert.deepEqual([p([...other(2), ...other(4)]).conditions.length, p([...other(2), ...other(4)]).spoilerShared], [2, false]);
        // there the low end would extend them
        assert.equal(p(other(2, -100)).spoilerShared, true);
        // another channel (CH9 = input 15), an unused rule, servos not known yet (build page)
        assert.deepEqual([p(other(9, 100, 15)), p(other(9, 0)), planLogicConditions(WING, empty(), null, other(9))].map((x) => x.conditions.length), [2, 2, 2]);
        assert.equal(planLogicConditions({ ailerons: 1 }, empty(), null, other(9), []).spoilerShared, false, 'no spoilers');
    });

    test('the other profile took the channel since the last run: the override is cleared', () => {
        const { fc, plan: first } = run(WING);
        assert.deepEqual(planLogicConditions(WING, fc, previous(first), other(9), [2, 4]).clears.map((c) => c.index), [0, 1]);
    });

    test('a condition of the pilot\'s reads the channel: named, not blocked; the Modes tab\'s butterfly range is not his', () => {
        const fc = empty();
        fc[5] = lc(-1, 2, 1, 8, 0, 1700);
        fc[6] = lc(-1, 2, 0, 1200, 1, 8);
        fc[7] = lc(-1, 2, 1, 9, 0, 1700);                // another channel
        fc[8] = { ...lc(-1, 2, 1, 8, 0, 1700), enabled: 0 };
        fc[9] = lc(-1, 2, 0, 8, 0, 1700);                // the value 8, no channel
        const p = planLogicConditions(WING, fc, null);
        assert.deepEqual([p.conditions.length, p.readers], [2, [5, 6]]);
        assert.deepEqual(planLogicConditions({ ailerons: 1 }, fc, null).readers, []);
        assert.deepEqual(planLogicConditions(WING, fc, null, other(9), [2, 4]).readers, [], 'the channel is not retracted then');

        const build = { ailerons: 1, flaps: 1, butterfly: true, spoilers: 'wing', channels: { spoiler: 8, butterfly: 8 } };
        const glider = run(build);
        const b = glider.plan.roles.butterfly;
        glider.fc[20] = lc(-1, 2, 1, 8, 0, 1400);
        glider.fc[21] = lc(-1, 3, 1, 8, 0, 1600);
        glider.fc[b] = lc(glider.fc[b].activatorId, 7, 4, 20, 4, 21);
        assert.deepEqual(planLogicConditions(build, glider.fc, previous(glider.plan)).readers, []);
    });

    test('camber on the spoiler channel with an activator of the pilot\'s: not neutral in failsafe, so its conditions are named', () => {
        const build = { ailerons: 1, flaps: 1, camberFlaps: true, spoilers: 'wing', channels: { spoiler: 8, camber: 8 } };
        const { fc, plan: first } = run(build);
        assert.deepEqual(planLogicConditions(build, fc, previous(first)).readers, []);
        fc[30] = lc(-1, 2, 1, 12, 0, 1700);
        const { camberSpeed, camberThermal } = first.roles;
        for (const i of [camberSpeed, camberThermal]) fc[i].activatorId = 30;
        assert.deepEqual(planLogicConditions(build, fc, previous(first)).readers, [camberSpeed, camberThermal]);
        fc[30] = lc(-1, 2, 1, 8, 0, 1700);               // the activator reads the channel, too
        assert.deepEqual(planLogicConditions(build, fc, previous(first)).readers, [camberSpeed, camberThermal, 30]);
    });

    test('shared since the last run: the override is cleared', () => {
        const fc = empty();
        const first = plan(WING, [], fc);
        apply(fc, first);
        const second = plan({ ...WING, free: [{ name: 'Light', channel: 8 }], channels: { spoiler: 8 } }, [], fc, previous(first));
        assert.deepEqual(second.clears.map((c) => c.index), [0, 1]);
        apply(fc, second);
        assert.equal(fc.some(isUsed), false);
    });
});

describe('free slots', () => {
    test('one slot too few: refused with both numbers', () => {
        const fc = empty().map((c, i) => (i < 63 ? { ...USER } : c));
        const p = planLogicConditions(WING, fc, null);
        assert.deepEqual(p.problems, [{ code: 'NO_FREE_LOGIC_CONDITIONS', severity: 'error', needed: 2, free: 1 }]);
        assert.deepEqual(p.conditions, []);
        // camber 3, butterfly 1, helpers 4, gate 1, spoilers 2 = 11; free 10
        const glider = empty().map((c, i) => (i < 54 ? { ...USER } : c));
        assert.deepEqual(planLogicConditions(GLIDER, glider, null).problems.map((x) => [x.needed, x.free]), [[11, 10]]);
        glider[0] = { ...EMPTY_LOGIC_CONDITION };
        assert.deepEqual(planLogicConditions(GLIDER, glider, null).problems, []);
    });

    test('never in an empty slot something refers to', () => {
        const fc = empty();
        fc[40] = lc(0, 29, 0, 1200, 0, 0);               // the user's, on empty slot 0
        const p = planLogicConditions(WING, fc, null, [{ target: 1, input: 0, rate: 100, condition: 1 }]);
        assert.deepEqual(p.conditions.map((c) => c.index), [2, 3]);
    });
});

describe('next run', () => {
    test('same build: nothing written, nothing cleared, still known as the wizard\'s', () => {
        for (const build of [WING, GLIDER]) {
            const { fc, plan } = run(build);
            const before = structuredClone(fc);
            const second = planLogicConditions(build, fc, previous(plan));
            assert.equal(second.conditions.some((c) => c.operation === 38 || c.operation === 1), false);
            assert.deepEqual(second.clears, []);
            assert.equal(second.all.filter((c) => c.operation === 38 || c.operation === 1).length, 2);
            apply(fc, second);
            assert.deepEqual(fc, before);
        }
    });

    test('a model from before (roles stored, no spoiler conditions): roles kept, the two added once', () => {
        const old = run({ ...GLIDER, spoilers: 'none', channels: { camber: 9, butterfly: 10 } });
        const build = { ...GLIDER, channels: { spoiler: 8, camber: 9, butterfly: 10 } };
        const second = planLogicConditions(build, old.fc, previous(old.plan));
        assert.deepEqual(second.roles, old.plan.roles);
        apply(old.fc, second);
        assert.deepEqual([old.fc[9], old.fc[10]], [inFailsafe(), override(9, 8)]);
        assert.equal(old.fc.filter(isUsed).length, 11);
        // a model with spoilers only had no conditions at all: an empty memory
        const only = empty();
        apply(only, planLogicConditions(WING, only, { lc: [], roles: {} }));
        assert.equal(only.filter(isUsed).length, 2);
    });

    test('another spoiler channel: the override moves, the old one does not stay', () => {
        const { fc, plan } = run(WING);
        apply(fc, planLogicConditions({ ...WING, channels: { spoiler: 12 } }, fc, previous(plan)));
        assert.deepEqual(overrides(fc), [override(0, 12)]);
        assert.equal(fc.filter(isUsed).length, 2);
    });

    test('spoilers dropped: both cleared, the user\'s conditions stay', () => {
        const fc = empty();
        fc[0] = { ...USER };
        const { plan } = run(GLIDER, { fc });
        apply(fc, planLogicConditions({ ...GLIDER, spoilers: 'none' }, fc, previous(plan)));
        assert.deepEqual(overrides(fc), []);
        assert.equal(fc.some((c) => c.operation === 1), false);
        assert.deepEqual(fc[0], USER);
    });

    test('the pilot set another retracted position: kept, not doubled, the other conditions stay the wizard\'s', () => {
        const { fc, plan } = run(GLIDER);
        fc[10] = override(9, 8, 1100);
        const second = planLogicConditions(GLIDER, fc, previous(plan));
        assert.deepEqual(second.roles, plan.roles);
        apply(fc, second);
        assert.deepEqual(overrides(fc), [override(9, 8, 1100)]);
        assert.equal(fc.filter(isUsed).length, 11);
        assert.equal(second.all.find((c) => c.index === 10).operandBValue, 1100, 'stored as it is');
    });

    test('an override of the pilot\'s on the spoiler channel, in any form: his alone, no pair beside it, told; store or not, every run', () => {
        const forms = [
            [inFailsafe(), override(0, 8, 2000)],                               // the wizard's, changed: would extend them
            [inFailsafe(), { ...override(0, 8), enabled: 0 }],                  // switched off
            [inFailsafe(), { ...override(0, 8), flags: 1 }],
            [lc(-1, 2, 1, 12, 0, 1700), override(0, 8, 2000)],                  // on a switch
            [lc(-1, 12, 2, 24, 0, 0), override(0, 8, 2000)],                    // NOT(failsafe)
            [{ ...EMPTY_LOGIC_CONDITION }, override(-1, 8)],                    // always on
        ];
        const stored = previous(run(WING).plan);
        for (const [index, own] of forms.entries()) {
            for (let prev of [stored, null]) {
                const fc = empty();
                [fc[0], fc[1]] = own;
                const before = structuredClone(fc);
                for (let i = 0; i < 2; i++) {
                    const p = planLogicConditions(WING, fc, prev);
                    assert.deepEqual([p.conditions, p.clears, p.overrides, p.readers, p.spoilerShared], [[], [], [1], [], false], `form ${index}`);
                    apply(fc, p);
                    prev = previous(p);
                }
                assert.deepEqual(fc, before);
            }
        }
    });

    test('an override of the pilot\'s beside the wizard\'s pair: told, the pair stays; the spoilers moved onto it: the pair goes', () => {
        const { fc, plan } = run(WING);
        fc[20] = lc(-1, 2, 1, 12, 0, 1700);
        fc[21] = override(20, 8, 2000);
        const p = planLogicConditions(WING, fc, previous(plan));
        assert.deepEqual([p.conditions, p.clears, p.overrides, p.all.length], [[], [], [21], 2]);
        fc[21] = override(20, 12, 2000);
        const moved = planLogicConditions({ ...WING, channels: { spoiler: 12 } }, fc, previous(plan));
        assert.deepEqual([moved.conditions, moved.clears.map((c) => c.index), moved.overrides], [[], [0, 1], [21]]);
    });

    test('the store is lost: the two on the FC serve again and are the wizard\'s, so they move and go with the spoilers', () => {
        const { fc } = run(WING);
        const p = planLogicConditions(WING, fc, null);
        assert.deepEqual([p.conditions, p.clears, p.overrides], [[], [], []]);
        assert.deepEqual(p.all, [{ index: 0, ...inFailsafe() }, { index: 1, ...override(0, 8) }]);
        const moved = planLogicConditions({ ...WING, channels: { spoiler: 12 } }, fc, previous(p));
        assert.deepEqual(moved.conditions, [{ index: 1, ...override(0, 12) }]);
        assert.deepEqual(planLogicConditions({ ailerons: 1 }, fc, previous(p)).clears.map((c) => c.index), [0, 1]);
    });

    test('the store is lost and the channel does something else now: the old override is told, not touched', () => {
        const gear = { gear: true, channels: { gear: 8 } };
        const light = { ...WING, free: [{ name: 'Light', channel: 8 }], channels: { spoiler: 8 } };
        const cases = [
            [{ ailerons: 1, ...gear }, []],                                     // spoilers dropped, gear on CH8
            [{ ...WING, gear: true, channels: { spoiler: 12, gear: 8 } }, [2, 3]], // spoilers moved, gear on CH8
            [skipElements(generate(light), []).lcBuild, []],                    // spoilers there still, CH8 shared
        ];
        for (const [build, written] of cases) {
            const { fc } = run(WING);
            const p = planLogicConditions(build, fc, null);
            assert.deepEqual([p.conditions.map((c) => c.index), p.clears, p.overrides], [written, [], [1]]);
        }
    });

    test('which overrides are told: those on a channel of the build', () => {
        const told = (c) => {
            const fc = empty();
            fc[3] = c;
            return planLogicConditions({ ailerons: 1, gear: true, free: [{ name: 'Light', channel: 10 }], channels: { gear: 8 } }, fc, null).overrides;
        };
        assert.deepEqual([told(override(-1, 8)), told(override(-1, 10)), told(override(-1, 12))], [[3], [3], []]);
        assert.deepEqual(told({ ...override(-1, 8), enabled: 0 }), [], 'switched off');
        assert.deepEqual(told(lc(-1, 2, 0, 8, 0, 1000)), [], 'no override, 8 is only a value');
    });

    test('the override changed, then another channel: a pair there; the override deleted: its failsafe condition does not stay behind', () => {
        const { fc, plan } = run(WING);
        fc[1] = override(0, 8, 2000);
        const moved = planLogicConditions({ ...WING, channels: { spoiler: 12 } }, fc, previous(plan));
        assert.deepEqual([moved.conditions.map((c) => c.index), moved.clears], [[2, 3], []]);
        fc[1] = { ...EMPTY_LOGIC_CONDITION };
        assert.deepEqual(planLogicConditions({ ailerons: 1 }, fc, previous(plan)).clears.map((c) => c.index), [0]);
        apply(fc, planLogicConditions(WING, fc, previous(plan)));
        assert.deepEqual([overrides(fc), fc.filter(isUsed).length], [[override(0, 8)], 2]);
    });

    test('something of the pilot\'s hangs on the failsafe condition: only the override is cleared', () => {
        const { fc, plan } = run(WING);
        for (const enabled of [1, 0]) {                  // switched off for now: he may switch it on again
            fc[7] = { ...lc(0, 38, 0, 12, 0, 2000), enabled };
            assert.deepEqual(planLogicConditions({ ailerons: 1 }, fc, previous(plan)).clears.map((c) => c.index), [1]);
        }
        fc[7] = { ...EMPTY_LOGIC_CONDITION };
        for (const [rate, cleared] of [[100, [1]], [0, [0, 1]]]) { // rate 0: an unused rule
            const rule = [{ target: 9, input: 29, rate, condition: 0 }];
            assert.deepEqual(planLogicConditions({ ailerons: 1 }, fc, previous(plan), rule).clears.map((c) => c.index), cleared);
        }
    });

    test('another retracted position, then another channel or no spoilers: nothing stays on the old channel', () => {
        const { fc, plan } = run(WING);
        fc[1] = override(0, 8, 1200);
        const moved = planLogicConditions({ ...WING, channels: { spoiler: 12 } }, fc, previous(plan));
        assert.deepEqual(moved.conditions, [{ index: 1, ...override(0, 12, 1200) }]);
        const dropped = planLogicConditions({ ailerons: 1 }, fc, previous(plan));
        assert.deepEqual([dropped.conditions, dropped.clears.map((c) => c.index)], [[], [0, 1]]);
    });

    test('turned into something else by the pilot: his, left alone', () => {
        const { fc, plan } = run(WING);
        fc[1] = override(0, 8, 2000);
        const second = planLogicConditions({ ailerons: 1 }, fc, previous(plan));
        assert.deepEqual([second.conditions, second.clears], [[], []]);
    });

    test('an override of another channel on the FC is not the spoilers\'', () => {
        const fc = empty();
        [fc[0], fc[1]] = [inFailsafe(), override(0, 12)];
        assert.deepEqual(planLogicConditions(WING, fc, null).conditions.map((c) => c.index), [2, 3]);
    });

    test('spoilers dropped on an almost full FC: their slots are free for the motor lock', () => {
        const { fc, plan } = run(WING);
        for (let i = 4; i < 64; i++) fc[i] = { ...USER };
        const second = planLogicConditions({ ailerons: 1, drive: 'mast' }, fc, previous(plan));
        assert.deepEqual(second.problems, []);
        assert.deepEqual([second.conditions.map((c) => c.index), second.clears], [[0, 1, 2, 3], []]);
    });
});

describe('who reads the conditions and the rules', () => {
    test('Programming tab: both are the wizard\'s, with a label of their own', () => {
        const { fc, plan } = run(GLIDER);
        const result = { lc: plan.all, lcRoles: plan.roles, lcRules: plan.ruleConditions };
        const owners = lcOwners(result, (i) => fc[i]);
        assert.deepEqual([owners.get(9), owners.get(10)], [{ kind: 'spoilerFailsafe' }, { kind: 'spoilerFailsafe' }]);
        assert.equal(owners.size, 11);
        assert.deepEqual(wizardLinkedSlots((i) => fc[i], new Set(owners.keys())), []);

        const plainSpoiler = run(WING);
        const one = lcOwners({ lc: plainSpoiler.plan.all, lcRoles: {}, lcRules: {} }, (i) => plainSpoiler.fc[i]);
        assert.deepEqual([...one.keys()], [0, 1]);
    });

    test('the label comes from its own message', () => {
        const { fc, plan } = run(WING);
        const slot = (c) => ({ getEnabled: () => c.enabled, getActivatorId: () => c.activatorId, getOperation: () => c.operation,
            getOperandAType: () => c.operandAType, getOperandAValue: () => c.operandAValue, getOperandBType: () => c.operandBType, getOperandBValue: () => c.operandBValue });
        const FC = { CONFIG: { boardIdentifier: 'SITL', uid: [0, 1, 2] }, LOGIC_CONDITIONS: { get: () => fc.map(slot) } };
        const entry = { build: WING, result: { lc: plan.all, lcRoles: {}, lcRules: {} } };
        const store = { get: () => ({ 'SITL-0-1-2': entry }) };
        let labels;
        applyWizardLcOwners({ setOwners: (l) => { labels = l; } }, store, FC, { getMessage: (k) => k });
        assert.deepEqual([...labels], [[0, 'logicWizardOwner_spoilerFailsafe'], [1, 'logicWizardOwner_spoilerFailsafe']]);
    });

    // The page's functions, cut out of the source (the module needs the browser)
    const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
    const cut = (name) => {
        const from = tab.search(new RegExp(`(async )?function ${name}\\(`));
        assert.ok(from >= 0, name);
        return tab.slice(from, tab.indexOf('\n}', from) + 2);
    };
    const page = (names, env) => new Function(...Object.keys(env), `${names.map(cut).join('\n')}\nreturn { ${names.join(', ')} };`)(...Object.values(env));
    const texts = { t: (key, params = []) => [key, ...params].join('|'), warningP: (s) => `${s}\n` };

    test('the page: one line for each finding, none without', () => {
        const { spoilerWarnings } = page(['spoilerWarnings'], texts);
        assert.equal(spoilerWarnings({ overrides: [], readers: [], spoilerShared: false }, 8), '');
        assert.equal(spoilerWarnings({ overrides: [3, 4], readers: [5, 6], spoilerShared: true }, 8),
            'servoWizardApplySpoilerShared|8\nservoWizardApplyOverrides|3, 4\nservoWizardApplySpoilerReaders|5, 6|8\n');
    });

    test('an override of the pilot\'s on the spoiler channel: "do not retract" is said for it, the others keep the general line', () => {
        const { spoilerWarnings } = page(['spoilerWarnings'], texts);
        const lines = (build, fc, stored = null) => {
            const p = planLogicConditions(skipElements(generate(build), []).lcBuild, fc, stored);
            return [p.spoilerOverrides, spoilerWarnings(p, 8)];
        };
        // his alone (20), and one on the gear channel (21)
        const both = { ...WING, gear: true, channels: { spoiler: 8, gear: 9 } };
        const his = empty();
        [his[20], his[21]] = [override(-1, 8, 2000), override(-1, 9)];
        assert.deepEqual(lines(both, his), [[20], 'servoWizardApplySpoilerOverride|8|20\nservoWizardApplyOverrides|21\n']);
        his[20].enabled = 0;                                                     // still keeps the wizard from writing its own
        assert.deepEqual(lines(WING, his), [[20], 'servoWizardApplySpoilerOverride|8|20\n']);
        // beside the wizard's (slot 6): the later override wins, so only one after it keeps them out
        const { g, mixer } = run(WING);
        const spoiler = g.surfaces.findIndex((s) => s.role === 'spoiler') + 1;
        const at = (i, own) => {
            const fc = empty();
            [fc[5], fc[6], fc[i]] = [inFailsafe(), override(5, 8), own];
            return { out: firmware(fc, mixer, { 8: 2000 }, true)[spoiler], told: lines(WING, fc) };
        };
        const after = at(7, override(-1, 8, 2000));
        const before = at(2, override(-1, 8, 2000));
        const off = at(7, { ...override(-1, 8, 2000), enabled: 0 });
        assert.deepEqual(after.told, [[7], 'servoWizardApplySpoilerOverride|8|7\n']);
        assert.deepEqual(before.told, [[], 'servoWizardApplyOverrides|2\n']);
        assert.deepEqual(off.told, [[], 'servoWizardApplyOverrides|7\n']);
        assert.deepEqual([before.out, off.out, after.out], [1000, 1000, 2000], 'retracted, retracted, out');
        // no spoilers, or their channel shared (said on its own): the general line
        const gear = { ailerons: 1, gear: true, channels: { gear: 8 } };
        his[20].enabled = 1;
        assert.deepEqual(lines(gear, his), [[], 'servoWizardApplyOverrides|20\n']);
        assert.deepEqual(lines({ ...WING, gear: true, channels: { spoiler: 8, gear: 8 } }, his),
            [[], 'servoWizardApplySpoilerShared|8\nservoWizardApplyOverrides|20\n']);
    });

    test('build page: the same lines and too few logic conditions, before anything is written', () => {
        const lines = (build, { modeRanges, fc = empty(), stored = null, complete = true } = {}) => {
            const env = { ...texts, planLogicConditions, skipElements, savedEntry: () => stored, problemText: (p) => `${p.code}|${p.needed}|${p.free}`,
                mspHelper: { logicConditionsComplete: () => complete }, readLogicConditionsPlain: () => fc, W: { otherRules: [{ target: 9, input: 11, rate: 100, condition: -1 }] } };
            return page(['lastLogic', 'planLogic', 'spoilerWarnings', 'buildLogicWarnings'], env).buildLogicWarnings(generate(build, { modeRanges }));
        };
        assert.equal(lines(WING), '');
        assert.equal(lines({ ...WING, gear: true, channels: { spoiler: 8, gear: 8 } }), 'servoWizardApplySpoilerShared|8\n');
        assert.equal(lines(WING, { modeRanges: null }), 'servoWizardApplySpoilerShared|8\n');
        assert.equal(lines(WING, { fc: empty().map((c, i) => (i < 63 ? { ...USER } : c)) }), 'NO_FREE_LOGIC_CONDITIONS|2|1\n');
        const { fc, plan } = run(WING);
        assert.equal(lines({ ailerons: 1, gear: true, channels: { gear: 8 } }, { fc }), 'servoWizardApplyOverrides|1\n');
        const stored = { result: { lc: plan.all, lcRoles: {} } };
        assert.equal(lines({ ailerons: 1, gear: true, channels: { gear: 8 } }, { fc, stored }), '');
        assert.equal(lines(WING, { fc: [], complete: false }), '', 'conditions not read: said elsewhere');
    });

    test('loading the state: any failed read before or at the modes leaves them unknown, not as they were', async () => {
        let profileOf;
        const load = async (failing, backup = null) => {
            const W = { modeRanges: [{ channel: 9 }], otherRules: [{ target: 9 }], backup }; // of the load before
            profileOf = () => W.mixerProfile;
            const FC = { isMotorOutputEnabled: () => true, SERVO_RULES: { getInactive: () => [{ target: 3 }] }, generateAuxConfig: () => {},
                MODE_RANGES: [{ range: { start: 900, end: 1300 }, auxChannelIndex: 3, id: 12 }, { range: { start: 900, end: 900 }, auxChannelIndex: 0, id: 0 }],
                AUX_CONFIG: ['MANUAL'], AUX_CONFIG_IDS: [12] };
            const env = { W, FC, fcIo: { mixerProfile: async () => 1 }, MSPCodes: new Proxy({}, { get: (_, code) => code }), mspCall: async (code) => { if (code === failing) throw new Error(code); },
                plainRule: (r) => r, takeMotorMixer: () => {}, loadLogicConditions: async () => {}, withTimeout: (p) => p,
                mspHelper: { getSetting: async () => null }, MSP_TIMEOUT_MS: 1, SERVO_PROTOCOL_SBUS: [], isVtol: () => false, manualMode: {} };
            const error = await page(['loadState'], env).loadState().then(() => null, (e) => e.message);
            return [error, W.modeRanges, W.otherRules];
        };
        assert.deepEqual(await load(null), [null, [{ channel: 8, permanentId: 12, name: 'MANUAL' }], [{ target: 3 }]]);
        for (const code of ['MSP2_INAV_MIXER', 'MSP2_INAV_SERVO_MIXER']) assert.deepEqual(await load(code), [code, null, []]);
        assert.deepEqual(await load('MSP_MODE_RANGES'), [null, null, [{ target: 3 }]]);
        assert.equal(profileOf(), 1, 'the build is for the active mixer profile');
        await load(null, {});
        assert.equal(profileOf(), undefined, 'a run that goes on keeps its own');
    });

    test('final mixer: the other profile\'s rules count unless they move the servos identified as spoilers', () => {
        // identified in another order than the build's: spoilers on servos 1 and 4
        const assignment = ['spoilerL', 'aileron1L', 'aileron1R', 'spoilerR', 'gear'].map((surface) => ({ surface, measured: 1 }));
        const planned = (targets, skipped = []) => {
            const gen = generate({ ...WING, gear: true });
            const W = { gen, assignment, lcTouched: [], backup: { logicConditions: empty(), servoConfig: {}, servoRules: [] },
                otherRules: targets.map((target) => ({ target, input: 11, rate: 100, condition: -1 })) };
            const env = { W, FC: { SERVO_RULES: { getServoRulesCount: () => 36 } }, FIRST_SERVO: 1, planLogicConditions, endStopServos, savedEntry: () => null, runGen: () => skipElements(gen, skipped),
                readLogicConditionsPlain: empty, logicBeforeRun: (now) => now, logicRestoreWrites: () => [], isVtol: () => false, buildMixer: () => ({}) };
            return page(['lastLogic', 'planLogic', 'planFinal'], env).planFinal().lc;
        };
        assert.deepEqual([planned([1, 4]).conditions.length, planned([1, 4]).spoilerShared], [2, false]);
        assert.deepEqual([planned([1, 2]).conditions.length, planned([1, 2]).spoilerShared], [0, true]);
        assert.equal(planned([1, 4, 5]).spoilerShared, true, 'the gear has an end stop too, but is no spoiler');
        assert.equal(planned([1, 4], ['spoilerR']).spoilerShared, true, 'servo 4 is no spoiler of this run');
    });

    test('preview, Throws Wizard and radio plan: the rules are the ones of a model from before', () => {
        const { g, fc, mixer } = run(WING);
        const rules = mixer.rules.map((r) => [r.target, r.input, r.rate]);
        // servos 2 and 4 on CH8 (input 11), as written before this change
        assert.deepEqual(rules.filter(([, input]) => input === 11), [[2, 11, 100], [4, 11, 100]]);
        assert.equal(rules.length, g.ruleCount);
        const entry = { build: g.build, result: { rules, servos: {}, labels: {} } };
        assert.ok(wizardPreview({ entry, appliedPreset: presetFor(g.build), rules: mixer.rules, presetFor }));
        assert.deepEqual(rcChannelsInRules(mixer.rules, fc), [8]);
        assert.deepEqual(normalizeBuild(WING).channels, { spoiler: 8 });
    });
});

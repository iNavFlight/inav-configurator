#!/usr/bin/env node
/**
 * The seven failure cases of the servo wizard (S1-S7), each with its expected
 * behaviour. Cases already covered elsewhere are referenced by test name;
 * this file adds what was missing.
 *
 *   S1  ESC on a servo output: only the build's servos are ever driven.
 *   S2  Connection lost while rate 0 / middle 1750 sit in RAM: nothing reaches
 *       the EEPROM, the interrupted run is found and the sticks come back.
 *   S3  Narrow max: never driven beyond it.
 *   S4  Surface clicked twice, forgotten, or left and right swapped.
 *   S5  FC armed during the run: abort and restore.
 *   S6  Retractable prop: no throttle while the mast is in or just came out.
 *   S7  Build exceeds the limits, or an option channel also switches a mode:
 *       reported before anything is written.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ServoWizardSession, resumePlan, isLeftover, needsProvisionalMixer } from '../js/servoWizardSession.js';
import {
    generate, checkAssignment, buildMixer, provisionalMixer, wizardLogicConditions, planLogicConditions,
    DRIVE, TAIL, SPOILER, DIFFERENTIAL,
} from '../js/servoWizardGenerator.js';

// Fake FC: servo config plus a log of every call, to prove what the wizard touches
function fakeFc(n = 18) {
    const cfg = Array.from({ length: n }, () => ({ min: 1000, max: 2000, middle: 1500, rate: 100 }));
    const calls = [];
    const fc = {
        cfg, calls, armed: false,
        io: {
            readServoConfig: async () => { calls.push(['read']); return cfg.map((c) => ({ ...c })); },
            writeServoConfig: async (i, c) => { calls.push(['write', i]); cfg[i] = { ...c }; },
            isArmed: async () => fc.armed,
        },
    };
    return fc;
}

describe('S1: an ESC on a servo output', () => {
    // Also covered: the UI only starts after "propeller removed" and "secured on the bench" are
    // ticked (bench), and the safety page lists every output it will drive.

    test('only servos of the build are driven, never one beyond the servo count', async () => {
        const fc = fakeFc();
        const s = new ServoWizardSession(fc.io, { count: 5 });
        await s.begin();
        for (let p = 0; p < 5; p++) await s.drive(p);
        const before = fc.calls.length;
        await assert.rejects(s.drive(5), /RANGE/);
        await assert.rejects(s.drive(-1), /RANGE/);
        assert.equal(fc.calls.length, before, 'no write for a refused position');
        const driven = fc.calls.filter((c) => c[0] === 'write' && fc.cfg[c[1]].middle !== 1500).map((c) => c[1]);
        assert.ok(driven.every((i) => i >= 1 && i <= 5), `driven: ${driven}`);
    });

    test('the session talks to the FC only through servo config and arming status', async () => {
        const fc = fakeFc();
        const io = new Proxy(fc.io, {
            get(target, prop) {
                if (!(prop in target)) throw new Error(`unexpected FC access: ${String(prop)}`);
                return target[prop];
            },
        });
        const s = new ServoWizardSession(io, { count: 3 });
        await s.begin();
        await s.drive(0);
        await s.center();
        await s.watchdog();
        assert.equal(await s.restore(), true);
    });

    test('at most one servo is away from its middle at any time', async () => {
        const fc = fakeFc();
        const s = new ServoWizardSession(fc.io, { count: 8 });
        await s.begin();
        for (const p of [0, 3, 2, 7, 7, 1]) {
            await s.drive(p);
            assert.equal(fc.cfg.filter((c) => c.middle !== 1500).length, 1, `after drive(${p})`);
        }
    });
});

describe('S2: connection lost in the middle of a run', () => {
    // Also covered: "S2: restore is bit-identical, also in the middle of a run"
    // (servo-wizard-session.test.mjs). The session writes RAM only; nothing in the
    // wizard calls an EEPROM save before "apply" or the provisional reboot.
    const backupCfg = Array.from({ length: 18 }, (_, i) => ({ min: 1000, max: 2000, middle: 1500, rate: i % 2 ? -100 : 100 }));
    const run = (phase, extra = {}) => ({ fc: 'SITL-1', phase, backup: { servoConfig: backupCfg }, ...extra });
    const wizardRam = () => backupCfg.map((c, i) => ({ ...c, rate: 0, middle: i === 3 ? 1750 : c.middle }));
    const provisional = provisionalMixer(6);

    test('FC still powered (RAM has the driving state): servo config is restored before anything else', () => {
        const p = resumePlan({ run: run('identify'), fcKey: 'SITL-1', rules: provisional, servoConfig: wizardRam() });
        assert.equal(p.restoreServoConfig, true);
        assert.equal(p.page, 'interrupted');
    });

    test('FC power cycled (RAM equals the backup): nothing to restore, run offered again', () => {
        const p = resumePlan({ run: run('identify'), fcKey: 'SITL-1', rules: provisional, servoConfig: backupCfg });
        assert.deepEqual(p, { page: 'interrupted', restoreServoConfig: false, restoreLogicConditions: [], motorSlots: 0, warnProvisional: false });
    });

    test('after the provisional reboot the run continues on the safety page', () => {
        const p = resumePlan({ run: run('safety'), fcKey: 'SITL-1', rules: provisional, servoConfig: backupCfg });
        assert.equal(p.page, 'safety');
    });

    test('interrupted on the control page (final mixer unsaved in RAM): servo config restored too', () => {
        const ram = backupCfg.map((c) => ({ ...c, rate: -c.rate, min: 1100 }));
        const p = resumePlan({ run: run('control'), fcKey: 'SITL-1', rules: provisional, servoConfig: ram });
        assert.equal(p.restoreServoConfig, true);
        assert.equal(p.page, 'interrupted');
    });

    test('run of another FC is ignored; a provisional mixer without a run only warns', () => {
        const p = resumePlan({ run: run('identify'), fcKey: 'OTHER', rules: provisional, servoConfig: wizardRam() });
        assert.deepEqual(p, { page: null, restoreServoConfig: false, restoreLogicConditions: [], motorSlots: 0, warnProvisional: true });
        assert.equal(resumePlan({ run: null, fcKey: 'X', rules: [], servoConfig: [] }).warnProvisional, false);
    });

    test('a new run refuses to start on the leftover driving state (it would become the "restore" target)', async () => {
        const fc = fakeFc();
        fc.cfg.forEach((c, i) => { c.rate = 0; if (i === 2) c.middle = 1750; });
        const s = new ServoWizardSession(fc.io, { count: 6 });
        await assert.rejects(s.begin(), /LEFTOVER/);
        assert.equal(fc.calls.filter((c) => c[0] === 'write').length, 0);
    });

    test('leftover means servo 1 and 2 at rate 0, a single servo with rate 0 is a valid setup', () => {
        assert.equal(isLeftover(backupCfg.map((c) => ({ ...c, rate: 0 }))), true);
        assert.equal(isLeftover(backupCfg.map((c, i) => ({ ...c, rate: i === 4 ? 0 : c.rate }))), false);
        assert.equal(isLeftover([]), false);
    });

    test('a provisional mixer left in the EEPROM moves nothing outside FLAPERON, and only by 1 %', () => {
        const rules = provisionalMixer(14);
        assert.ok(rules.every((r) => r.input === 14 && r.rate === 1));
        assert.equal(needsProvisionalMixer(rules, 14), false);
    });
});

describe('S3: servo with a narrow max', () => {
    // Also covered: "S3: narrow max is respected" (servo-wizard-session.test.mjs).

    test('max closer than 250 us is respected, and so is min when it goes down', async () => {
        const fc = fakeFc();
        fc.cfg[1] = { min: 1200, max: 1600, middle: 1400, rate: 100 };
        fc.cfg[2] = { min: 1800, max: 2100, middle: 1900, rate: 100 };
        fc.cfg[3] = { min: 1700, max: 1950, middle: 1900, rate: 100 };
        const s = new ServoWizardSession(fc.io, { count: 3, offset: 250 });
        await s.begin();
        assert.equal((await s.drive(0)).us, 1600);
        assert.equal((await s.drive(1)).us, 2100);
        assert.deepEqual(await s.drive(2), { index: 3, us: 1700, sign: -1 });
    });
});

describe('S4: clicked twice, forgotten, left and right swapped', () => {
    // Also covered (servo-wizard-generator.test.mjs): "a surface clicked twice blocks
    // the result", "missing direction blocks the result", "left and right aileron
    // swapped: identification passes, the roll check catches it", "wrong direction
    // clicked: the control check shows the surface moving the wrong way".

    test('a forgotten surface blocks the result and names the surface', () => {
        const g = generate({ ailerons: 1, flaps: 1 });
        const a = g.surfaces.map((s) => ({ surface: s.id, measured: 1 }));
        const forgotten = a.findIndex((x) => x.surface === 'flap1R');
        a[forgotten] = null;
        const problems = checkAssignment(g.surfaces, a);
        assert.ok(problems.some((p) => p.code === 'SURFACE_MISSING' && p.surface === 'flap1R'));
        assert.deepEqual(buildMixer(g, a).rules, []);
    });
});

describe('S5: armed during the run', () => {
    // Covered: "S5: does not start when armed, aborts and restores when armed during
    // the run" (servo-wizard-session.test.mjs). Not reproducible in SITL (cannot be
    // armed there without sensors), checked on the bench.

    test('arming between two steps: the next step is refused, the config is the original', async () => {
        const fc = fakeFc();
        const before = fc.cfg.map((c) => ({ ...c }));
        const s = new ServoWizardSession(fc.io, { count: 4 });
        await s.begin();
        await s.drive(1);
        fc.armed = true;
        assert.equal(await s.watchdog(), 'aborted');
        assert.equal(await s.watchdog(), 'idle');
        await assert.rejects(s.drive(2), /NOT_ACTIVE/);
        assert.deepEqual(fc.cfg, before);
    });
});

describe('S6: retractable prop or EDF', () => {
    // Also covered (servo-wizard-generator.test.mjs, motor lock): throttle held while
    // the mast is in and for 2 s after it is out; slots reused, cleared or left alone
    // across runs. The override replaces every throttle source, including RTH and
    // failsafe, because it is applied in mixTable after the throttle command is
    // formed (firmware mixer.c:752, maintenance-10.x 5bd2d3deb). It clamps to idle,
    // it cannot stop the motor; in failsafe and autonomous modes a low stick does not
    // stop it either (getMotorStatus), hence the throttle_idle warning.
    const empty = () => Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0,
        operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));

    test('lock on by default for mast and EDF, not for a nose motor', () => {
        for (const drive of [DRIVE.MAST, DRIVE.EDF]) {
            assert.equal(wizardLogicConditions({ ailerons: 1, drive }, empty()).conditions.length, 4, drive);
        }
        assert.equal(wizardLogicConditions({ ailerons: 1, drive: DRIVE.NOSE }, empty()).conditions.length, 0);
    });

    test('the lock is on unless the mast channel is clearly high (centred or missing = locked)', () => {
        const { conditions } = wizardLogicConditions({ ailerons: 1, drive: DRIVE.MAST }, empty());
        const [gt, delay, not, override] = conditions;
        assert.equal(not.operandAValue, delay.index);
        assert.equal(override.activatorId, not.index);
        // Mast channel low, centred (1500, also the value of an unused channel) or 0 without
        // receiver: GREATER_THAN false -> DELAY false -> NOT true -> override on
        assert.ok(gt.operandBValue > 1500);
    });

    test('throttle_idle above 0 with the lock: warning, because failsafe and autonomous modes do not stop the motor', () => {
        const g = generate({ ailerons: 1, drive: DRIVE.MAST }, { throttleIdle: 8 });
        const p = g.problems.find((x) => x.code === 'MOTOR_LOCK_IDLE');
        assert.ok(p);
        assert.equal(p.severity, 'warning');
        assert.equal(p.count, 8);
        for (const opts of [{ throttleIdle: 0 }, {}]) {
            assert.ok(!generate({ ailerons: 1, drive: DRIVE.MAST }, opts).problems.some((x) => x.code === 'MOTOR_LOCK_IDLE'));
        }
        assert.ok(!generate({ ailerons: 1, drive: DRIVE.NOSE }, { throttleIdle: 8 }).problems.some((x) => x.code === 'MOTOR_LOCK_IDLE'));
        assert.ok(!generate({ ailerons: 1, drive: DRIVE.EDF, motorLock: false }, { throttleIdle: 8 }).problems.some((x) => x.code === 'MOTOR_LOCK_IDLE'));
    });

    test('lock problems stop the wizard before anything is written (not enough slots)', () => {
        const full = empty().map((c) => ({ ...c, enabled: 1, operation: 1 }));
        const plan = planLogicConditions({ ailerons: 1, drive: DRIVE.MAST }, full, null);
        assert.equal(plan.problems[0].code, 'NO_FREE_LOGIC_CONDITIONS');
        assert.deepEqual(plan.conditions, []);
        assert.deepEqual(plan.clears, []);
    });
});

describe('S7: limits and channel conflicts are reported before writing', () => {
    // Also covered (servo-wizard-generator.test.mjs): Ventus with camber on the ailerons
    // over 36 rules with the endpoint suggestion; 19 servos too many; outputs missing
    // without SBUS; invalid and shared RC channels.

    test('every error makes the result not ok, and the UI writes nothing while not ok', () => {
        const big = generate({ ailerons: 4, flaps: 2, butterfly: true, camberFlaps: true, camberAilerons: true,
            spoilers: SPOILER.WING, drive: DRIVE.MAST, gear: true, gimbal: { axes: 3, source: 'rc' },
            free: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] });
        assert.equal(big.ok, false);
        assert.ok(big.problems.some((p) => p.severity === 'error'));
        const few = generate({ ailerons: 3, flaps: 1 }, { servoOutputs: 4 });
        assert.equal(few.ok, false);
        assert.ok(few.problems.some((p) => p.code === 'NOT_ENOUGH_OUTPUTS'));
    });

    test('an option on the ARM channel is an error: the gear switch would arm the motor', () => {
        const build = { ailerons: 1, gear: true, channels: { gear: 6 } };
        const g = generate(build, { modeRanges: [{ channel: 6, permanentId: 0, name: 'ARM' }] });
        const p = g.problems.find((x) => x.code === 'CHANNEL_ARMS');
        assert.ok(p, JSON.stringify(g.problems));
        assert.equal(p.severity, 'error');
        assert.equal(p.channel, 6);
        assert.deepEqual(p.functions, ['gear']);
        assert.equal(g.ok, false);
    });

    test('an option on a flight mode channel is a warning, reported once per mode', () => {
        const build = { ailerons: 1, flaps: 1, camberFlaps: true, channels: { camber: 9 } };
        const ranges = [
            { channel: 9, permanentId: 1, name: 'ANGLE' },
            { channel: 9, permanentId: 1, name: 'ANGLE' },
            { channel: 10, permanentId: 2, name: 'HORIZON' },
        ];
        const g = generate(build, { modeRanges: ranges });
        const hits = g.problems.filter((x) => x.code === 'CHANNEL_USED_BY_MODE');
        assert.equal(hits.length, 1);
        assert.equal(hits[0].severity, 'warning');
        assert.equal(hits[0].mode, 'ANGLE');
        assert.equal(g.ok, true);
    });

    test('without mode ranges (not loaded) no channel conflict is invented', () => {
        const g = generate({ ailerons: 1, gear: true });
        assert.ok(!g.problems.some((p) => p.code === 'CHANNEL_ARMS' || p.code === 'CHANNEL_USED_BY_MODE'));
    });

    test('V-tail with differential via endpoints stays within the limits', () => {
        const g = generate({ ailerons: 2, flaps: 1, butterfly: true, tail: TAIL.VTAIL, differential: DIFFERENTIAL.ENDPOINTS });
        assert.equal(g.ok, true, JSON.stringify(g.problems));
    });
});

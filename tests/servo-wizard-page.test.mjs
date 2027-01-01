#!/usr/bin/env node
/**
 * Servo wizard page: the pure helpers of js/servoWizardUi.js and the page's own flow.
 * Expected CLI lines are written by hand from the INAV CLI formats
 * (inav maintenance-10.x, src/main/fc/cli.c):
 *   smix  "smix %d %d %d %d %d %d"            printServoMix, :2365; parser cliServoMix :2426-2446
 *   servo "servo %u %d %d %d %d"              printServo, :2265;    parser cliServo :2333-2353
 *   logic "logic %d %d %d %d %d %d %d %d %d"  printLogic, :2464;    parser processCliLogic :2523-2560
 *   set   "set %s = "                          :564;                 parser cliSet :4033
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';
import { cut, cutLoose, emptyLcs, read, slice } from './helpers/cut.mjs';
import { escapeXml } from '../js/servoWizardAvatar.js';
import * as U from '../js/servoWizardUi.js';
import * as G from '../js/servoWizardGenerator.js';
import { holdRecoveryPlan, sameServoConfig } from '../js/servoWizardSession.js';

describe('CLI lines', () => {
    test('smix: reset, then one line per used rule; the list ends at rate 0', () => {
        const lines = U.smixLines([
            { target: 1, input: 0, rate: 100, speed: 0 },
            { target: 2, input: 0, rate: -100, speed: 10, condition: 3 },
            { target: 3, input: 1, rate: 0 },
            { target: 4, input: 1, rate: 50 },
        ]);
        assert.deepEqual(lines, ['smix reset', 'smix 0 1 0 100 0 -1', 'smix 1 2 0 -100 10 3']);
    });

    test('smix of the provisional mixer: FEATURE_FLAPS (14) at weight 1 on servo 1..n', () => {
        assert.deepEqual(U.smixLines(G.provisionalMixer(3)),
            ['smix reset', 'smix 0 1 14 1 0 -1', 'smix 1 2 14 1 0 -1', 'smix 2 3 14 1 0 -1']);
    });

    test('servo: index min max middle rate', () => {
        assert.deepEqual(U.servoLines([{ index: 1, min: 1000, max: 2000, middle: 1500, rate: -100 },
            { index: 4, min: 1100, max: 1900, middle: 1520, rate: 100 }]),
        ['servo 1 1000 2000 1500 -100', 'servo 4 1100 1900 1520 100']);
    });

    test('logic: index enabled activator operation aType aValue bType bValue flags', () => {
        const lines = U.logicLines([
            { index: 5, enabled: 1, activatorId: -1, operation: 2, operandAType: 1, operandAValue: 8, operandBType: 0, operandBValue: 1700, flags: 0 },
            { index: 8, enabled: 0, activatorId: -1, operation: 0, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0 },
        ]);
        assert.deepEqual(lines, ['logic 5 1 -1 2 1 8 0 1700 0', 'logic 8 0 -1 0 0 0 0 0 0']);
    });

    test('set lines of the mixer config', () => {
        assert.deepEqual(U.mixerSetLines(28, true), ['set model_preview_type = 28', 'set has_flaps = ON']);
        assert.deepEqual(U.mixerSetLines(14, false), ['set model_preview_type = 14', 'set has_flaps = OFF']);
    });

    test('driving state: rate 0 on every servo of the build, the driven one at its target', () => {
        const cfg = [
            { min: 1000, max: 2000, middle: 1500, rate: 100 },
            { min: 1000, max: 2000, middle: 1500, rate: 100 },
            { min: 1100, max: 1900, middle: 1480, rate: -100 },
        ];
        assert.deepEqual(U.servoLines(U.drivingServos(cfg, [1, 2], { index: 2, us: 1730 })),
            ['servo 1 1000 2000 1500 0', 'servo 2 1100 1900 1730 0']);
        assert.deepEqual(U.servoLines(U.drivingServos(cfg, [1, 2, 7], null)),
            ['servo 1 1000 2000 1500 0', 'servo 2 1100 1900 1480 0'], 'servo without config skipped');
    });

    test('every line of a full build has the form the CLI parses', () => {
        const build = { ailerons: 2, flaps: 1, butterfly: true, spoilers: 'wing', tail: 'vtail', drive: 'mast', motorLock: true,
            gear: true, gimbal: { axes: 2, source: 'rc' } };
        const g = G.generate(build);
        const assignment = g.surfaces.map((s, i) => ({ surface: s.id, measured: i % 2 ? -1 : 1 }));
        const lc = G.planLogicConditions(build, emptyLcs(), null);
        const m = G.buildMixer(g, assignment, { conditions: lc.ruleConditions });
        assert.equal(m.problems.length, 0);
        const lines = [...U.smixLines(m.rules), ...U.servoLines(m.servos), ...U.logicLines(lc.conditions)];
        assert.equal(lines.filter((l) => l.startsWith('smix ') && l !== 'smix reset').length, g.ruleCount);
        // motor lock 4, roles 4 (camber speed / thermal / neutral, butterfly), helpers 4 (butterfly before camber),
        // failsafe gate 1, spoilers in at failsafe 2
        assert.equal(lines.filter((l) => l.startsWith('logic ')).length, 15);
        // the flap roll rules (2 flaps) carry the neutral condition as the last smix field
        assert.equal(lines.filter((l) => l.startsWith('smix ') && l.endsWith(` ${lc.ruleConditions.camberMid}`)).length, 2);
        // whole numbers and as many arguments as the CLI asks for
        for (const l of lines.slice(1)) assert.match(l, /^(smix( -?\d+){6}|servo( -?\d+){5}|logic( -?\d+){9})$/);
    });

    test('motor lock as CLI: the four conditions of the generator comment', () => {
        const build = { ailerons: 1, drive: 'mast', motorLock: true, channels: { mast: 9 } };
        const lines = U.logicLines(G.wizardLogicConditions(build, emptyLcs()).conditions);
        // A: RC9 > 1700; B: DELAY(A, 2000); C: NOT(B); D: OVERRIDE_THROTTLE(0) active on C
        // operations GREATER_THAN 2, DELAY 48, NOT 12, OVERRIDE_THROTTLE 29; operand RC 1, LC 4 (logic_condition.h)
        assert.deepEqual(lines, [
            'logic 0 1 -1 2 1 9 0 1700 0',
            'logic 1 1 -1 48 4 0 0 2000 0',
            'logic 2 1 -1 12 4 1 0 0 0',
            'logic 3 1 2 29 0 0 0 0 0',
        ]);
    });
});

describe('boxes', () => {
    const states = (page) => U.stepStates(page).map((s) => s.state);

    test('six numbered boxes in the order of the flow', () => {
        assert.deepEqual(U.stepStates('build').map((s) => `${s.number}.${s.id}`),
            ['1.build', '2.safety', '3.identify', '4.review', '5.control', '6.apply']);
    });

    test('before the active box done, after it locked', () => {
        assert.deepEqual(states('build'), ['active', 'locked', 'locked', 'locked', 'locked', 'locked']);
        assert.deepEqual(states('identify'), ['done', 'done', 'active', 'locked', 'locked', 'locked']);
        assert.deepEqual(states('control'), ['done', 'done', 'done', 'done', 'active', 'locked']);
        assert.deepEqual(states('apply'), ['done', 'done', 'done', 'done', 'done', 'active']);
    });

    test('the reboot page belongs to the safety box', () => {
        assert.deepEqual(states('reboot'), ['done', 'active', 'locked', 'locked', 'locked', 'locked']);
    });

    test('interrupted (and anything unknown): every box locked', () => {
        assert.deepEqual(states('interrupted'), Array(6).fill('locked'));
        assert.deepEqual(states(undefined), Array(6).fill('locked'));
    });
});

describe('model state', () => {
    const surfaces = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

    test('identified surfaces carry their servo number, the others none', () => {
        assert.deepEqual(U.surfaceLabels(surfaces, [{ surface: 'b' }, null, { surface: 'a' }]), { a: '3', b: '1', c: null });
        assert.deepEqual(U.surfaceLabels(surfaces, [{ surface: 'x' }]), { a: null, b: null, c: null }, 'unknown surface ignored');
        assert.deepEqual(U.surfaceLabels(surfaces, [{ surface: 'c' }], 0), { a: null, b: null, c: '0' }, 'first servo 0');
    });

    test('control check: expected direction, surfaces at rest at 0', () => {
        assert.deepEqual(U.checkDeflections(surfaces, { a: 1, b: -1 }), { a: 1, b: -1, c: 0 });
    });

    test('problem surfaces once each, problems without a surface skipped', () => {
        assert.deepEqual(U.problemSurfaces([{ surface: 'a' }, { surface: 'a', code: 'X' }, { position: 2 }, { surface: 'c' }]), ['a', 'c']);
    });
});

describe('leaving the page', () => {
    test('what the FC holds is undone first; an action still talking to it may write more; applied: nothing to undo', () => {
        const plan = (state) => Object.values(U.leavePlan({ busy: false, applied: false, sessionActive: false, ramDirty: false, ...state }));
        // [hold, restoreSession, restoreBackup]
        assert.deepEqual(plan({}), [false, false, false]);
        assert.deepEqual(plan({ sessionActive: true }), [true, true, false]);
        assert.deepEqual(plan({ ramDirty: true }), [true, false, true]);
        assert.deepEqual(plan({ busy: true }), [true, false, false]);
        assert.deepEqual(plan({ applied: true, sessionActive: true, ramDirty: true }), [false, false, false]);
    });

    const recorder = (overrides = {}) => {
        const log = [];
        const deps = {
            connected: true, hold: true, timeoutMs: 1000,
            begin: () => log.push('begin'),
            waitIdle: async () => { log.push('idle'); },
            undo: async () => { log.push('undo'); },
            end: () => log.push('end'),
            done: () => log.push('done'),
            onError: (e) => log.push(`error:${e.message}`),
            ...overrides,
        };
        return { log, deps };
    };

    test('held: lock, wait, undo, unlock, then the tab change / disconnect goes on', async () => {
        const { log, deps } = recorder();
        await U.leaveSequence(deps);
        assert.deepEqual(log, ['begin', 'idle', 'undo', 'end', 'done']);
    });

    test('nothing held: done at once, synchronously, no lock', () => {
        const { log, deps } = recorder({ hold: false });
        U.leaveSequence(deps);
        assert.deepEqual(log, ['done']);
    });

    test('no connection: done at once, no restore attempt', () => {
        const { log, deps } = recorder({ connected: false });
        U.leaveSequence(deps);
        assert.deepEqual(log, ['done']);
    });

    test('failed restore: reported, unlocked, and the tab change / disconnect still goes on', async () => {
        const { log, deps } = recorder({ undo: async () => { log.push('undo'); throw new Error('No answer'); } });
        await U.leaveSequence(deps);
        assert.deepEqual(log, ['begin', 'idle', 'undo', 'error:No answer', 'end', 'done']);
    });

    test('restore that never answers: given up after the timeout, unlocked, done', async () => {
        const { log, deps } = recorder({ timeoutMs: 20, undo: () => new Promise(() => {}) });
        await U.leaveSequence(deps);
        assert.deepEqual(log, ['begin', 'idle', 'error:TIMEOUT', 'end', 'done']);
    });

    test('the undo waits until the running action has finished', async () => {
        let busy = true;
        const { log, deps } = recorder({
            waitIdle: () => new Promise((r) => setTimeout(() => { busy = false; log.push('idle'); r(); }, 10)),
            undo: async () => { log.push(busy ? 'undo-while-busy' : 'undo'); },
        });
        await U.leaveSequence(deps);
        assert.deepEqual(log, ['begin', 'idle', 'undo', 'end', 'done']);
    });
});

// The page's own functions, cut out of the source: the modules need the browser
const [tab, throws, backend, mixerTab, main] = ['tabs/servoWizard.js', 'tabs/servoDeflections.js', 'js/serial_backend.js', 'tabs/mixer.js', 'js/configurator_main.js'].map(read);
const wizardOf = (env) => cutLoose(tab, 'const servoWizard = {', env, '\n};');
const actionsOf = (env) => cutLoose(tab, 'const ACTIONS = {', env, '\n};');
const run = (env, code) => new Function(...Object.keys(env), code)(...Object.values(env));
const t = (key) => key;
const settled = () => new Promise(setImmediate);

describe('the tab that holds the connection', () => {
    test('disconnect: its cleanup ends first, without one it goes on at once', () => {
        const disconnect = (held, cliActive = false) => {
            const log = [];
            run({ CONFIGURATOR: { cliActive }, finishDisconnect: () => log.push('closed'),
                GUI: { active_tab: held === undefined ? {} : { holdsConnection: () => held }, tab_switch_cleanup: (then) => log.push(then ? 'cleanup, then close' : 'cleanup') } },
            `${slice(backend, 'if (CONFIGURATOR.cliActive || ', 'finishDisconnect();')} }`);
            return log;
        };
        assert.deepEqual(disconnect(true), ['cleanup, then close']);
        assert.deepEqual(disconnect(false, true), ['cleanup, then close']);
        for (const held of [false, undefined]) assert.deepEqual(disconnect(held), ['cleanup', 'closed']);
    });

    test('connecting: what an interrupted session left is undone before any tab opens', async () => {
        const log = [];
        const step = (name) => async () => { log.push(name); };
        await run({ checkHeldSaves: step('held saves'), defaultsDialog: { init: step('defaults') }, servoHoldRecovery: step('recovery') },
            `return ${slice(backend, 'checkHeldSaves().then(', 'servoHoldRecovery())')}`);
        assert.deepEqual(log, ['held saves', 'defaults', 'recovery']);
    });

    test('mixer tab: either wizard holds it, left only after both cleanups; an open "Rebooting" dialog stays', () => {
        const [log, page, held] = [[], {}, { wizard: false, throws: false }];
        const boxes = { not: (selector) => { log.push(`not ${selector}`); return { remove: () => log.push('dialogs removed') }; } };
        run({ mixerTab: page, $: () => boxes, mixerPreview3d: { dispose() {} },
            servoWizard: { holdsConnection: () => held.wizard, stopMotors() {}, cleanup: (then) => { log.push('wizard'); then(); } },
            servoDeflections: { holdsConnection: () => held.throws, cleanup: (then) => { log.push('throws'); then(); } } },
        slice(mixerTab, 'mixerTab.holdsConnection = ', '\n};'));
        assert.equal(page.holdsConnection(), false);
        for (const who of ['wizard', 'throws']) assert.equal((Object.assign(held, { wizard: false, throws: false })[who] = true) && page.holdsConnection(), true, who);
        page.cleanup(() => log.push('left'));
        assert.deepEqual(log, ['throws', 'wizard', 'not :visible:has(#modal-reconnect)', 'dialogs removed', 'left']);
    });

    test('the profile selects of the header are locked meanwhile, a change is taken back', async () => {
        const [props, handlers] = [[], {}];
        const GUI = { active_tab: { holdsConnection: () => true } };
        const $ = (x) => (typeof x === 'string' ? { prop: (...a) => props.push(a), on: (event, fn) => { handlers[x] = fn; } } : x);
        let tick;
        const selects = ['mixerprofile', 'profile', 'batteryprofile'];
        const code = [slice(main, 'const $profileSelects = ', '}, 250);'),
            ...selects.map((s) => `const ${s}_e = $('${s}'); ${slice(main, ` ${s}_e.on('change'`, 'return;\n            }')} throw new Error('sent'); });`)].join('\n');
        run({ GUI, $, setInterval: (fn) => { tick = fn; }, FC: { CONFIG: { mixer_profile: 1, profile: 2, battery_profile: 0 } } }, code);
        tick();
        tick();
        const back = [];
        for (const s of selects) await handlers[s].call({ val: (v) => (v === undefined ? '9' : back.push(v)) });
        assert.deepEqual(back, [1, 2, 0]);
        GUI.active_tab = {};
        tick();
        assert.deepEqual(props, [['disabled', true], ['disabled', false]]);
    });

    test('a profile switch that the FC answered as error is not done', async () => {
        const select = (answer) => run({ helper: {}, MSP: { promise: async () => answer }, MSPCodes: {} }, `${slice(mixerTab, 'helper.selectProfile = ', ';\n')} return helper.selectProfile(1);`);
        assert.deepEqual([await select({ data: 1 }), await select({ error: true }), await select(false)], [true, false, false]);
    });
});

test('a reboot asked for inside an action follows once the action is over, with the MANUAL slot out', async () => {
    const log = [];
    const env = { t, logError() {}, render() {}, W: { ctx: { reboot: () => log.push(`reboot, busy ${env.W.busy}, working ${env.W.working}`) } },
        manualMode: { want: async (owner, on) => { log.push(`MANUAL ${on}`); } } };
    for (const name of ['setBusy', 'rebootFc']) env[name] = cutLoose(tab, `function ${name}(`, env);
    await cutLoose(tab, 'async function guarded(', env)(async () => { env.rebootFc(); log.push('action over'); });
    await settled();
    assert.deepEqual(log, ['action over', 'MANUAL false', 'reboot, busy false, working false']);
});

test('hiding the view clears its working state (render skips a hidden view)', () => {
    const classes = new Set(['is-working']);
    const $view = { addClass: (c) => { classes.add(c); return $view; }, removeClass: (c) => { classes.delete(c); return $view; }, empty() {} };
    cutLoose(tab, 'function hideView(', { W: { ctx: { refresh() {} } }, stopMotorStep() {}, manualMode: { want: async () => {} }, disposeViewer() {}, disposeTips() {}, logError() {}, $: () => $view })();
    assert.deepEqual([...classes], ['is-hidden']);
});

describe('MANUAL slot and held servos in RAM: recorded, undone, never saved', () => {
    const MANUAL = [12, 0, 0, 48];
    const ARM = [0, 1, 32, 48];
    const UNUSED = [5, 2, 0, 0];
    const orig = { min: 1000, max: 2000, middle: 1500, rate: 100 };
    const held = { min: 1000, max: 2000, middle: 1700, rate: 0 };

    // ranges on the FC: [permanentId, aux, start, end], slot 1 is the free one
    function rig({ record = null, slot = UNUSED, servo = orig } = {}) {
        const fc = { ranges: [ARM, slot], servo, answers: true, log: [] };
        const env = { fc, db: { record }, t, W: { pose: null }, FC: {}, GUI: { connected_to: 'x', log: (x) => fc.log.push(x) }, logError() {}, holdRecoveryPlan, errorText: (e) => e.message,
            STORE_RECOVERY: 'recovery', store: {}, readPerFc: () => env.db.record, writePerFc: (s, key, f, rec) => { env.db.record = rec; },
            BOX_MANUAL: 12, MODE_STEPS_FULL: 48, MANUAL_OFF_TICKS: 3, recoveryRun: null, recoveryError: '', setInterval: () => 1, clearInterval() {},
            MSPCodes: { MSP_MODE_RANGES: 'read ranges', MSP_SET_MODE_RANGE: 'set range', MSP_EEPROM_WRITE: 'save' },
            fcIo: { isArmed: async () => false, readServoConfig: async () => [fc.servo], writeServoConfig: async (i, cfg) => { fc.servo = cfg; } },
            mspCall: async (code, data) => {
                if (code === 'set range') fc.log.push(`slot ${data[1] === 12 ? 'on' : 'off'}, recorded ${env.db.record?.slot ?? null}`);
                if (code === 'save') fc.log.push(`saved ${JSON.stringify(fc.ranges[1])}`);
                if (!fc.answers) throw new Error('No answer');
                if (code === 'set range') fc.ranges[data[0]] = data.slice(1);
                env.FC.MODE_RANGES = fc.ranges.map(([id, aux, a, b]) => ({ id, auxChannelIndex: aux, range: { start: 900 + 25 * a, end: 900 + 25 * b } }));
            } };
        for (const name of ['recoveryRecord', 'recordedSlot', 'recordedServos']) env[name] = cutLoose(tab, `const ${name} = `, env, ';\n');
        for (const name of ['function updateRecovery(', 'async function recoverNow(', 'function servoHoldRecovery(', 'function saveToEeprom(']) env[name.match(/(\w+)\($/)[1]] = cutLoose(tab, name, env);
        env.manualMode = cutLoose(tab, 'const manualMode = {', env, '\n};');
        return { ...env, env, recorded: () => env.db.record };
    }

    test('recorded before it is set, ours until the removal was answered', async () => {
        const { fc, manualMode, recorded } = rig();
        await manualMode.want('servoWizard', true);
        assert.deepEqual(fc.ranges, [ARM, MANUAL]);
        fc.answers = false;
        await assert.rejects(manualMode.want('servoWizard', false), /No answer/);
        assert.equal(recorded().slot, 1);
        fc.answers = true;
        await manualMode.sync();
        assert.deepEqual(fc.ranges, [ARM, [0, 2, 0, 0]], 'unused again, its box is one that exists');
        assert.equal(recorded(), null);
        assert.deepEqual(fc.log, ['slot on, recorded 1', 'slot off, recorded 1', 'slot off, recorded 1']);
    });

    test('a save: the slot is out and comes back; refused with a pose, a held servo or a slot that cannot be undone', async () => {
        const { fc, env, manualMode, saveToEeprom } = rig();
        await manualMode.want('servoWizard', true);
        await saveToEeprom();
        assert.deepEqual(fc.log.slice(1), ['slot off, recorded 1', 'saved [0,2,0,0]', 'slot on, recorded 1']);
        env.W.pose = { posed: true };
        await assert.rejects(saveToEeprom(), /servoWizardHeldNoSave/);
        env.W.pose = null;
        env.updateRecovery((r) => ({ ...r, servos: { 0: orig } }));
        await assert.rejects(saveToEeprom(), /servoWizardHeldNoSave/);
        const lost = rig({ record: { slot: 1, slotBefore: UNUSED }, slot: MANUAL });
        lost.fc.answers = false;
        await assert.rejects(lost.saveToEeprom(), /No answer/);
        for (const log of [fc.log, lost.fc.log]) assert.equal(log.filter((x) => x.startsWith('saved')).length, log === fc.log ? 1 : 0);
    });

    test('the answer to setting it was lost: read back, still there it is ours and goes, else only its record goes', async () => {
        for (const slot of [MANUAL, UNUSED]) {
            const { fc, manualMode, recorded } = rig({ record: { slot: 1, slotBefore: UNUSED }, slot });
            await manualMode.sync();
            assert.deepEqual(fc.log, slot === MANUAL ? ['slot off, recorded 1'] : []);
            assert.equal(recorded(), null);
        }
    });

    test('recovery of an interrupted session: first in the chain, also after a new tab load; without an answer the record stays', async () => {
        const { fc, env, manualMode, servoHoldRecovery, recorded } = rig({ record: { slot: 1, slotBefore: UNUSED, servos: { 0: orig } }, slot: MANUAL, servo: held });
        fc.answers = false;
        assert.equal(await servoHoldRecovery(), false);
        assert.equal(env.recoveryError, 'No answer');
        assert.ok(recorded().servos[0]);
        fc.answers = true;
        const recovery = servoHoldRecovery();
        manualMode.reset();
        const wanted = manualMode.want('servoWizard', true);
        assert.equal(await recovery, true);
        assert.deepEqual(fc.servo, orig);
        await wanted;
        assert.deepEqual(fc.log.filter((x) => x.startsWith('slot')), ['slot off, recorded 1', 'slot on, recorded 1']);
    });

    test('a slot or servo on the FC holds the connection, also one that is only recorded', () => {
        const holds = (change, manualMode = { slot: null }) => {
            const { env } = rig({ record: change });
            return wizardOf(Object.assign(env, { manualMode, leavePlan: U.leavePlan, leaveState: () => ({ applied: false }) })).holdsConnection();
        };
        assert.equal(holds(null), false);
        assert.equal(holds(null, { slot: { index: 1 } }), true);
        assert.equal(holds({ slot: 0 }), true);
        assert.equal(holds({ slot: null, servos: { 3: orig } }), true);
    });
});

test('provisional mixer: the motor slots are in the run record before they are written, all of it before the save', async () => {
    const log = [];
    const W = { motorSlots: 0, safety: {}, gen: { servoCount: 1 } };
    const step = (name) => async () => { log.push(name); };
    const env = { W, fcIo: { isArmed: async () => false }, requireRunProfile: async () => {}, requireMotorRules() {}, provisionalReady: () => true, outputWanted: () => false, motorPlanFor: () => ({ write: true, slots: 2 }),
        saveRun: () => log.push(`run record, ${W.motorSlots} motor slots`), setMixerConfigForBuild() {}, provisionalMixer: () => [], putServoRules() {}, saveMixerConfig: step('mixer settings'), motorPlanWrites: () => [],
        writeMotorRules: step('motor rules'), sendServoRules: step('servo rules'), requirePlanned: step('read back'), saveToEeprom: step('saved'), readUptime: async () => 5, rebootFc: () => log.push('reboot'),
        restoreBackupToFc: step('restored') };
    env.markBoot = cutLoose(tab, 'async function markBoot(', env);
    await actionsOf(env)['write-provisional']();
    assert.deepEqual(log, ['run record, 2 motor slots', 'mixer settings', 'motor rules', 'servo rules', 'read back', 'saved', 'run record, 2 motor slots', 'reboot']);
});

describe('"Apply"', () => {
    test('servos let go, final configs, saved, recorded; then the flight values, whose failure is only told', async () => {
        const gen = G.generate({ ailerons: 1, tail: 'conventional', drive: 'nose', gear: true });
        const W = { page: 'apply', gen, build: gen.build, checks: { rollRight: true }, lc: { all: [] }, mixer: { rules: [{ target: 1, input: 0, rate: 100 }], servos: [] },
            assignment: [{ surface: 'aileron1L' }, null, { surface: 'elevator' }] };
        const log = [];
        const step = (name) => async () => { log.push(name); };
        let result;
        const rg = G.skipElements(gen, ['gear']);
        const env = { ...G, W, t, refusePlanErrors() {}, requireRunProfile: async () => {}, freeServosDisarmed: step('servos free'), stopWatchdog() {}, writeRunServoConfigs: step('servo configs'), setMixerConfigForBuild() {},
            saveMixerConfig: step('mixer settings'), requirePlanned: step('read back'), saveToEeprom: step('saved'), FIRST_SERVO: 1, runChecks: () => [{ id: 'rollRight' }, { id: 'gear' }], savedEntry: () => null,
            endpointMemory: () => ({}), runGen: () => rg, saveBuild: (build, r) => { result = r; log.push(`applied ${W.applied}`); }, clearRun: () => log.push('run over'), tuningKind: () => 'tail',
            applyTuning: async () => { throw new Error('refused'); }, logError() {}, errorText: (e) => e.message, GUI: { log: (x) => log.push(x) }, rebootFc: () => log.push('reboot') };
        env.runApplied = cutLoose(tab, 'function runApplied(', env);
        await actionsOf(env).apply();
        assert.deepEqual(log, ['servos free', 'servo configs', 'mixer settings', 'read back', 'saved', 'applied true', 'run over', 'fixedWingTuningFailed', 'reboot']);
        // the skipped gear has no servo and no channel in the radio plan, the next run offers it again
        assert.deepEqual([result.servos, result.skipped, result.radio], [{ aileron1L: 1, elevator: 3 }, ['gear'], { channels: [], checked: ['rollRight'] }]);
    });

    test('flight values: nothing held, without the status poll, every switch answered, saved last; not while armed', async () => {
        const log = [];
        const around = (name) => async (fn) => { log.push(name); await fn(); log.push(`${name} over`); };
        const env = { t, manualMode: { without: around('slot out') }, withPollPaused: around('no poll'), fcIo: { isArmed: async () => false }, FC: { CONFIG: { profile: 2 } }, GUI: { log() {} }, tuningLog: () => [],
            MSPCodes: { MSP_SELECT_SETTING: 'switch', MSP_EEPROM_WRITE: 'save' }, mspCall: async (code, data = '') => { log.push(`${code}${data}`); },
            applyFixedWingTuning: async (io, kind) => { await io.selectProfile(1); log.push(`${kind} from ${io.currentProfile}`); } };
        const applyTuning = cutLoose(tab, 'function applyTuning(', env);
        await applyTuning('tail');
        assert.deepEqual(log, ['slot out', 'no poll', 'switch1', 'tail from 2', 'save', 'no poll over', 'slot out over']);
        log.length = 0;
        env.fcIo.isArmed = async () => true;
        await assert.rejects(applyTuning('tail'), /servoWizardArmed/);
        assert.deepEqual(log, ['slot out', 'no poll']);
    });
});

describe('Throws Wizard', () => {
    test('a save: the changed slots only, read back, the unsaved record dropped right before the one EEPROM write', async () => {
        const cfg = { min: 1000, max: 2000, middle: 1520, rate: 100 };
        const rule = { slot: 1, target: 2, input: 12, rate: 40, speed: 0, condition: 3, loaded: 50 };
        const save = async (answered) => {
            const log = [];
            const profiles = { profile: 0, own: { servoRules: [{}, { ...rule }] } };
            const wizard = wizardOf({ t, sameServoConfig, profileChanges: () => [], holdSaves() {}, releaseSaves() {}, readBeforeThrows: async () => profiles, readBesidePage: async () => profiles,
                fcIo: { isArmed: async () => false, writeServoConfig: async (i) => { log.push(`servo ${i}`); }, readServoConfig: async () => [{}, answered], readServoRules: async () => [{}, rule] },
                writeServoRule: async (slot) => { log.push(`rule ${slot}`); }, saveToEeprom: async () => { log.push('saved'); }, restoreDeflectionBackup: async () => { log.push('taken back'); return null; }, rememberThrows() {} });
            await wizard.writeDeflections([{ index: 1, ...cfg }], {}, [rule], {}, () => log.push('record dropped')).catch((e) => log.push(e.message));
            return log;
        };
        assert.deepEqual(await save(cfg), ['servo 1', 'rule 1', 'record dropped', 'saved']);
        assert.deepEqual(await save({ ...cfg, middle: 1500 }), ['servo 1', 'rule 1', 'taken back', 'servoDeflectionsMismatch']);
    });

    test('its source: the wizard build while the FC has its rules and the run named the servos', () => {
        const source = (result, preview) => {
            const wizard = wizardOf({ savedEntry: () => ({ result }) });
            wizard.previewBuild = () => preview;
            return wizard.deflectionSource();
        };
        const preview = { build: {}, labels: {} };
        assert.deepEqual(source({ servos: { rudder: 4 }, lcRules: { butterfly: 2 } }, preview), { ...preview, servos: { rudder: 4 }, lcRules: { butterfly: 2 } });
        assert.equal(source({ servos: { rudder: 4 } }, null), null);
        assert.equal(source({}, preview), null);
    });

    test('leaving the tab: a save ends first, a slow release that fails falls back to the original configs, then the callback', async () => {
        const leave = async (releaseNow) => {
            const log = [];
            const D = { shown: false, holder: {}, saving: settled().then(() => { log.push('save over'); throw new Error('save'); }) };
            const holder = { cancel() {}, release: async (restore) => { log.push(`release ${restore}`); throw new Error('slow'); }, releaseNow: async () => { log.push('at once'); releaseNow(); } };
            await new Promise((done) => cutLoose(throws, 'const servoDeflections = {', { D, t, holder: () => holder, isHeld: () => false, stopWatchdog() {}, errorText: (e) => e.message, GUI: { log: (x) => log.push(x) } }, '\n};').cleanup(done));
            return log;
        };
        assert.deepEqual(await leave(() => {}), ['save over', 'release true', 'at once']);
        assert.deepEqual(await leave(() => { throw new Error('lost'); }), ['save over', 'release true', 'at once', 'servoDeflectionsReleaseFailed']);
    });

    test('held servos and a running save hold the connection; "back" does nothing while it saves', async () => {
        const D = { working: false };
        let isHeld = false;
        const page = cutLoose(throws, 'const servoDeflections = {', { D, isHeld: () => isHeld }, '\n};');
        assert.equal(page.holdsConnection(), false);
        isHeld = true;
        assert.equal(page.holdsConnection(), true);
        isHeld = false;
        D.working = true;
        assert.equal(page.holdsConnection(), true);
        await cutLoose(throws, 'async function leave(', { D })(); // nothing else given: it would throw
    });
});

test('error on the page: the inserted text is escaped once, in both wizards', async () => {
    const localization = read('js/localization.js');
    // the configurator's own translation, with its escaping of the inserted values
    await i18next.init({ lng: 'en', defaultNS: 'messages', resources: { en: { messages: {
        servoWizardErrorGeneric: 'Error: {{1}}', servoWizardProblem_CHANNEL_ARMS: 'Arms: {{3}}', servoDeflectionsReleaseFailed: 'Not released ({{1}})' } } } });
    const t = cut(localization.replace('i18n.getMessage = ', 'const getMessage = '), 'const getMessage = ', { i18next }, '\n};');
    const env = { t, esc: escapeXml, W: {}, D: {}, logError() {}, setBusy() {}, render() {} };
    const e = new Error('Try "Abort and restore" <b>');
    const html = 'Try &quot;Abort and restore&quot; &lt;b&gt;';
    env.errorText = cut(tab, 'const errorText = ', env, ';\n');

    env.errorP = cut(tab, 'const errorP = ', env, ';\n');
    await cut(tab, 'async function guarded(', env)(() => { throw e; });
    const errorHtml = cut(tab, 'const errorHtml = ', env, ';\n');
    assert.equal(errorHtml(), `<p class="servo-wizard-error">Error: ${html}</p>`);

    // a problem of the plan: the text of an error on one way to the page, there directly on the other
    env.plain = cut(tab, 'const plain = ', env, ';\n');
    env.functionName = String;
    env.problemSubject = () => undefined;
    const problemText = cut(tab, 'function problemText(', env);
    const problem = { code: 'CHANNEL_ARMS', functions: ['Mast / EDF', '"Hook" <b>'] };
    const names = 'Arms: Mast &#x2F; EDF, &quot;Hook&quot; &lt;b&gt;';
    assert.equal(problemText(problem), names);
    await cut(tab, 'async function guarded(', env)(() => { throw new Error(problemText(problem, env.plain)); });
    assert.equal(errorHtml(), `<p class="servo-wizard-error">Error: ${names}</p>`);

    cut(throws, 'function releaseFailed(', env)(e);
    assert.equal(cut(throws, 'const errorHtml = ', env, ';\n')(), `<p class="servo-wizard-error">Not released (${html})</p>`);
});

test('a new step or message comes into view once, the page then stays where the user scrolls it', () => {
    const scrollToNew = cut(tab, 'function scrollToNew(', {});
    const seen = [];
    const part = (name) => ({ scrollIntoView: (o) => seen.push([name, o.block]) });
    const element = (name, title = null) => ({ ...part(name), querySelector: () => title });
    const page = {};
    scrollToNew(page, 'check', element('check', part('title')));
    scrollToNew(page, 'check', element('check drawn again'));
    scrollToNew(page, 'check, error', element('error'));
    scrollToNew(page, 'nothing to show', undefined);
    assert.deepEqual(seen, [['check', 'nearest'], ['title', 'nearest'], ['error', 'nearest']]);
});

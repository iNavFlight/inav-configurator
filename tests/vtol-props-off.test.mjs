#!/usr/bin/env node
/**
 * VTOL wizard: propellers off before every reboot with the provisional mixer, and before the reboot
 * of "Abort and restore" once a motor output can become a servo output. The firmware gives the
 * outputs at boot only (pwm_mapping.c pwmMotorAndServoInit), counting the motor slots of both
 * profiles up to the first one empty in both (mixer.c computeMotorCount).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cutLoose, read } from './helpers/cut.mjs';
import { startBuild, provisionalMixer, motorOutputCount } from '../js/servoWizardGenerator.js';
import { freesMotorOutputs, motorSlotGap } from '../js/servoWizardSession.js';
import { generateBuild, vtolProfiles } from '../js/vtolBuild.js';

const wizard = read('tabs/servoWizard.js');
const page = read('tabs/servoWizardVtol.js');
const PRESET_OF = { tiltY3: 38, tiltQuad: 39 };
const SLOTS = 8;
const m = (throttle, roll = 0, pitch = 0, yaw = 0) => ({ throttle, roll, pitch, yaw });
const slots = (rules) => [...rules, ...Array(SLOTS - rules.length).fill(m(0))];
const QUAD = slots([m(1, -1, 1, -1), m(1, -1, -1, 1), m(1, 1, 1, 1), m(1, 1, -1, -1)]);
const TRI = slots([m(1, -1, 0.67), m(1, 1, 0.67), m(1, 0, -1.33)]);
const EMPTY = slots([]);
// what the FC drives since the last boot: motors first, then servos
const booted = (motors) => [...Array.from({ length: motors }, (_, i) => `Motor ${i + 1}`), ...Array.from({ length: SLOTS - motors }, (_, i) => `Servo ${i + 1}`)];
const name = (start) => start.match(/(?:function|const) (\w+)/)[1];

// layout: the build; fc: [own, other] motor slots as read; motors: motor outputs since the boot
function run({ layout, fc, motors, backup = null, saved = false, resumed = false, at = 'build' }) {
    const W = { page: at, safety: { prop: true }, resumed, provisionalSaved: saved, backup, outputsReported: true, stopped: false,
        gen: generateBuild(startBuild(null, PRESET_OF[layout])), ownMotorRules: fc[0], otherMotorRules: fc[1], vtol: { holder: { held: false } } };
    const log = [];
    const env = {
        W, t: (k, a = []) => `[${[k, ...a].join('|')}]`, plain: (k, a) => `[${[k, ...a].join('|')}]`, isVtol: () => true, outputWanted: () => false,
        FC: { CONFIG: { mixer_profile: 0 }, motorsUseTimers: () => true, OUTPUT_MAPPING: { getOutputCount: () => SLOTS, getOutputTableDirect: () => booted(motors) } },
        freesMotorOutputs, motorOutputCount, motorSlotGap, provisionalMixer, vtolProfiles, profileName: (i) => `P${i}`,
        warningP: (x) => `<warn>${x}</warn>`, toggleRow: (attr, key, on) => `<toggle ${on}>`, button: (a, l, c, off) => `<${a}${off ? ' off' : ''}>`,
        abortButton: () => '<abort>', cliBlock: () => '', startBuildRun: () => {}, saveRun: () => {},
        // the check for profiles the Throws Wizard left mixed: servo-wizard-profile-switch.test.mjs
        readUptime: async () => 1, writing: (fn) => fn(), refuseMixedThrows: async () => {}, logError: () => {}, startWatchdog: () => {},
        endSession: async () => {}, freeServosDisarmed: async () => {}, restoreServos: async () => log.push('tilt servos free'), vtolTask: (fn) => fn({}), reasonText: (e) => e.message,
        restoreVtol: async () => log.push('restored'), writeProvisionalVtol: async () => log.push('written'), markBoot: async () => {},
        endRun: () => log.push('ended'), hideView: () => {}, GUI: { log: () => {} }, rebootFc: () => log.push('reboot'),
        dialog: { alert: async (text) => log.push(text) }, lostMotorsNote: () => '', motorPlanFor: () => ({ write: false }),
    };
    for (const s of ['function motorPads(', 'function motorsFreed(', 'function rebootHtml(', 'function abortFrees(', 'function toReboot(']) env[name(s)] = cutLoose(wizard, s, env);
    for (const s of ['const motorCount = ', 'const abortAsks = ', 'const freedText = ', 'const rebootFrees = ', 'const rebootAsks = ', 'const provisionalReady = ', 'const propRow = ']) env[name(s)] = cutLoose(wizard, s, env, ';\n');
    for (const s of ['function provisionalProfiles(', 'function vtolRebootFrees(', 'function vtolAbortFrees(', 'function slotGaps(', 'async function abort(', 'async function writeProvisional(', 'async function writeFailed(']) env[name(s)] = cutLoose(page, s, env);
    for (const s of ['const outputsOf = ', 'const backupOutputs = ', 'const provisionalOutputs = ']) env[name(s)] = cutLoose(page, s, env, ';\n');
    env.VTOL_ACTIONS = cutLoose(page, 'const VTOL_ACTIONS = ', env, '\n};');
    const reboot = () => env.rebootHtml('intro', []);
    return { W, log, env, reboot };
}

const ASK = '[servoWizardVtolPropsReboot]';
const pads = (list) => `[servoWizardMotorOutputsFreedPads|${list}]`;
const GENERAL = '[servoWizardMotorOutputsFreed]';
const backupOf = (own, other) => ({ servoConfig: [], profiles: [{ motorRules: own }, { motorRules: other }] });

describe('the reboot with the provisional mixer', () => {
    test('quad to tilt rotor with three motors (preset 38): asked, the fourth motor output named, a tick from before does not count', async () => {
        const { W, log, env, reboot } = run({ layout: 'tiltY3', fc: [QUAD, EMPTY], motors: 4, at: 'build' });
        await env.VTOL_ACTIONS['build-next']();
        assert.deepEqual([W.page, W.safety.prop], ['reboot', false]);
        const html = reboot();
        assert.ok(html.includes(ASK) && html.includes(pads('S4')) && html.includes('<toggle false>'), html);
        assert.ok(html.includes('<write-provisional off>'), html);
        await assert.rejects(env.writeProvisional(), /servoWizardVtolPropsReboot/);
        assert.deepEqual(log, [], 'nothing written');
        W.safety.prop = true;
        await env.writeProvisional();
        assert.deepEqual(log, ['written', 'reboot']);
    });

    test('the same number of motors: asked all the same, no output named', () => {
        const { W, env, reboot } = run({ layout: 'tiltQuad', fc: [QUAD, EMPTY], motors: 4 });
        env.toReboot();
        const html = reboot();
        assert.ok(html.includes(ASK) && html.includes('<toggle false>') && !html.includes('FreedPads') && !html.includes(GENERAL), html);
        assert.equal(env.provisionalReady(), false);
        W.safety.prop = true;
        assert.equal(env.provisionalReady(), true);
    });

    test('a run continued after a restart: the provisional mixer on the FC, the backup had more motors', () => {
        const [air, hover] = vtolProfiles(generateBuild(startBuild(null, 38)), [[], []]).map((p) => slots(p.motorRules));
        const { env, reboot } = run({ layout: 'tiltY3', fc: [air, hover], motors: 3, backup: backupOf(QUAD, EMPTY), saved: true, resumed: true });
        env.toReboot();
        const html = reboot();
        // booted with three motors: which output the fourth one was is not known any more
        assert.ok(html.includes(ASK) && html.includes(GENERAL) && html.includes('<toggle false>'), html);
    });
});

describe('"Abort and restore"', () => {
    const provisional = (layout) => vtolProfiles(generateBuild(startBuild(null, PRESET_OF[layout])), [[], []]).map((p) => slots(p.motorRules));

    test('back to the quad from preset 38: no motor output becomes a servo, restored at once', async () => {
        const { W, log, env } = run({ layout: 'tiltY3', fc: provisional('tiltY3'), motors: 3, backup: backupOf(QUAD, EMPTY), saved: true, at: 'tilt' });
        assert.equal(env.abortFrees(), null);
        await env.abort();
        assert.deepEqual(log, ['tilt servos free', 'restored', 'ended', 'reboot']);
        assert.equal(W.stopped, false);
    });

    test('back to three motors from a tilt rotor with four: the tilt servos go first, then the question; its own tick only', async () => {
        const { W, log, env } = run({ layout: 'tiltQuad', fc: provisional('tiltQuad'), motors: 4, backup: backupOf(TRI, EMPTY), saved: true, at: 'tilt' });
        assert.deepEqual(env.abortFrees(), { pads: ['S4'] });
        // ticked on another page: asked anew
        await env.abort();
        assert.deepEqual([log, W.page, W.stopped, W.safety.prop], [['tilt servos free'], 'interrupted', 'servoWizardStopped', false]);
        await assert.rejects(env.abort(), (e) => e.message === pads('S4'));
        assert.deepEqual(log, ['tilt servos free', 'tilt servos free'], 'nothing restored without the tick');
        W.safety.prop = true;
        await env.abort();
        assert.deepEqual(log.slice(2), ['tilt servos free', 'restored', 'ended', 'reboot']);
    });

    test('a stop that fails once: the tick from the page before still does not count', async () => {
        const { W, log, env } = run({ layout: 'tiltQuad', fc: provisional('tiltQuad'), motors: 4, backup: backupOf(TRI, EMPTY), saved: true, at: 'tilt' });
        let fail = true;
        env.restoreServos = async () => { log.push('tilt servos free'); if (fail) throw new Error('no answer'); };
        await assert.rejects(env.abort(), /no answer/);
        assert.deepEqual([W.page, W.safety.prop], ['interrupted', false]);
        fail = false;
        await assert.rejects(env.abort(), (e) => e.message === pads('S4'));
        assert.ok(!log.includes('restored'));
    });

    test('a write that failed and was restored: a reboot back that takes a motor from an output waits for the page\'s own tick', async () => {
        const { W, log, env } = run({ layout: 'tiltQuad', fc: provisional('tiltQuad'), motors: 4, backup: backupOf(TRI, EMPTY), saved: true, at: 'apply' });
        await assert.rejects(env.writeFailed(Object.assign(new Error('x'), { restored: true })), { message: 'x' });
        // the page of "Abort and restore"; the run stays for the next connection
        assert.deepEqual([W.page, W.stopped, W.safety.prop, log], ['interrupted', 'servoWizardStoppedSaved', false, []]);
        await assert.rejects(env.abort(), (e) => e.message === pads('S4'));
        assert.equal(W.stopped, 'servoWizardStoppedSaved', 'its mixer is saved, only the reboot is missing');
        W.safety.prop = true;
        await env.abort();
        assert.deepEqual(log.slice(-3), ['restored', 'ended', 'reboot']);
    });

    test('a first write that failed and was restored: the FC never booted with the build\'s motors, nothing to say', async () => {
        const { log, env } = run({ layout: 'tiltQuad', fc: [TRI, EMPTY], motors: 3, backup: backupOf(TRI, EMPTY), saved: true, at: 'reboot' });
        await env.writeFailed(Object.assign(new Error('x'), { restored: true }));
        assert.deepEqual(log, ['ended', '[servoWizardVtolNotWritten|x]', 'reboot']);
        // failed before its backup of the profiles: nothing written, nothing to say
        const early = run({ layout: 'tiltQuad', fc: [TRI, EMPTY], motors: 4, backup: { servoConfig: [] }, at: 'reboot' });
        await early.env.writeFailed(Object.assign(new Error('x'), { restored: true }));
        assert.deepEqual(early.log, ['ended', '[servoWizardVtolNotWritten|x]', 'reboot']);
    });

    test('a backup that does not tell its motors: asked', () => {
        const { env } = run({ layout: 'tiltQuad', fc: provisional('tiltQuad'), motors: 4, backup: { servoConfig: [] }, saved: true, at: 'tilt' });
        assert.deepEqual(env.abortFrees(), { pads: [] });
    });

    test('before the provisional mixer may be saved: nothing to ask, the FC boots with its own outputs', () => {
        const { env } = run({ layout: 'tiltQuad', fc: [TRI, EMPTY], motors: 3, at: 'build' });
        assert.equal(env.abortFrees(), null);
    });
});

describe('gaps in the motor slots', () => {
    test('refused in either profile, named by profile; -1 placeholders are used slots', () => {
        const gaps = (own, other, active = 0) => {
            const { env } = run({ layout: 'tiltY3', fc: [own, other], motors: 0 });
            env.FC.CONFIG.mixer_profile = active;
            return env.slotGaps().map((p) => p.text);
        };
        const gap = slots([m(1), m(0), m(1)]);
        assert.deepEqual(gaps(gap, EMPTY), ['P0: [servoWizardProblem_MOTOR_SLOT_GAP|1|2]']);
        assert.deepEqual(gaps(EMPTY, gap), ['P1: [servoWizardProblem_MOTOR_SLOT_GAP|1|2]']);
        assert.deepEqual(gaps(EMPTY, gap, 1), ['P0: [servoWizardProblem_MOTOR_SLOT_GAP|1|2]'], 'hover active: the other one is the airplane profile');
        assert.deepEqual(gaps(slots([m(-1), m(-1), m(1)]), QUAD), []);
    });
});

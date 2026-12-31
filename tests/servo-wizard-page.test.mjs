#!/usr/bin/env node
/**
 * Servo wizard page (W4b): pure helpers of js/servoWizardUi.js.
 * Expected CLI lines are written by hand from the INAV CLI formats
 * (inav maintenance-10.x, src/main/fc/cli.c):
 *   smix  "smix %d %d %d %d %d %d"            printServoMix, :2365; parser cliServoMix :2426-2446
 *   servo "servo %u %d %d %d %d"              printServo, :2265;    parser cliServo :2333-2353
 *   logic "logic %d %d %d %d %d %d %d %d %d"  printLogic, :2464;    parser processCliLogic :2523-2560
 *   set   "set %s = "                          :564;                 parser cliSet :4033
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import i18next from 'i18next';
import { cut, read } from './helpers/cut.mjs';
import * as U from '../js/servoWizardUi.js';
import * as G from '../js/servoWizardGenerator.js';

// The CLI's own argument checks, copied from cli.c (not from the code under test)
const MAX_SERVO_RULES = 36;          // servos.h:150
const MAX_SUPPORTED_SERVOS = 18;     // servos.h:23
const MAX_LOGIC_CONDITIONS = 64;     // logic_condition.h:29
const ints = (line, word, n) => {
    const parts = line.split(' ');
    assert.equal(parts[0], word, line);
    assert.equal(parts.length, n + 1, `${line}: ${n} arguments`);
    return parts.slice(1).map((p) => {
        assert.match(p, /^-?\d+$/, line);
        return Number(p);
    });
};
function cliAcceptsSmix(line) {
    if (line === 'smix reset') return;
    const [i, target, input, rate, speed, cond] = ints(line, 'smix', 6);
    assert.ok(i >= 0 && i < MAX_SERVO_RULES, line);
    assert.ok(target >= 0 && target < MAX_SUPPORTED_SERVOS, line);
    assert.ok(input >= 0, line);
    assert.ok(rate >= -1000 && rate <= 1000 && rate !== 0, line); // rate 0 would end the list (cli.c:2368)
    assert.ok(speed >= 0 && speed <= 255, line);
    assert.ok(cond >= -1 && cond < MAX_LOGIC_CONDITIONS, line);
}
function cliAcceptsServo(line) {
    const [i, min, max, middle, rate] = ints(line, 'servo', 5);
    assert.ok(i >= 0 && i < MAX_SUPPORTED_SERVOS, line);
    assert.ok(min >= 500 && max <= 2500 && min <= max, line);     // SERVO_OUTPUT_MIN/MAX
    assert.ok(middle >= min && middle <= max, line);
    assert.ok(rate >= -125 && rate <= 125, line);
}
function cliAcceptsLogic(line) {
    const [i, en, act, op, aT, aV, bT, bV, flags] = ints(line, 'logic', 9);
    assert.ok(i >= 0 && i < MAX_LOGIC_CONDITIONS, line);
    assert.ok(en === 0 || en === 1, line);
    assert.ok(act >= -1 && act < MAX_LOGIC_CONDITIONS, line);
    assert.ok(op >= 0 && aT >= 0 && bT >= 0, line);
    assert.ok(Math.abs(aV) <= 1000000 && Math.abs(bV) <= 1000000, line);
    assert.ok(flags >= 0 && flags <= 255, line);
}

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

    test('every line of a full build passes the CLI parser checks', () => {
        const build = { ailerons: 2, flaps: 1, butterfly: true, spoilers: 'wing', tail: 'vtail', drive: 'mast', motorLock: true,
            gear: true, gimbal: { axes: 2, source: 'rc' } };
        const g = G.generate(build);
        const assignment = g.surfaces.map((s, i) => ({ surface: s.id, measured: i % 2 ? -1 : 1 }));
        const empty = Array.from({ length: 64 }, () => ({ ...G.EMPTY_LOGIC_CONDITION }));
        const lc = G.planLogicConditions(build, empty, null);
        const m = G.buildMixer(g, assignment, { conditions: lc.ruleConditions });
        assert.equal(m.problems.length, 0);
        const lines = [...U.smixLines(m.rules), ...U.servoLines(m.servos), ...U.logicLines(lc.conditions)];
        assert.equal(lines.filter((l) => l.startsWith('smix ') && l !== 'smix reset').length, g.ruleCount);
        // motor lock 4, roles 4 (camber speed / thermal / neutral, butterfly), helpers 4 (butterfly before camber),
        // failsafe gate 1, spoilers in at failsafe 2
        assert.equal(lines.filter((l) => l.startsWith('logic ')).length, 15);
        // the flap roll rules (2 flaps) carry the neutral condition as the last smix field
        assert.equal(lines.filter((l) => l.startsWith('smix ') && l.endsWith(` ${lc.ruleConditions.camberMid}`)).length, 2);
        lines.filter((l) => l.startsWith('smix')).forEach(cliAcceptsSmix);
        lines.filter((l) => l.startsWith('servo ')).forEach(cliAcceptsServo);
        lines.filter((l) => l.startsWith('logic ')).forEach(cliAcceptsLogic);
    });

    test('motor lock as CLI: the four conditions of the generator comment', () => {
        const empty = Array.from({ length: 64 }, () => ({ ...G.EMPTY_LOGIC_CONDITION }));
        const build = { ailerons: 1, drive: 'mast', motorLock: true, channels: { mast: 9 } };
        const lines = U.logicLines(G.wizardLogicConditions(build, empty).conditions);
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
        assert.deepEqual(U.surfaceLabels(surfaces, undefined), { a: null, b: null, c: null });
    });

    test('control check: expected direction scaled, surfaces at rest at 0', () => {
        assert.deepEqual(U.checkDeflections(surfaces, { a: 1, b: -1 }, 0.7), { a: 0.7, b: -0.7, c: 0 });
        assert.deepEqual(U.checkDeflections(surfaces, undefined), { a: 0, b: 0, c: 0 });
    });

    test('problem surfaces once each, problems without a surface skipped', () => {
        assert.deepEqual(U.problemSurfaces([{ surface: 'a' }, { surface: 'a', code: 'X' }, { position: 2 }, { surface: 'c' }]), ['a', 'c']);
        assert.deepEqual(U.problemSurfaces(undefined), []);
    });
});

describe('leaving the page', () => {
    test('nothing in RAM: no hold, nothing to restore', () => {
        assert.deepEqual(U.leavePlan({ busy: false, applied: false, sessionActive: false, ramDirty: false }),
            { hold: false, restoreSession: false, restoreBackup: false });
    });

    test('driving state: hold and restore the session', () => {
        assert.deepEqual(U.leavePlan({ busy: false, applied: false, sessionActive: true, ramDirty: false }),
            { hold: true, restoreSession: true, restoreBackup: false });
    });

    test('final mixer in RAM: hold and restore the backup', () => {
        assert.deepEqual(U.leavePlan({ busy: false, applied: false, sessionActive: false, ramDirty: true }),
            { hold: true, restoreSession: false, restoreBackup: true });
    });

    test('an action still talking to the FC: hold (its writes may follow), restore decided afterwards', () => {
        assert.deepEqual(U.leavePlan({ busy: true, applied: false, sessionActive: false, ramDirty: false }),
            { hold: true, restoreSession: false, restoreBackup: false });
    });

    test('applied: nothing to undo', () => {
        assert.deepEqual(U.leavePlan({ busy: false, applied: true, sessionActive: true, ramDirty: true }),
            { hold: false, restoreSession: false, restoreBackup: false });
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
        assert.equal(await U.leaveSequence(deps), 'restored');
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
        assert.equal(await U.leaveSequence(deps), 'failed');
        assert.deepEqual(log, ['begin', 'idle', 'undo', 'error:No answer', 'end', 'done']);
    });

    test('restore that never answers: given up after the timeout, unlocked, done', async () => {
        const { log, deps } = recorder({ timeoutMs: 20, undo: () => new Promise(() => {}) });
        assert.equal(await U.leaveSequence(deps), 'failed');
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

describe('wiring of the disconnect and the mixer tab', () => {
    const backend = readFileSync(new URL('../js/serial_backend.js', import.meta.url), 'utf8');
    const mixer = readFileSync(new URL('../tabs/mixer.js', import.meta.url), 'utf8');

    test('disconnect waits for the cleanup while the active tab holds the connection', () => {
        assert.match(backend, /GUI\.active_tab\.holdsConnection\(\)/);
        assert.match(backend, /if \(CONFIGURATOR\.cliActive \|\| tabHoldsConnection\) \{\s*GUI\.tab_switch_cleanup\(finishDisconnect\);/);
    });

    test('a write the FC answered as error does not count as done: profile switch of the tuning, craft name of the defaults dialog', () => {
        assert.match(mixer, /MSP\.promise\(MSPCodes\.MSP_SELECT_SETTING, \[i\]\)\.then\(\(r\) => r !== false && !r\.error\)/);
        const dialog = readFileSync(new URL('../js/defaults_dialog.js', import.meta.url), 'utf8');
        assert.match(dialog, /MSP\.promise\(MSPCodes\.MSP_SET_NAME, craftNamePayload\(name\)\)\.then\(\(r\) => r !== false && !r\.error, \(\) => false\)/);
    });

    test('mixer tab: holdsConnection from the wizard and the deflections page, callback only after both cleanups', () => {
        assert.match(mixer, /mixerTab\.holdsConnection = \(\) => servoWizard\.holdsConnection\(\) \|\| servoDeflections\.holdsConnection\(\);/);
        assert.match(mixer, /servoDeflections\.cleanup\(\(\) => servoWizard\.cleanup\(function \(\) \{[\s\S]*?if \(callback\) callback\(\);\s*\}\)\);/);
    });

    test('the motor wizard image stays in the mixer tab', () => {
        const html = readFileSync(new URL('../tabs/mixer.html', import.meta.url), 'utf8');
        assert.match(html, /id="motor-mixer-preview-img"/);
        assert.doesNotMatch(html, /servoWizardContent/);
    });
});

describe('reboot and hidden view (SITL findings)', () => {
    const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
    const fn = (name) => tab.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0];

    test('a reboot asked for inside an action waits until the action is over', () => {
        // Otherwise the tab cleanup of the reboot sees the action as busy and logs a restore that never happens
        // and the MANUAL slot goes off the FC before it reboots
        assert.match(fn('rebootFc'), /if \(W\.working\) \{\s*W\.rebootDue = true;\s*return;\s*\}\s*manualMode\.want\('servoWizard', false\)\.catch\(logError\)\.finally\(\(\) => W\.ctx\.reboot\(\)\);/);
        const guarded = fn('guarded');
        const finallyPart = guarded.slice(guarded.indexOf('finally'));
        assert.ok(finallyPart.indexOf('W.working = false') < finallyPart.indexOf('rebootFc()'), 'reboot after working is cleared');
        assert.ok(finallyPart.indexOf('setBusy(false)') < finallyPart.indexOf('rebootFc()'), 'reboot after busy is cleared');
        assert.match(finallyPart, /if \(W\.rebootDue\) \{\s*W\.rebootDue = false;\s*rebootFc\(\);/);
    });

    test('hiding the view clears its working state (render skips a hidden view)', () => {
        assert.match(fn('hideView'), /\.addClass\('is-hidden'\)\.removeClass\('is-working'\)/);
    });
});

describe('SonarCloud findings on PR 2862', () => {
    const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
    const mixer = readFileSync(new URL('../tabs/mixer.js', import.meta.url), 'utf8');
    const backend = readFileSync(new URL('../js/serial_backend.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../tabs/mixer.html', import.meta.url), 'utf8');

    test('async calls that are not awaited end with .catch (S9383)', () => {
        // guarded, open, resume and leaveSequence as plain statements without await or .catch
        const floating = tab.split('\n').filter((l) =>
            /^\s*(if \(.*\)\s*|else\s+)?(guarded|open|servoWizard\.resume|leaveSequence)\(/.test(l)
            && !/\.catch\(|await /.test(l) && !/^\s*(async )?function /.test(l));
        // leaveSequence spans several lines; its closing line is checked below
        assert.deepEqual(floating.filter((l) => !/leaveSequence\(\{$/.test(l.trim())), []);
        assert.match(tab, /timeoutMs: LEAVE_TIMEOUT_MS,\n\s*\}\)\.catch\(logError\);/);
        assert.match(tab, /waitIdle\(MSP_TIMEOUT_MS \+ 500\)\.then\([\s\S]*?\}\)\.catch\(logError\);/);
        assert.match(mixer, /servoWizard\.resume\(\)\.catch\(/);
        assert.match(backend, /update\.firmwareVersion\(\);\n\s*\}\)\.catch\(/);
    });

    test('wizard anchors carry fallback text (S6827)', () => {
        for (const key of ['servoWizardOpen', 'servoWizardBackToMixer', 'servoWizardViewDefault', 'servoWizardViewTop', 'servoWizardViewRear']) {
            assert.doesNotMatch(html, new RegExp(`data-i18n="${key}"></a>`), key);
        }
    });
});

// Review findings on the Throws Wizard and the servo hold (UI flow, checked on the source)
describe('nothing held or half written reaches the EEPROM', () => {
    const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
    const throws = readFileSync(new URL('../tabs/servoDeflections.js', import.meta.url), 'utf8');
    const main = readFileSync(new URL('../js/configurator_main.js', import.meta.url), 'utf8');
    const backend = readFileSync(new URL('../js/serial_backend.js', import.meta.url), 'utf8');
    const block = (src, start) => {
        const i = src.indexOf(start);
        assert.ok(i >= 0, start);
        return src.slice(i, src.indexOf('\n    },\n', i) + 6);
    };
    const WRITE = '    async writeDeflections(servos, backup, rules = [], positions = {}, beforeSave = () => {}) {';

    test('every EEPROM write of the wizards runs through manualMode.without (slot out, nothing held)', () => {
        assert.match(tab, /function saveToEeprom\(\) \{\s*return manualMode\.without\(async \(\) => \{[^}]*await mspCall\(MSPCodes\.MSP_EEPROM_WRITE\);\s*\}\);\s*\}/);
        const without = block(tab, '    without(fn) {');
        assert.match(without, /W\.pose && W\.pose\.posed\) \|\| recordedServos\(\)\.length\) throw/);
        assert.match(without, /if \(recordedSlot\(\) !== null\) throw/);
        // the only direct EEPROM write is the one inside apply's without()
        assert.equal(tab.match(/MSPCodes\.MSP_EEPROM_WRITE/g).length, 2);
    });

    test('apply: pose released, final configs, mixer saved and the run applied first; then tuning with all profiles, a failure only logged', () => {
        const apply = block(tab, '    apply: async () => {');
        const order = ['await freeServosDisarmed()', 'await writeRunServoConfigs()', 'await saveMixerConfig()', 'await saveToEeprom()',
            'runApplied()', 'await applyTuning(kind)', "GUI.log(t('fixedWingTuningFailed'", 'rebootFc()'];
        let at = -1;
        for (const part of order) {
            const i = apply.indexOf(part);
            assert.ok(i > at, part);
            at = i;
        }
        assert.match(tab, /function runApplied\([^)]*\) \{[^\n]*\n    W\.applied = true;\n[\s\S]*?    clearRun\(\);\n/);
        assert.match(apply, /try \{\s*await applyTuning\(kind\);\s*\} catch \(e\) \{/);
        const tuning = tab.slice(tab.indexOf('function applyTuning(kind) {'), tab.indexOf('async function writeLogicConditionSlots'));
        assert.match(tuning, /return manualMode\.without\(\(\) => withPollPaused\(async \(\) => \{/);
        assert.match(tuning, /if \(await fcIo\.isArmed\(\)\) throw[\s\S]*?currentProfile: FC\.CONFIG\.profile,/);
        assert.match(tuning, /selectProfile: \(i\) => mspCall\(MSPCodes\.MSP_SELECT_SETTING, \[i\]\)/);
        assert.ok(tuning.indexOf('applyFixedWingTuning(') < tuning.indexOf('await mspCall(MSPCodes.MSP_EEPROM_WRITE)'));
    });

    test('MANUAL slot: recorded before it is set, ours until the removal was answered', () => {
        const set = block(tab, '    async set(on) {');
        assert.ok(set.indexOf('updateRecovery((r) => ({ ...r, slot: index, slotBefore: before }))') < set.indexOf('[index, BOX_MANUAL, 0, 0, MODE_STEPS_FULL]'));
        assert.match(set, /before\[3\]\]\);\s*this\.slot = null;\s*updateRecovery\(\(r\) => \(\{ \.\.\.r, slot: null, slotBefore: null \}\)\);/);
    });

    test('recovery on connecting (before any tab opens) and on every mixer tab load; wizards wait for it', () => {
        assert.match(backend, /checkHeldSaves\(\)\.then\(\(\) => defaultsDialog\.init\(\)\)\.then\(\(\) => servoHoldRecovery\(\)\)\.then\(/);
        assert.match(tab, /manualMode\.reset\(\);\s*W\.recovery = servoHoldRecovery\(\);/);
        assert.match(tab, /if \(!\(await W\.recovery\)\) throw new Error\(plain\('servoWizardRecoveryFailed'/);
        assert.match(throws, /await servoWizard\.fc\.recovered\(\);[\s\S]*?D\.src = servoWizard\.deflectionSource\(\);/);
    });

    test('Throws Wizard save: holds the connection, cleanup waits for it, back disabled, backup written back on an error', () => {
        assert.match(throws, /holdsConnection\(\) \{\s*return isHeld\(\) \|\| D\.working;/);
        // leaving the tab puts the values as loaded back (restore), also the unsaved ones
        assert.match(throws, /Promise\.resolve\(D\.saving\)\.catch\(\(\) => \{\}\)\s*\.then\(\(\) => holder\(\)\.release\(true\)\)/);
        assert.match(throws, /\$v\.find\('\[data-action="leave"\]'\)\.toggleClass\('is-disabled', D\.working \|\| D\.closing\);/);
        assert.match(throws, /async function leave\(\) \{\s*if \(D\.working \|\| D\.closing\) return;/);
        // the unsaved record is dropped only right before the EEPROM write; a refused save puts
        // the loaded configs back at once and its error stays after the reload
        assert.match(throws, /writeDeflections\(servos, D\.loaded, ruleWrites, memory, \(\) => holder\(\)\.forgetUnsaved\(\)\)/);
        assert.match(tab, /beforeSave\(\);\s*await saveToEeprom\(\);/);
        assert.match(throws, /catch \(e\) \{[^}]*await holder\(\)\.releaseNow\(\)\.catch\(logError\);[^}]*await load\(\);\s*throw e;[^\n]*\s*\}\s*\}\)\.catch\(\(e\) => \{\s*logError\(e\);\s*D\.error = errorText\(e\);/);
        const write = block(tab, WRITE);
        assert.match(write, /catch \(e\) \{\s*const mixed = await restoreDeflectionBackup\(backup, servos\.map\(\(sv\) => sv\.index\), rules, before\.profile\);\s*throw mixed \?\? e;/);
    });

    test('Throws Wizard: one value changes at a time, limited by the others; without a change there is nothing to save', () => {
        assert.deepEqual(throws.match(/D\.edited\S* = .*/g), ['D.edited[index][field] = limitValue(D.edited[index], field, us);', 'D.edited = structuredClone(D.loaded);'].sort((a, b) => throws.indexOf(a) - throws.indexOf(b)));
        assert.match(throws, /const servos = changedServos\(D\.loaded, D\.edited\);\s*const ruleWrites = changedPositions\(\);\s*if \(!servos\.length && !ruleWrites\.length\) return D\.saving;/);
    });

    test('Throws Wizard writes the changed servo configs and position rules, reads both back, then one EEPROM write', () => {
        const write = block(tab, WRITE);
        assert.match(write, /fcIo\.writeServoConfig\(index, \{ min, max, middle, rate \}\)/);
        assert.match(write, /for \(const r of rules\) await writeServoRule\(r\.slot, r\);/);
        assert.ok(write.indexOf('await fcIo.readServoConfig()') < write.indexOf('await saveToEeprom()'));
        assert.ok(write.indexOf('await fcIo.readServoRules()') < write.indexOf('await saveToEeprom()'));
        assert.equal(write.match(/saveToEeprom\(\)/g).length, 1);
        assert.match(write, /servos\.every\(\(sv\) => sameServoConfig\(back\[sv\.index\], sv\)\)/);
        assert.match(write, /\['target', 'input', 'rate', 'speed', 'condition'\]\.every\(\(k\) => backRules\[r\.slot\]\?\.\[k\] === r\[k\]\)/);
    });

    test('Throws Wizard: rules only slot by slot (no whole mixer), the restore writes the loaded rates back', () => {
        const write = block(tab, WRITE);
        const restore = tab.slice(tab.indexOf('async function restoreDeflectionBackup('), tab.indexOf('/* ---------------- entry points for the mixer tab'));
        assert.ok(restore.length > 0);
        assert.match(restore, /for \(const r of rules\) await writeServoRule\(r\.slot, \{ \.\.\.r, rate: r\.loaded \}\);/);
        const wholeMixer = /putServoRules|sendServoRules|SERVO_RULES|SET_SERVO_MIX|saveBuild/;
        for (const [name, src] of [['writeDeflections', write], ['restoreDeflectionBackup', restore], ['tabs/servoDeflections.js', throws]]) {
            assert.doesNotMatch(src, wholeMixer, name);
        }
        assert.doesNotMatch(throws, /loadMixer|rules:/);
        assert.doesNotMatch(tab, /async loadMixer\(\)/);
    });

    test('Throws Wizard source: the run\'s rules by servo and input, the weights may differ (set on the Mixer tab)', () => {
        // one check for the mixer tab preview, the radio plan and the Throws Wizard (wizardPreview)
        const src = block(tab, '    deflectionSource() {');
        assert.match(src, /Object\.keys\(entry\?\.result\?\.servos \?\? \{\}\)\.length \? this\.previewBuild\(\) : null;/);
        assert.doesNotMatch(src, /result\.deflectionRef|ref:/);
        assert.match(block(tab, '    previewBuild() {'), /return wizardPreview\(\{ entry: savedEntry\(\)/);
        // what wizardPreview compares: tests/mixer-preview-3d.test.mjs
    });

    test('a recorded slot or servo holds the connection and the profile selects; a recorded slot is read back and adopted', () => {
        assert.match(tab, /holdsConnection\(\) \{\s*return !!GUI\.connected_to && \(leavePlan\(leaveState\(\)\)\.hold \|\| !!manualMode\.slot\s*\|\| recordedSlot\(\) !== null \|\| recordedServos\(\)\.length > 0\);/);
        const set = block(tab, '    async set(on) {');
        assert.ok(set.indexOf('if (!this.slot && recordedSlot() !== null) await this.adopt();') < set.indexOf('if (on && !this.slot) {'));
        const adopt = block(tab, '    async adopt() {');
        assert.match(adopt, /if \(plan\.slotWrite\) this\.slot = \{ index: rec\.slot, before: rec\.slotBefore \};\s*else updateRecovery/);
    });

    test('a new tab load keeps a recovery under way first in the MANUAL chain', () => {
        assert.match(block(tab, '    reset() {'), /this\.chain = recoveryRun \? recoveryRun\.then\(\(\) => \{\}\) : Promise\.resolve\(\);/);
    });

    test('Throws Wizard: a refused hold releases everything; a failed release on leaving the tab falls back to the original configs at once', () => {
        assert.match(throws, /D\.unlocked = null;\s*render\(\);\s*holder\(\)\.release\(\)\.catch\(/);
        assert.match(throws, /\.then\(\(\) => holder\(\)\.release\(true\)\)\s*\.catch\(\(\) => holder\(\)\.releaseNow\(\)\)\s*\.catch\(\(e\) => GUI\.log\(t\('servoDeflectionsReleaseFailed'/);
    });

    test('header profile selects: disabled while the active tab holds the FC, and every change refused then', () => {
        assert.match(main, /\$\('#mixerprofilechange, #profilechange, #batteryprofilechange'\)/);
        assert.match(main, /GUI\.active_tab\.holdsConnection\(\)/);
        assert.match(main, /\$profileSelects\.prop\('disabled', lock\)/);
        for (const [sel, back] of [['mixerprofile_e', 'previousMixerProfile'], ['profile_e', 'FC.CONFIG.profile'], ['batteryprofile_e', 'FC.CONFIG.battery_profile']]) {
            const i = main.indexOf(` ${sel}.on('change'`);
            const handler = main.slice(i, main.indexOf('MSP.send_message', i));
            assert.ok(handler.includes(`if (tabHoldsFc()) {\n                $(this).val(${back});\n                return;`), sel);
        }
    });
});

test('error on the page: the inserted text is escaped once, in both wizards', async () => {
    const [tab, throws, localization] = ['tabs/servoWizard.js', 'tabs/servoDeflections.js', 'js/localization.js'].map(read);
    // the configurator's own translation, with its escaping of the inserted values
    await i18next.init({ lng: 'en', defaultNS: 'messages', resources: { en: { messages: {
        servoWizardErrorGeneric: 'Error: {{1}}', servoWizardProblem_CHANNEL_ARMS: 'Arms: {{3}}', servoDeflectionsReleaseFailed: 'Not released ({{1}})' } } } });
    const t = cut(localization.replace('i18n.getMessage = ', 'const getMessage = '), 'const getMessage = ', { i18next }, '\n};');
    const env = { t, W: {}, D: {}, logError() {}, setBusy() {}, render() {} };
    const e = new Error('Try "Abort and restore" <b>');
    const html = 'Try &quot;Abort and restore&quot; &lt;b&gt;';
    for (const name of ['esc', 'errorText']) env[name] = cut(throws, `const ${name} = `, env, ';\n');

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

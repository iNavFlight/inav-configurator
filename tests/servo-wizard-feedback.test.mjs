#!/usr/bin/env node
/**
 * Tester feedback on the servo wizard and the Throws Wizard (issue 3): the note from the click to
 * the reboot, the Throws Wizard's buttons, the check page's switches and the hold note during an
 * action. The functions are cut out of the tabs and run with stand-ins.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cut, read } from './helpers/cut.mjs';
import { leavePlan } from '../js/servoWizardUi.js';

const tab = read('tabs/servoWizard.js');
const throwsTab = read('tabs/servoDeflections.js');
const t= (key) => key;

describe('1: saving, then the reboot', () => {
    function setup(rebootDue) {
        const notices = [];
        class jBox { constructor(type, opts) { this.opts = opts; this.state = 'new'; notices.push(this); } open() { this.state = 'open'; } destroy() { this.state = 'gone'; } }
        const W = { rebootDue, notice: null, leaving: false, working: false, ctx: { reboot: () => notices.push('reboot sent') } };
        const closeNotice = cut(tab, 'function closeNotice() {', { W });
        const saving = cut(tab, 'async function saving(action) {', { jBox, t, W, closeNotice });
        const rebootFc = cut(tab, 'function rebootFc() {', { W, t, GUI: { log() {} }, closeNotice, logError() {},
            manualMode: { want: () => Promise.resolve() } });
        return { notices, W, saving, rebootFc };
    }

    test('the note is up from the click on, and stays when the reboot follows', async () => {
        const s = setup(false);
        let seen;
        await s.saving(async () => { seen = s.notices[0]?.state; s.W.rebootDue = true; });
        assert.equal(seen, 'open', 'open while the action runs');
        assert.match(s.notices[0].opts.content, /id="modal-reconnect".*servoWizardSaving/, 'the dialog of GUI.handleReconnect');
        assert.equal(s.notices[0].state, 'open', 'still there after the action: the reboot is due');
        assert.equal(s.W.notice, s.notices[0]);
    });

    test('closed by the tab\'s cleanup before the reboot goes out, and when the reboot is not sent (tab being left)', async () => {
        assert.match(tab, /\n {4}cleanup\(callback\) \{\n {8}closeNotice\(\);/, 'first thing of the cleanup, which the reboot runs before MSP_SET_REBOOT (tabs/mixer.js reboot)');
        const s = setup(true);
        await s.saving(async () => {});
        s.W.leaving = true;
        s.rebootFc();
        assert.equal(s.notices[0].state, 'gone');
        assert.equal(s.notices.includes('reboot sent'), false);
        assert.equal(s.W.notice, null);
    });

    test('no reboot due, or an error: the note goes at once, the error goes on', async () => {
        const s = setup(false);
        await s.saving(async () => {});
        assert.equal(s.notices[0].state, 'gone');
        await assert.rejects(s.saving(async () => { throw new Error('armed'); }), /armed/);
        assert.equal(s.notices[1].state, 'gone');
        assert.equal(s.W.notice, null);
    });

    test('the mixer tab\'s cleanup leaves only the open reboot dialog: the second cleanup (connection closed) no longer takes it away', () => {
        const mixer = read('tabs/mixer.js');
        assert.match(mixer, /\$\('\.jBox-wrapper'\)\.not\(':visible:has\(#modal-reconnect\)'\)\.remove\(\);/);
        assert.doesNotMatch(tab, /cleanUpOnce|active_tab/, 'the tab\'s cleanup is never replaced');
    });

    test('a flight value write that is never answered ends in an error, not a dialog that stays (apply, applyTuning)', async () => {
        const withTimeout = cut(tab, 'function withTimeout(promise, ms, name) {', {});
        const asked = [];
        const applyTuning = cut(tab, 'function applyTuning(kind) {', {
            manualMode: { without: (fn) => fn() }, fcIo: { isArmed: async () => false }, FC: { CONFIG: { profile: 0 } }, withPollPaused: (fn) => fn(),
            applyFixedWingTuning: (io) => io.setSetting('fw_p_roll', 20), mspHelper: { setSetting: (n) => { asked.push(n); return new Promise(() => {}); } },
            withTimeout, MSP_TIMEOUT_MS: 20, servoWizard: {}, mspCall: async () => {}, MSPCodes: {}, tuningLog: () => [], GUI: { log() {} }, t });
        await assert.rejects(applyTuning('tail'), /No answer to fw_p_roll/);
        assert.deepEqual(asked, ['fw_p_roll']);
    });

    test('a setting read without an answer: the error names the setting', async () => {
        const source = tab.slice(tab.indexOf('async getSetting(name) {'));
        const { getSetting } = new Function('mspHelper', 'withTimeout', 'MSP_TIMEOUT_MS', `return { ${source.slice(0, source.indexOf('\n        },') + 10)} };`)(
            { getSetting: async (name) => { if (name === 'fw_p_roll') throw new TypeError('null'); return { value: 7 }; } }, (promise) => promise, 20);
        await assert.rejects(getSetting('fw_p_roll'), /^Error: No answer to fw_p_roll$/);
        assert.equal(await getSetting('fw_i_roll'), 7);
    });

    test('write, apply and an abort that reboots go through it, an abort without a reboot and the rest do not', () => {
        const W = { provisionalSaved: false };
        let asks = null;
        const saves = cut(tab, 'const savesAndReboots = (name) =>', { W, abortAsks: (asked) => (asked && W.safety?.prop ? null : asks) }, ';\n');
        assert.deepEqual(['write-provisional', 'apply', 'abort', 'build-next', 'start', 'to-apply', 'leave'].filter(saves), ['write-provisional', 'apply']);
        W.provisionalSaved = true;
        assert.equal(saves('abort'), true);
        // it only stops and waits for "Propeller removed": nothing is saved, no reboot is announced
        asks = { pads: [] };
        for (const page of ['control', 'interrupted']) {
            W.page = page;
            assert.equal(saves('abort'), false, page);
        }
        W.safety = { prop: true };
        W.page = 'interrupted';
        assert.equal(saves('abort'), true, 'confirmed there: saved, rebooted');
        W.page = 'control';
        assert.equal(saves('abort'), false, 'confirmed on the safety page, for something else');
        // abortAndRestore reboots exactly then
        assert.match(cut(tab, 'async function abortAndRestore() {', {}).toString(), /const reboot = W\.provisionalSaved;[\s\S]*if \(reboot\) rebootFc\(\);/);
        // the click: the action itself, or inside saving
        assert.match(tab, /const action = [^\n]*ACTIONS\[name\];[\s\S]{0,250}?const run = savesAndReboots\(name\) \? \(\) => saving\(action\) : action;\s*\/\/[^\n]*\n\s*userAction\(isVtol\(\) \|\| MOTOR_ACTIONS\[name\] \? run : \(\) => writing\(run\)\);/);
    });
});

describe('2: Throws Wizard, a button per value', () => {
    function row({ unlocked = null, working = false } = {}) {
        const D = { unlocked, working };
        const isUnlocked = (index, field) => D.unlocked?.index === index && D.unlocked.field === field;
        const positionRow = cut(throwsTab, 'function positionRow(', { servoWizard: { helpIcon: () => '' } });
        return cut(throwsTab, 'const valueRow = ', { D, isUnlocked, t, ROW_HELP: {}, positionRow }, ';\n')({ index: 3 }, { id: 'up', field: 'max' });
    }
    const inputs = (html) => html.match(/<input [^>]*>/g);

    test('locked: slider and number field off, the button is plain and can be clicked', () => {
        const html = row();
        assert.equal(inputs(html).length, 2, 'no lock box any more');
        for (const i of inputs(html)) assert.match(i, /data-servo="3" data-field="max"[^>]* disabled/);
        assert.match(html, /<a class="modal__button  " data-set-servo="3" data-set-field="max">servoDeflectionsFn_up<\/a>/);
        assert.doesNotMatch(html, /is-selected/);
    });

    test('released: slider and number field free, the button and the row marked', () => {
        const html = row({ unlocked: { index: 3, field: 'max' } });
        for (const i of inputs(html)) assert.doesNotMatch(i, /disabled/);
        assert.match(html, /modal__button modal__button--main/);
        assert.match(html, /servo-deflections-fn is-selected/);
    });

    test('while it talks to the FC: nothing can be changed', () => {
        const html = row({ unlocked: { index: 3, field: 'max' }, working: true });
        for (const i of inputs(html)) assert.match(i, /disabled/);
        assert.match(html, /is-disabled/);
    });

    test('a click releases that value, a second click locks it again; a greyed button does nothing', () => {
        const handlers = {};
        const $v = { off() {}, on(ev, sel, fn) { handlers[`${ev} ${sel}`] = fn; } };
        const D = { unlocked: null };
        const isUnlocked = (index, field) => D.unlocked?.index === index && D.unlocked.field === field;
        const asked = [];
        const setUnlocked = (next) => { asked.push(next); D.unlocked = next; return Promise.resolve(); };
        cut(throwsTab, 'function bind() {', { $view: () => $v, isUnlocked, setUnlocked, setValue() {}, releaseFailed() {}, leave() {}, save() {}, logError() {} })();
        const click = handlers['click.servoDeflections [data-set-servo]'];
        const button = (disabled) => ({ dataset: { setServo: '3', setField: 'max' }, classList: { contains: (c) => disabled && c === 'is-disabled' } });
        click.call(button(false));
        click.call(button(false));
        click.call(button(true));
        assert.deepEqual(asked, [{ index: 3, field: 'max' }, null], 'the same path as the lock box before (setUnlocked)');
        assert.equal(Object.keys(handlers).some((k) => k.includes('lock')), false, 'no lock box handler left');
    });
});

describe('3: check page, the switch next to its button', () => {
    function page(w) {
        const checks = [{ id: 'rollRight' }, { id: 'rollLeft' }, { id: 'pitchDown' }];
        const W = { checks: {}, ctrl: null, pose: null, working: false, lc: null, mixer: null, motorPlan: null, driveOffset: 100, ...w };
        const checkTable = cut(tab, 'const checkTable = (rows) =>', {}, '</table>`;');
        const env = { W, t, checkTable, isPosed: () => !!W.pose && W.pose.posed, runChecks: () => checks, runGen: () => ({ lcBuild: {} }), manualMode: { isOff: () => false },
            warningP: (s) => s, noteP: (s) => s, twinWarning: () => '', button: (a, l, c, d) => `[${a}${d ? ' off' : ''}]`,
            redoButton: () => '[redo]', abortButton: () => '[abort]', cliBlock: () => '' };
        env.checkRows = cut(tab, 'const checkRows = ', env, '\n});');
        const html = cut(tab, 'function contentControl() {', env)();
        const rows = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
        return rows.map((r) => ({
            button: r.match(/<a class="([^"]*)" data-check="(\w+)"/).slice(1, 3),
            toggle: r.match(/<input type="checkbox" class="toggle" id="servo-wizard-ok-\d" data-ok="(\w+)"([^>]*)>/),
            label: r.match(/<label for="servo-wizard-ok-\d">([^<]*)<\/label>/)[1],
        })).map(({ button, toggle, label }) => ({ id: button[1], moving: button[0].includes('--main'), on: / checked/.test(toggle[2]), locked: / disabled/.test(toggle[2]), label }));
    }

    test('before a check was driven its switch is locked', () => {
        for (const r of page()) assert.deepEqual([r.moving, r.locked, r.label], [false, true, 'servoWizardCorrect'], r.id);
    });

    test('the shown check: its button marked, its switch free; a confirmed one stays free to take back', () => {
        const rows = page({ ctrl: 'rollLeft', reached: 'rollLeft', pose: { posed: true }, checks: { rollRight: true } });
        assert.deepEqual(rows.map((r) => [r.id, r.moving, r.on, r.locked]),
            [['rollRight', false, true, false], ['rollLeft', true, false, false], ['pitchDown', false, false, true]]);
    });

    test('released servos show nothing: only the confirmed switches stay free', () => {
        const rows = page({ ctrl: 'rollLeft', reached: 'rollLeft', pose: { posed: false }, checks: { rollRight: true } });
        assert.deepEqual(rows.map((r) => r.locked), [false, true, true]);
    });

    test('a drive that fails (no status answer, armed, a write error) leaves its switch locked; the one reached before is no longer shown', async () => {
        const checks = [{ id: 'rollRight', inputs: [] }, { id: 'rollLeft', inputs: [] }];
        let fail = false;
        // ControlPose: posed stays true from the drive before when show() throws before moving
        const pose = { posed: false, async show() { if (fail) throw new Error('no answer'); this.posed = true; } };
        const W = { checks: {}, ctrl: null, reached: null, pose, working: false, lc: null, mixer: null, motorPlan: null, driveOffset: 100 };
        const showCheck = cut(tab, 'async function showCheck(id) {', { W, t, runChecks: () => checks });
        const checkTable = cut(tab, 'const checkTable = (rows) =>', {}, '</table>`;');
        const env = { W, t, checkTable, isPosed: () => !!W.pose && W.pose.posed, runChecks: () => checks, runGen: () => ({ lcBuild: {} }),
            manualMode: { isOff: () => false }, warningP: (s) => s, noteP: (s) => s, twinWarning: () => '', button: () => '', redoButton: () => '', abortButton: () => '', cliBlock: () => '' };
        env.checkRows = cut(tab, 'const checkRows = ', env, '\n});');
        const html = () => cut(tab, 'function contentControl() {', env)();
        const free = () => [...html().matchAll(/data-ok="(\w+)"([^>]*)>/g)].filter((m) => !/ disabled/.test(m[2])).map((m) => m[1]);
        await showCheck('rollRight');
        assert.deepEqual(free(), ['rollRight']);
        fail = true;
        await assert.rejects(showCheck('rollLeft'), /no answer/);
        assert.equal(W.ctrl, 'rollLeft');
        assert.equal(pose.posed, true, 'the servos still stand at roll right');
        assert.deepEqual(free(), [], 'neither: roll left was never driven to, roll right is no longer the shown one');
        fail = false;
        await showCheck('rollLeft');
        assert.deepEqual(free(), ['rollLeft']);
    });

    test('during an action every switch is locked', () => {
        assert.ok(page({ ctrl: 'rollLeft', reached: 'rollLeft', pose: { posed: true }, checks: { rollRight: true }, working: true }).every((r) => r.locked));
    });
});

describe('4: the hold note during an action', () => {
    // render: shown while this holds (W.leaving aside)
    const shown = (state) => leavePlan({ ...state, busy: false }).hold;

    test('render asks what the FC holds, not whether an action runs', () => {
        assert.match(tab, /\} else if \(leavePlan\(\{ \.\.\.leaveState\(\), busy: false \}\)\.hold\) \{/);
        assert.doesNotMatch(tab, /hold && !W\.working/);
    });

    test('changes in RAM: the note stays while an action talks to the FC (no jump)', () => {
        assert.equal(shown({ busy: true, applied: false, sessionActive: false, ramDirty: true }), true);
        assert.equal(shown({ busy: true, applied: false, sessionActive: true, ramDirty: false }), true);
    });
});

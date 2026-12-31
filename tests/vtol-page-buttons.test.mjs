/*
 * What a click on the VTOL pages does and shows (tabs/servoWizardVtol.js): the buttons of the tilt
 * positions, the switches that confirm a position only while the servos show it, and the room for
 * the answer while identifying.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cut, cutLoose, read } from './helpers/cut.mjs';
import { ControlPose } from '../js/servoWizardSession.js';

const page = read('tabs/servoWizardVtol.js');
const wizard = read('tabs/servoWizard.js');
const t = (key, args) => (args ? `${key} ${args.join(' ')}` : key);

/* ---------------- tilt positions ---------------- */

test('a tilt position: the first click takes the servo there and frees its slider, the second locks it', async () => {
    const W = { error: 'before', vtol: { unlocked: null, shown: 'rear', tilt: { tilt_frontL: { horizontal: 1900, middle: 1500, vertical: 1100 } } } };
    const log = [];
    W.vtol.holder = { cancel: () => log.push('cancel'), release: async () => { log.push('release'); } };
    const env = { W, t, render: () => log.push('render'), tiltServos: () => [{ id: 'tilt_frontL', index: 4 }], tiltRear: () => 900, tiltError: assert.fail,
        reasonText: String, holding: (targets) => log.push(targets) };
    env.isUnlocked = cut(page, 'const isUnlocked = ', env, ';\n');
    env.targetOf = cut(page, 'const targetOf = ', env, ';\n');
    env.unlockTilt = cut(page, 'function unlockTilt(next) {', env);
    env.positionRow = cut(read('tabs/servoDeflections.js'), 'function positionRow(', { servoWizard: { helpIcon: () => '' } });
    const row = cut(page, 'const tiltRow = ', env, ';\n');
    const handlers = {};
    cutLoose(page, 'function bindVtol($view) {', env)({ on: (event, selector, fn) => { handlers[`${event} ${selector}`] = fn; } });
    const click = (field) => handlers['click.servoWizard [data-tilt-set]'].call({ dataset: { tiltSet: 'tilt_frontL', tiltSetField: field } });
    const inputs = (field) => [...row('tilt_frontL', field).matchAll(/<input [^>]*>/g)].map(([input]) => !/ disabled/.test(input));
    const main = (field) => /<a class="modal__button modal__button--main " data-tilt-set="tilt_frontL"/.test(row('tilt_frontL', field));

    assert.deepEqual([inputs('horizontal'), main('horizontal')], [[false, false], false], 'locked: slider and number');
    click('horizontal');
    assert.deepEqual([W.vtol.unlocked, W.vtol.shown, W.error], [{ id: 'tilt_frontL', field: 'horizontal' }, null, null]);
    assert.deepEqual(log.splice(0), ['cancel', 'render', [{ index: 4, us: 1900 }]]);
    assert.deepEqual([inputs('horizontal'), main('horizontal'), inputs('vertical')], [[true, true], true, [false, false]], 'only this one');
    click('vertical'); // another one: straight there
    assert.deepEqual([W.vtol.unlocked.field, log.splice(0)], ['vertical', ['cancel', 'render', [{ index: 4, us: 1100 }]]]);
    click('vertical');
    assert.deepEqual([W.vtol.unlocked, log.splice(0)], [null, ['cancel', 'render', 'release']]);
    assert.deepEqual([inputs('vertical'), main('vertical')], [[false, false], false]);
    assert.doesNotMatch(page, /data-tilt-lock/, 'no lock of its own any more');
});

/* ---------------- confirming ---------------- */

const checkTable = cut(wizard, 'const checkTable = ', {}, ".join('')}</table>`;");

// [{ button, main, ok, checked, disabled, dimmed }] of a table of checks
const rowsOf = (html) => [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) => {
    const input = row.match(/<input type="checkbox" class="toggle" id="([\w-]+)"[^>]*>/);
    assert.ok(input, 'the original switch');
    assert.ok(row.includes(`<label for="${input[1]}">`), 'its own label');
    assert.ok(row.indexOf('<a ') < row.indexOf('<input '), 'the button before its switch');
    return { button: row.match(/data-(?:check|tilt-show)="(\w+)"/)[1], main: row.includes('modal__button--main'), ok: input[0].match(/data-(?:ok|tilt-ok)="(\w+)"/)[1],
        checked: / checked/.test(input[0]), disabled: / disabled/.test(input[0]), dimmed: row.includes('<td class="is-disabled">') };
});

test('tilt check: next to each position its switch, free only while the servos show that position', () => {
    const POSITIONS = ['horizontal', 'middle', 'vertical', 'rear'];
    const W = { vtol: { shown: null, confirmed: {} } };
    const html = () => cutLoose(page, 'function contentTilt(step) {', { W, t, checkTable, POSITIONS, FIELDS: [], tiltServos: () => [], errorHtml: () => '',
        hasMotorStep: () => false, box: (step, content) => content, button: () => '', redoButton: () => '', abortButton: () => '' })('tilt');
    const free = () => rowsOf(html()).filter((r) => !r.disabled).map((r) => r.button);
    assert.deepEqual(rowsOf(html()).map((r) => [r.button, r.ok]), POSITIONS.map((p) => [p, p]));
    assert.deepEqual(free(), []);
    W.vtol.shown = 'middle';
    W.vtol.confirmed = { horizontal: true };
    assert.deepEqual(free(), ['middle']);
    assert.deepEqual(rowsOf(html()).map((r) => [r.main, r.checked, r.dimmed]), [[false, true, true], [true, false, false], [false, false, true], [false, false, true]]);
    assert.equal(new Set([...html().matchAll(/ id="([\w-]+)"/g)].map((m) => m[1])).size, 4, 'a label switches its own row only');
});

test('tilt check: updated in place, the switches follow the shown position', () => {
    const W = { vtol: { shown: 'vertical', confirmed: { horizontal: true }, tilt: {} } };
    const cells = ['horizontal', 'vertical'].map((p) => ({ dataset: { tiltOk: p }, checked: null, disabled: null, dimmed: null }));
    const $view = { find: (selector) => ({ each: (fn) => { if (selector === '[data-tilt-ok]') cells.forEach((el) => fn.call(el)); }, toggleClass: () => {} }) };
    const $ = (target) => (typeof target === 'string' ? $view : { closest: (tag) => ({ toggleClass: (name, on) => { target.dimmed = [tag, name, on]; } }) });
    cut(page, 'function updateTilt(dragged) {', { W, $, t, POSITIONS: ['horizontal', 'vertical'] })();
    assert.deepEqual(cells.map((c) => [c.checked, c.disabled, c.dimmed]), [[true, true, ['td', 'is-disabled', true]], [false, false, ['td', 'is-disabled', false]]]);
});

const CHECKS = [{ id: 'roll', profile: 0, inputs: {}, expected: { aileronL: 1 } }, { id: 'pitch', profile: 0, inputs: {}, expected: { elevator: 1 } }];

// The control page with the real pose: servo 1, answers of the FC as fc says
function controlPage() {
    const fc = { armed: false, fail: false, writes: 0 };
    const io = { isArmed: async () => fc.armed, writeServoConfig: async () => {
        if (fc.fail) throw new Error('No answer');
        fc.writes++;
    } };
    const W = { ctrl: null, reached: null, working: false, checks: {}, driveOffset: 100, mixer: { rules: [], servos: [] }, vtol: { hover: {} } };
    W.pose = new ControlPose(io, [{ index: 1, min: 1000, max: 2000, middle: 1500, rate: 100 }], { sleep: async () => {} });
    const env = { W, t, checkTable, runChecks: () => CHECKS, checkName: (c) => c.id, hasTilt: () => false,
        surfaceById: (id) => id, surfaceName: (s) => s, dirsFor: () => [[1, 'up']], warningP: () => '', button: () => '', redoButton: () => '', abortButton: () => '',
        cliBlock: () => '', servoLines: () => [], runServoConfigs: () => [] };
    env.isPosed = cut(wizard, 'const isPosed = ', env, ';\n');
    env.checkRows = cut(wizard, 'const checkRows = ', env, '\n});');
    const content = cutLoose(page, 'function contentControl() {', env);
    return { W, fc, showCheck: cut(wizard, 'async function showCheck(id) {', env), releasePose: cut(wizard, 'async function releasePose() {', env),
        free: () => rowsOf(content()).filter((r) => !r.disabled).map((r) => r.button), moving: () => rowsOf(content()).filter((r) => r.main).map((r) => r.button),
        expected: () => content().match(/servoWizardVtolExpected (\w+)/)?.[1] };
}

test('control: "correct" is free for the check the servos show, and for one already confirmed to take it back', async () => {
    const { W, showCheck, releasePose, free, moving, expected } = controlPage();
    assert.deepEqual([free(), moving(), expected()], [[], [], undefined]);
    await showCheck('roll');
    assert.deepEqual([free(), moving(), expected()], [['roll'], ['roll'], 'aileronL']);
    W.working = true;
    assert.deepEqual(free(), [], 'not while the servos are on their way');
    W.working = false;
    W.checks.roll = true;
    await showCheck('pitch');
    assert.deepEqual([free(), moving(), expected()], [['roll', 'pitch'], ['pitch'], 'elevator']);
    await releasePose();
    assert.deepEqual([W.reached, free(), moving(), expected()], [null, ['roll'], [], undefined]);
});

test('control: a position that was not reached cannot be confirmed, though the servos are still held from the check before', async () => {
    const { W, fc, showCheck, free, moving, expected } = controlPage();
    await showCheck('roll');
    fc.fail = true;
    await assert.rejects(showCheck('pitch'), /No answer/);
    assert.deepEqual([W.ctrl, W.pose.posed, W.reached], ['pitch', true, null]);
    assert.deepEqual([free(), moving(), expected()], [[], [], undefined]);
    // the same check again fails too: its earlier success does not count
    fc.fail = false;
    await showCheck('pitch');
    assert.deepEqual(free(), ['pitch']);
    fc.fail = true;
    await assert.rejects(showCheck('pitch'), /No answer/);
    assert.deepEqual(free(), []);
    // armed: refused before anything moves, still posed from before
    Object.assign(fc, { fail: false, armed: true });
    await assert.rejects(showCheck('roll'), /servoWizardPoseArmed/);
    assert.deepEqual([W.pose.posed, free()], [true, []]);
    fc.armed = false;
    await showCheck('roll');
    assert.deepEqual(free(), ['roll']);
});

test('control: between the click and the position nothing is reached', async () => {
    const { W, showCheck } = controlPage();
    await showCheck('roll');
    const next = showCheck('pitch');
    assert.equal(W.reached, null);
    await next;
    assert.equal(W.reached, 'pitch');
});

test('apply page: every confirmation is an original switch', () => {
    const toggleRow = cut(wizard, 'function toggleRow(attr, key, checked, label, help) {', { helpIcon: () => '' });
    const html = cutLoose(page, 'function contentApply() {', { W: { mixer: { servos: [], rules: [] }, vtol: { hover: { rules: [] }, accepted: { swapped: true } }, lcWrites: [] }, t, toggleRow,
        confirmations: () => [{ key: 'experimental', text: 'one' }, { key: 'swapped', text: 'two' }], canApply: () => false, noteP: () => '', button: () => '', abortButton: () => '', compensationNotes: () => '', tuningNote: () => '', cliBlock: () => '', motorTable: () => '',
        switchNotes: () => '', transitionNotes: () => '', profileLines: () => [], servoLines: () => [], logicLines: () => [], sharedLines: () => [], finalProfiles: () => [], forThisFc: (p) => p, withTimers: (p) => p, runServoConfigs: () => [] })();
    assert.deepEqual([...html.matchAll(/<input type="checkbox" class="toggle" id="[\w-]+" data-accept="(\w+)" (checked)?>/g)].map((m) => [m[1], !!m[2]]), [['experimental', false], ['swapped', true]]);
    assert.match(html, /<span>one<\/span>[\s\S]*<span>two<\/span>/);
});

/* ---------------- room for the answer ---------------- */

test('identify: the answer keeps the room of the tallest one, the others are neither seen nor clicked', () => {
    const surfaces = [{ id: 'aileron', avatar: { zone: 'wing' } }, { id: 'tilt_frontL', avatar: { zone: 'motor' } }];
    const question = (s) => `<a data-dir="1" data-dir-surface="${s.id}">${s.id}</a>`;
    const steady = (list, vtol = true) => {
        const env = { W: { gen: { surfaces: list } }, isVtol: () => vtol };
        env.hiddenSurfaces = cut(page, 'const hiddenSurfaces = ', env, ';\n');
        return cut(page, 'function steadyAnswer(answer, question) {', env)('<p>hint</p>', question);
    };
    const html = steady(surfaces);
    const cells = [...html.matchAll(/<div class="servo-wizard-answer"([^>]*)>(.*?)<\/div>/g)].map((m) => [m[1].trim(), m[2]]);
    const HIDDEN = 'style="visibility: hidden" aria-hidden="true"';
    assert.deepEqual(cells, [['', '<p>hint</p>'], [HIDDEN, '<a>aileron</a>'], [HIDDEN, '<a>tilt_frontL</a>']]);
    assert.ok(html.startsWith('<div class="servo-wizard-answers">'));
    // no buttons below that could move
    assert.equal(steady([surfaces[0]]), '<p>hint</p>');
    assert.equal(steady(surfaces, false), '<p>hint</p>');
    assert.match(wizard, /\$\{steadyAnswer\(identifyAnswer\(sel, held\), identifyAnswer\)\}\s+\$\{pickButtons\(\)\}/);
    assert.match(read('src/css/tabs/mixer.css'), /\.servo-wizard-answers \{\s*display: grid;\s*\}\s*\.servo-wizard-answer \{\s*grid-area: 1 \/ 1;/);
});

test('tilt page: an error text of the FC is escaped, W.error goes to the page as HTML', async () => {
    const source = read('tabs/servoWizardVtol.js');
    const W = { vtol: {} };
    const env = { W, render() {}, reasonText: (e) => e.message, hold: async () => { throw new Error('No answer <"x">'); }, esc: cut(read('js/servoWizardAvatar.js'), 'function escapeXml(', {}) };
    env.tiltError = cut(source, 'function tiltError(', env);
    cut(source, 'function holding(', env)([]);
    await new Promise(setImmediate);
    const html = 'No answer &lt;&quot;x&quot;&gt;';
    assert.equal(W.error, html);
    // the same from the timer of the held servos
    W.error = null;
    cut(source, 'const freshVtol = ', { ...env, newHolder: (failed) => failed(new Error('No answer <"x">')) }, '\n});')();
    assert.equal(W.error, html);
});

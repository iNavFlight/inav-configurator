/**
 * "Apply Settings to Flight Controller": order of the steps and every way they can end
 * (js/radioWizardApply.js), with the real writer of the video system (js/radioWizardVideo.js) and the texts
 * of the tab. The save itself: tests/radio-knobs-stored.test.mjs.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runFcApply } from '../js/radioWizardApply.js';
import { createVideoSystemWriter } from '../js/radioWizardVideo.js';
import { tabSource as source } from './helpers/tabSource.mjs';

// blockers: one per question, before and after the confirmation; during: called when the save starts
async function run({ blockers = [null, null], yes = true, unchanged = true, save = { status: 'saved' }, connected = () => true, video = null, during, timeoutMs = 1000 } = {}) {
    const steps = [];
    const sliders = { now: 'old' };
    const result = await runFcApply({
        blocker: () => blockers.shift(),
        confirm: async () => { steps.push('confirm'); return yes; },
        unchanged: () => unchanged,
        setModes: () => {
            sliders.now = 'wizard';
            return () => { sliders.now = 'old'; };
        },
        saveModes: () => {
            steps.push(`save ${sliders.now}`);
            if (during) during();
            return save instanceof Promise ? save : Promise.resolve(save);
        },
        connected,
        writeVideo: video && (async () => { steps.push('video'); return video(); }),
        pollMs: 1,
        timeoutMs,
    });
    return { result, steps, sliders: sliders.now };
}
const never = () => new Promise(() => {});

describe('every way it can end', () => {
    test('saved, without and with the video system, which comes only after the modes', async () => {
        assert.deepEqual(await run(), { result: { status: 'saved', video: null }, steps: ['confirm', 'save wizard'], sliders: 'wizard' });
        const both = await run({ video: () => ({ status: 'saved', value: 4 }) });
        assert.deepEqual([both.result, both.steps], [{ status: 'saved', video: { status: 'saved', value: 4 } }, ['confirm', 'save wizard', 'video']]);
    });

    test('blocked from the start: not even a question', async () => {
        for (const reason of ['disconnected', 'armed', 'busy', 'unreadable']) {
            assert.deepEqual(await run({ blockers: [reason] }), { result: { status: 'blocked', reason }, steps: [], sliders: 'old' });
        }
    });

    test('cancelled: nothing', async () => {
        for (const yes of [false, null]) assert.deepEqual(await run({ yes }), { result: { status: 'cancelled' }, steps: ['confirm'], sliders: 'old' });
    });

    test('armed or disconnected between confirmation and write: nothing sent, sliders untouched', async () => {
        for (const reason of ['disconnected', 'armed']) {
            assert.deepEqual(await run({ blockers: [null, reason], video: () => assert.fail() }), { result: { status: 'blocked', reason }, steps: ['confirm'], sliders: 'old' });
        }
    });

    test('something else than confirmed: nothing sent', async () => {
        assert.deepEqual(await run({ unchanged: false }), { result: { status: 'changed' }, steps: ['confirm'], sliders: 'old' });
    });

    test('the save refused before anything went out: sliders unchanged, no video system', async () => {
        const end = await run({ save: { status: 'nothingSent', told: true }, video: () => assert.fail() });
        assert.deepEqual([end.result.status, end.result.told, end.sliders], ['nothingSent', true, 'old']);
    });

    test('refused by the FC: not stored, no video system; the sliders show what was sent', async () => {
        const end = await run({ save: { status: 'notStored', reason: 'refused' }, video: () => assert.fail() });
        assert.deepEqual([end.result.status, end.result.reason, end.result.told, end.sliders], ['notStored', 'refused', false, 'wizard']);
    });

    test('the connection goes while saving, the FC never answers, or the save throws: not confirmed, no video system', async () => {
        let there = true;
        const video = () => assert.fail();
        const gone = await run({ save: never(), connected: () => there, during: () => { there = false; }, video });
        assert.deepEqual([gone.result.status, gone.result.reason], ['unconfirmed', 'disconnected']);
        const silent = await run({ save: never(), timeoutMs: 5, video });
        assert.deepEqual([silent.result.status, silent.result.reason], ['unconfirmed', 'timeout']);
        const broken = await run({ save: Promise.reject(new Error('x')), video });
        assert.deepEqual([broken.result.status, broken.result.reason], ['unconfirmed', 'error']);
    });
});

describe('modes stored, video system not', () => {
    const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
    const text = (key, params = []) => params.reduce((t, p, i) => t.replaceAll(`$${i + 1}`, p), messages[key].message);

    // What the pilot reads, with the end of runFcApply() as the tab gets it
    const told = (result, more = {}) => {
        const seen = [];
        const scope = {
            $: () => ({ length: 0 }), radioWizardPlainMessage: text, GUI: { log() {}, tab_switch_cleanup: () => seen.push('reboot') }, radioWizardNotice: (_, o) => seen.push(o),
            radioWizardShown: false, CONFIGURATOR: { connectionValid: false }, loadRadioWizardVideoSystems: () => {}, ...more,
        };
        new Function(...Object.keys(scope), `${['radioWizardVideoLockText', 'radioWizardVideoFailureText', 'finishRadioWizardFcApply'].map(source).join('\n')}; return finishRadioWizardFcApply;`)(...Object.values(scope))('title', result, false, { comparison: { wizardName: 'HDZERO' } }, { adjust: { cleared: [] }, osd: null });
        return seen;
    };
    const SAVED = 'The modes are saved on the flight controller.';
    const writer = (deps) => createVideoSystemWriter({ blocker: () => null, writeValue: async () => true, readValue: async () => 4, saveToEeprom: async () => true, timeoutMs: 20, ...deps })
        .run({ type: 4, oldType: 1, confirm: async () => true });

    test('one dialog says what is saved and what is not; no reboot', async () => {
        const cases = [
            [{ blocker: () => 'armed' }, /^Video system not written \(flight controller armed\)\. Nothing was sent/],
            [{ writeValue: async () => false }, /^Video system not saved \(refused by the flight controller\)\. Nothing was stored in EEPROM/],
            [{ saveToEeprom: never }, /^Video system: saving to EEPROM could not be confirmed \(no answer/],
        ];
        for (const [deps, expected] of cases) {
            const { result } = await run({ video: () => writer(deps) });
            const seen = told(result);
            assert.equal(seen.length, 1);
            assert.equal(seen[0].intro, SAVED);
            assert.match(seen[0].error, expected);
        }
        const locked = told({ status: 'saved', video: { status: 'locked', locks: ['disconnected'] } });
        assert.deepEqual([locked.length, locked[0].intro, locked[0].error], [1, SAVED, 'Video system not written. No connection to the flight controller.']);
    });

    test('both saved: one dialog, then the reboot; only the modes: no reboot', async () => {
        const { result } = await run({ video: () => writer({}) });
        const seen = told(result);
        assert.deepEqual([seen[0].intro, seen[0].error, seen[0].notes, seen[1]], [SAVED, undefined, ['Video system HDZERO written and saved. The flight controller reboots now.'], 'reboot']);
        assert.deepEqual(told({ status: 'saved', video: null }), [{ intro: SAVED, notes: [] }]);
    });

    test('every other end has its own text, unless the save has said it already', () => {
        ['disconnected', 'armed', 'busy', 'unreadable'].forEach((reason) => assert.equal(told({ status: 'blocked', reason })[0].error, messages[`auxiliaryRadioWizardFcFailed_${reason}`].message));
        ['changed', 'notStored', 'unconfirmed'].forEach((status) => assert.equal(told({ status })[0].error, messages[`auxiliaryRadioWizardFcFailed_${status}`].message));
        assert.equal(told({ status: 'nothingSent' })[0].error, 'Nothing was sent to the flight controller.');
        assert.deepEqual([told({ status: 'cancelled' }), told({ status: 'nothingSent', told: true })], [[], []]);
    });
});

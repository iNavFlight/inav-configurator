#!/usr/bin/env node
/**
 * "Save Settings to Radio" for an Ethos row in the tab (tabs/auxiliary.js applyEthosRadioWizardToRadio() and its
 * helpers), with stand-ins for the main process (window.electronAPI), the dialogs and the computed model. The order of
 * the steps, and that any failure or Cancel on the way writes nothing: no backup, no model file.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ETHOS_MIN_FIRMWARE, ethosRowTargets, nextEthosModelFile } from '../js/radioSetup/index.js';
import { tabSource as source, tabBlock as block, evaluate } from './helpers/tabSource.mjs';

const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
const text = (key, params = []) => (messages[key] ? params.reduce((t, p, i) => t.replaceAll(`$${i + 1}`, p), messages[key].message) : '');

const FUNCTIONS = ['radioWizardSdText', 'radioWizardSdJoin', 'radioWizardCancelOr', 'radioWizardEthosText', 'radioWizardEthosCall', 'radioWizardEthosNow',
    'askRadioWizardEthosTarget', 'readyRadioWizardEthosSimulator', 'askRadioWizardEthosFolder', 'radioWizardEthosProblems', 'applyEthosRadioWizardToRadio'];

// One run of the flow for the X20 Pro (one target). api: answers of the main process by name; answers: the dialogs'
// answers in order; outdated: the FC stores other ranges than the wizard's
async function flow({ api = {}, answers = [true, true, true], ethosOk = true, folder = '/media/radio', patchAfter = null, outdated = false } = {}) {
    const log = [];
    const asked = [];
    const notices = [];
    let patch = { name: 'Glider', mixes: [{ key: 'free' }] };
    const computed = () => ({
        view: { ranges: [{ id: 0, channel: 5, start: 1500, end: 2100 }] },
        edgetx: { rcmap: 'AETR' },
        radioFindings: [],
        outdated,
        ethos: { ok: ethosOk, target: 'X20PRO', modelName: 'Glider', patch, channels: [{ channel: 5, kind: 'switch', sw: 'SF', member: 5, simKind: '2POS', values: [-1024, 1024], modes: [[], [0]] }] },
    });
    const calls = {
        ethosSimStatus: async (t) => ({ ok: true, target: t, url: 'https://example.invalid/X.zip', bytes: 9089555, release: '26.2.1', cached: true }),
        ethosSimDownload: async (t) => ({ ok: true, target: t, dir: '/cache/X20S' }),
        ethosRadioInspect: async (root) => ({ ok: true, root, modelsName: 'Models', models: ['model00.bin'], identity: 'id1' }),
        ethosMakeModel: async (req) => ({ ok: true, token: 'tok', bytes: 3, target: req.target, file: req.file, steps: 17 }),
        ethosRadioWrite: async (root, o) => ({ ok: true, root, path: `${root}/Models/${o.file}`, file: o.file, bytes: 3, backupDir: '/backups/radio-sd-x-ethos-x20pro', backupFiles: 2 }),
        getBackupDir: async () => '/backups',
        ...api,
    };
    const electronAPI = Object.fromEntries(Object.entries(calls).map(([name, fn]) => [name, async (...args) => { log.push([name, ...args]); return fn(...args); }]));
    const scope = {
        window: { electronAPI }, radioWizardShown: true, radioWizardState: { transmitter: 'x20pro' },
        radioWizardEthosShown: () => true,
        radioWizardCompute: () => { if (patchAfter && asked.length >= 2) patch = patchAfter; return computed(); },
        radioWizardEthosModel: () => { throw new Error('only one target'); },
        ethosRowTargets, ETHOS_MIN_FIRMWARE, nextEthosModelFile,
        radioWizardPlainMessage: text, radioWizardFindingTexts: () => [],
        radioWizardAsk: async (options) => { asked.push(options); return answers[asked.length - 1]; },
        radioWizardNotice: async (title, options) => { notices.push(options); },
        radioWizardProgress: () => ({ close() {} }),
        dialog: { showOpenDialog: async () => (folder ? { canceled: false, filePaths: [folder] } : { canceled: true, filePaths: [] }) },
        store: { get: () => null, set: (k, v) => log.push(['store', k, v]) },
        GUI: { log() {} }, console: { error() {} }, $: () => { throw new Error('no jQuery needed'); },
    };
    await evaluate([block(/^const RADIO_WIZARD_ETHOS_STORE_KEY = .*$/m), block(/^const RADIO_WIZARD_ETHOS_PROBLEMS_SHOWN = .*$/m), ...FUNCTIONS.map(source)],
        scope, 'applyEthosRadioWizardToRadio')('Save Settings to Radio');
    return { log, asked, notices, names: log.map((l) => l[0]) };
}

const writes = (names) => names.filter((n) => n === 'ethosRadioWrite');

describe('Save Settings to Radio, Ethos', () => {
    test('the steps in order; backup and write of the checked file under the free number in one call', async () => {
        const r = await flow();
        assert.deepEqual(r.names, ['ethosSimStatus', 'ethosRadioInspect', 'store', 'ethosMakeModel', 'getBackupDir', 'ethosRadioWrite']);
        const make = r.log.find((l) => l[0] === 'ethosMakeModel')[1];
        // no sweep plan from here: the main process makes it
        assert.deepEqual(Object.keys(make).sort(), ['channels', 'file', 'patch', 'ranges', 'target']);
        assert.deepEqual([make.target, make.file, make.patch.name, make.ranges.length], ['X20PRO', 'model01.bin', 'Glider', 1]);
        assert.deepEqual(r.log.find((l) => l[0] === 'ethosRadioWrite').slice(1),
            ['/media/radio', { token: 'tok', target: 'X20PRO', file: 'model01.bin', expectedIdentity: 'id1' }]);
        // the confirmation names the radio, the new file in the folder as named on the drive, the backup folder and the
        // number of checked positions, and carries the beta note; no warning while the FC stores these ranges
        const confirm = r.asked[1];
        assert.deepEqual(confirm.rows, [
            [text('auxiliaryRadioWizardEthosRowRadio'), 'X20PRO, Ethos 26.2+'],
            [text('auxiliaryRadioWizardSdRowTarget'), '/media/radio/Models/model01.bin', 'path'],
            [text('auxiliaryRadioWizardSdRowBackup'), '/backups/radio-sd-…-ethos-x20pro', 'path'],
            [text('auxiliaryRadioWizardEthosRowCheck'), text('auxiliaryRadioWizardEthosChecked', ['17'])],
        ]);
        assert.ok(confirm.notes.includes(text('auxiliaryRadioWizardEthos')));
        assert.equal(confirm.warning, '');
        assert.equal(confirm.buttons[1].label, text('auxiliaryRadioWizardSdBackupAndWrite'));
        assert.deepEqual(r.notices.map((n) => n.intro), [text('auxiliaryRadioWizardSdWrittenTitle')]);
        assert.deepEqual(r.notices[0].rows, [
            [text('auxiliaryRadioWizardSdRowTarget'), '/media/radio/Models/model01.bin', 'path'],
            [text('auxiliaryRadioWizardSdRowBackup'), '/backups/radio-sd-x-ethos-x20pro', 'path'],
        ]);
    });

    test('the FC stores other ranges: the confirmation warns, the button says "anyway"', async () => {
        const r = await flow({ outdated: true });
        const confirm = r.asked[1];
        assert.equal(confirm.warning, text('auxiliaryRadioWizardStoredOutdated'));
        assert.equal(confirm.buttons[1].label, text('auxiliaryRadioWizardSdWriteAnyway'));
        assert.deepEqual(writes(r.names), ['ethosRadioWrite']);
        // Cancel there: nothing written
        assert.deepEqual(writes((await flow({ outdated: true, answers: [true, null] })).names), []);
    });

    test('not downloaded yet: asked with source and size first; Cancel: nothing downloaded, nothing written', async () => {
        const status = async (t) => ({ ok: true, target: t, url: 'https://example.invalid/X.zip', bytes: 9089555, release: '26.2.1', cached: false });
        const cancelled = await flow({ api: { ethosSimStatus: status }, answers: [null] });
        assert.deepEqual(cancelled.names, ['ethosSimStatus']);
        assert.deepEqual(cancelled.asked[0].rows, [[text('auxiliaryRadioWizardEthosRowSource'), 'https://example.invalid/X.zip', 'path'], [text('auxiliaryRadioWizardEthosRowSize'), '8.7 MB']]);
        const yes = await flow({ api: { ethosSimStatus: status }, answers: [true, true, true] });
        assert.deepEqual(yes.names.slice(0, 3), ['ethosSimStatus', 'ethosSimDownload', 'ethosRadioInspect']);
        assert.deepEqual(writes(yes.names), ['ethosRadioWrite']);
    });

    test('a download refused (checksum, no network): its text, nothing written', async () => {
        for (const code of ['HASH_MISMATCH', 'NETWORK']) {
            const r = await flow({
                api: { ethosSimStatus: async (t) => ({ ok: true, target: t, url: 'u', bytes: 1, release: '26.2.1', cached: false }), ethosSimDownload: async () => ({ ok: false, code }) },
                answers: [true],
            });
            assert.deepEqual(r.names, ['ethosSimStatus', 'ethosSimDownload'], code);
            assert.deepEqual(r.notices, [{ error: text(`auxiliaryRadioWizardEthosCode_${code}`) }], code);
        }
    });

    test('a deviation in the simulator\'s sweep: the problems shown, nothing written', async () => {
        const problems = [{ code: 'ARM', params: ['SF 0', '5', 'SF'], text: 'x' }, { code: 'VALUE', params: ['SF 0', '5', '100', '-100'], text: 'y' }];
        const r = await flow({ api: { ethosMakeModel: async () => ({ ok: false, code: 'CHECK_FAILED', problems }) } });
        assert.deepEqual(writes(r.names), []);
        assert.deepEqual(r.notices, [{
            error: text('auxiliaryRadioWizardEthosCode_CHECK_FAILED'),
            notes: [text('auxiliaryRadioWizardEthosProblem_ARM', ['SF 0', '5', 'SF']), text('auxiliaryRadioWizardEthosProblem_VALUE', ['SF 0', '5', '100', '-100'])],
        }]);
        const timeout = await flow({ api: { ethosMakeModel: async () => ({ ok: false, code: 'TIMEOUT' }) } });
        assert.deepEqual([writes(timeout.names), timeout.notices[0].error], [[], text('auxiliaryRadioWizardEthosCode_TIMEOUT')]);
    });

    test('many problems: the first ten and how many more', async () => {
        const problems = Array.from({ length: 13 }, (_, i) => ({ code: 'STRAY', params: [`s${i}`, '9', '5'], text: '' }));
        const r = await flow({ api: { ethosMakeModel: async () => ({ ok: false, code: 'CHECK_FAILED', problems }) } });
        assert.equal(r.notices[0].notes.length, 11);
        assert.equal(r.notices[0].notes[10], text('auxiliaryRadioWizardEthosProblemsMore', ['3']));
    });

    test('Cancel at the connect question, in the folder dialog or at the confirmation: nothing written', async () => {
        assert.deepEqual(writes((await flow({ answers: [null] })).names), []);
        assert.deepEqual((await flow({ folder: null })).names, ['ethosSimStatus']);
        const atConfirm = await flow({ answers: [true, null] });
        assert.deepEqual(atConfirm.names, ['ethosSimStatus', 'ethosRadioInspect', 'store', 'ethosMakeModel', 'getBackupDir']);
    });

    test('not the radio, no free model number, a model changed while asked: nothing written', async () => {
        const noRadio = await flow({ api: { ethosRadioInspect: async () => ({ ok: false, code: 'NO_RADIO_BIN' }) } });
        assert.deepEqual([writes(noRadio.names), noRadio.notices], [[], [{ error: text('auxiliaryRadioWizardEthosCode_NO_RADIO_BIN') }]]);
        const all = Array.from({ length: 100 }, (_, n) => `model${String(n).padStart(2, '0')}.bin`);
        const full = await flow({ api: { ethosRadioInspect: async (root) => ({ ok: true, root, models: all, identity: 'i' }) } });
        assert.deepEqual([full.names.includes('ethosMakeModel'), full.notices], [false, [{ error: text('auxiliaryRadioWizardEthosNoFreeModel') }]]);
        const changed = await flow({ patchAfter: { name: 'Other', mixes: [] } });
        assert.deepEqual([writes(changed.names), changed.notices], [[], [{ error: text('auxiliaryRadioWizardControlStale') }]]);
    });

    test('a backup that fails: its text; a write that fails after the backup: its text with the backup folder', async () => {
        const backup = await flow({ api: { ethosRadioWrite: async () => ({ ok: false, code: 'CHANGED', stage: 'backup' }) } });
        assert.deepEqual(backup.notices, [{ error: text('auxiliaryRadioWizardSdBackupFailed', [text('auxiliaryRadioWizardEthosCode_CHANGED')]) }]);
        const write = await flow({ api: { ethosRadioWrite: async () => ({ ok: false, code: 'NOT_CHECKED', stage: 'write', backupDir: '/backups/b' }) } });
        assert.deepEqual(write.notices, [{ error: text('auxiliaryRadioWizardSdWriteFailed', [text('auxiliaryRadioWizardEthosCode_NOT_CHECKED'), '/backups/b']) }]);
    });

    test('an Ethos model that may not go to the radio: nothing asked', async () => {
        assert.deepEqual((await flow({ ethosOk: false })).names, []);
    });

    test('a row with more than one target: the pilot picks the exact one (a model file is made for one); one target: no question', async () => {
        // choice: the option the pilot picks (index), or a value forged into the select
        const ask = async (transmitter, answer, choice = 1) => {
            const made = [];
            const element = (html) => {
                const e = { html, v: undefined, t: null, children: [] };
                e.attr = () => e;
                e.append = (child) => { e.children.push(child); return e; };
                e.appendTo = (parent) => { parent.append(e); return e; };
                e.text = (t) => { e.t = t; return e; };
                e.val = (v) => { if (v === undefined) return e.v; e.v = v; return e; };
                made.push(e);
                return e;
            };
            const asked = [];
            const picked = await evaluate([source('radioWizardCancelOr'), source('askRadioWizardEthosTarget')], {
                ethosRowTargets, radioWizardState: { transmitter }, radioWizardPlainMessage: text, radioWizardNotice: async () => {},
                $: element,
                radioWizardAsk: async (o) => {
                    asked.push(o);
                    const select = made.find((e) => e.html === '<select>');
                    select.v = typeof choice === 'number' ? select.children[choice].v : choice;
                    return answer;
                },
            }, 'askRadioWizardEthosTarget')('t');
            const select = made.find((e) => e.html === '<select>');
            const label = made.find((e) => e.html === '<label>');
            return {
                picked, asked: asked.length,
                options: select ? select.children.map((o) => [o.v, o.t]) : [],
                label: label ? label.children[0].t : null,
            };
        };
        assert.deepEqual(await ask('xe', 'next', 2), {
            picked: 'XERS', asked: 1, options: [['XE', 'XE'], ['XES', 'XES'], ['XERS', 'XERS'], ['XERSHD', 'XERSHD']], label: text('auxiliaryRadioWizardEthosRowRadio'),
        });
        assert.deepEqual((await ask('x20', 'next', 1)).picked, 'X20S');
        assert.deepEqual((await ask('xe', null)).picked, null);
        assert.deepEqual((await ask('xe', 'next', 'X20S')).picked, null);   // not a target of the row
        assert.deepEqual(await ask('x20pro', 'next'), { picked: 'X20PRO', asked: 0, options: [], label: null });
        assert.deepEqual(await ask('x20proaw', 'next'), { picked: 'X20PROAW', asked: 0, options: [], label: null });
    });

    test('every code of the main process has a text', () => {
        const codes = ['UNKNOWN_TARGET', 'NOT_CACHED', 'CACHE_DAMAGED', 'HTTP', 'NETWORK', 'TOO_LARGE', 'HASH_MISMATCH', 'BAD_ARCHIVE', 'CACHE_WRITE', 'BAD_TARGET',
            'BAD_MODEL', 'TIMEOUT', 'SIMULATOR', 'CHECK_FAILED', 'NOT_CHECKED', 'BUSY', 'NOT_ABSOLUTE', 'NOT_DIRECTORY', 'NOT_FOUND', 'NO_RADIO_BIN', 'NO_MODELS_DIR', 'TOO_MANY_FILES',
            'CHANGED', 'BACKUP_VERIFY_FAILED', 'NO_BACKUP', 'BAD_CONTENT', 'TARGET_EXISTS', 'WRITE_VERIFY_FAILED', 'FAILED', 'READ_ONLY', 'NO_SPACE', 'CARD_GONE'];
        codes.forEach((code) => assert.ok(text(`auxiliaryRadioWizardEthosCode_${code}`) || text(`auxiliaryRadioWizardSdCode_${code}`), code));
        ['CONVERT', 'UNREADABLE', 'READBACK', 'LOAD', 'RUNNING', 'SWEEP_INCOMPLETE', 'STRAY', 'VALUE', 'RANGES', 'ARM']
            .forEach((code) => assert.ok(text(`auxiliaryRadioWizardEthosProblem_${code}`), code));
        ['NO_TABLE', 'ARM_PAIR', 'BAD_CHANNEL', 'UNKNOWN_SWITCH', 'SWITCH_KIND', 'KNOB_STEPS', 'KNOB_SOURCE', 'KNOB_ASSUMED', 'CHANNEL_TWICE', 'NO_BASICS', 'NO_BASICS_ARM_STEP', 'RF_NOT_SET']
            .forEach((code) => assert.ok(text(`auxiliaryRadioWizardEthos_${code}`), code));
    });
});

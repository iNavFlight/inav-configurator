/**
 * Radio SD card in the Modes & Radio Wizard: which card the connection dialog offers, the search while it is
 * open and the steps of writing (js/radioWizardCard.js). The file work itself: tests/radio-sd*.test.mjs.
 */
import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { cardFits, cardChoice, watchCards, runCardWrite, CARD_POLL_MS } from '../js/radioWizardCard.js';
import { tabSource, evaluate } from './helpers/tabSource.mjs';

const A = { root: '/media/a', board: 'tx16s' };
const B = { root: '/media/b', board: 'GX12' };
const X = { root: '/media/x', board: 'x9d+' };
const folder = (card) => ({ ...card, code: null });
const pick = (options) => { const { root, usable, problem } = cardChoice(options); return [root, usable, problem]; };

describe('which card', () => {
    test('writing needs a radio of the template, loading any radio with one', () => {
        assert.deepEqual([cardFits('tx16s', 'horus'), cardFits('TX16S', 'horus'), cardFits('gx12', 'horus'), cardFits('', 'horus'), cardFits(null, 'horus')], [true, true, false, false, false]);
        assert.deepEqual([cardFits('gx12', null), cardFits('pocket', null), cardFits('x9d+', null), cardFits(null, null)], [true, true, false, false]);
    });

    test('none, one that fits, one that does not', () => {
        assert.deepEqual(cardChoice({}), { cards: [], root: null, usable: false, problem: null });
        assert.deepEqual(pick({ found: [A], templateId: 'horus' }), [A.root, true, null]);
        assert.deepEqual(pick({ found: [B], templateId: 'horus' }), [B.root, false, null]);
        assert.deepEqual(pick({ found: [B] }), [B.root, true, null]);
    });

    test('several: the only one that fits, else the pilot chooses', () => {
        const C = { root: '/media/c', board: 'tx16s' };
        assert.deepEqual(pick({ found: [A, B], templateId: 'horus' }), [A.root, true, null]);
        assert.deepEqual(pick({ found: [A, C], templateId: 'horus' }), [null, false, null]);
        assert.deepEqual(pick({ found: [A, C], selected: C.root, templateId: 'horus' }), [C.root, true, null]);
        assert.deepEqual(pick({ found: [A, B], selected: B.root, templateId: 'horus' }), [B.root, false, null]);
        assert.deepEqual(pick({ found: [A, X] }), [A.root, true, null]);
        // The chosen card is pulled: no silent change to another one of two
        assert.deepEqual(pick({ found: [A, B], selected: C.root }), [null, false, null]);
    });

    test('the card used last is preferred while it is there; gone, it counts as no card and is no problem', () => {
        const C = { root: '/media/c', board: 'tx16s' };
        assert.deepEqual(pick({ found: [A, C], folder: folder(C), templateId: 'horus' }), [C.root, true, null]);
        assert.equal(cardChoice({ found: [A, C], folder: folder(C) }).cards.length, 2);
        const gone = { root: C.root, board: null, code: 'NOT_FOUND' };
        assert.deepEqual(cardChoice({ folder: gone }), { cards: [], root: null, usable: false, problem: null });
        assert.deepEqual(pick({ found: [A], folder: gone, templateId: 'horus' }), [A.root, true, null]);
        // From another radio now: the one that fits
        assert.deepEqual(pick({ found: [A, B], folder: folder(B), templateId: 'horus' }), [A.root, true, null]);
    });

    test('a folder chosen by hand counts, and says what is wrong with it', () => {
        assert.deepEqual(pick({ folder: folder(A), byHand: true, templateId: 'horus' }), [A.root, true, null]);
        assert.deepEqual(pick({ folder: folder(B), byHand: true, templateId: 'horus' }), [B.root, false, null]);
        assert.deepEqual(pick({ folder: { root: '/home', board: null, code: 'NOT_EDGETX' }, byHand: true }), [null, false, 'NOT_EDGETX']);
    });
});

describe('search while the dialog is open', () => {
    const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

    test('looks at once and again after the interval, one round at a time, and ends with the dialog', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        try {
            const shown = [];
            const rounds = [];
            const watch = watchCards({ look: () => new Promise((resolve) => { rounds.push(resolve); }), show: (r) => shown.push(r) });
            assert.equal(rounds.length, 1);
            mock.timers.tick(10 * CARD_POLL_MS);
            assert.equal(rounds.length, 1);          // the first round is still out
            rounds[0]('one');
            await settle();
            mock.timers.tick(CARD_POLL_MS - 1);
            assert.equal(rounds.length, 1);
            mock.timers.tick(1);
            assert.deepEqual([shown, rounds.length], [['one'], 2]);
            watch.stop();
            rounds[1]('late');
            await settle();
            mock.timers.tick(10 * CARD_POLL_MS);
            assert.deepEqual([shown, rounds.length], [['one'], 2]);
        } finally {
            mock.timers.reset();
        }
    });

    test('another folder: look right away, the round under way is dropped; an error does not end the search', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        const error = mock.method(console, 'error', () => {});
        try {
            const shown = [];
            const rounds = [];
            const watch = watchCards({ look: () => new Promise((resolve, reject) => { rounds.push({ resolve, reject }); }), show: (r) => shown.push(r) });
            watch.again();
            rounds[1].resolve('new');
            rounds[0].resolve('old');
            await settle();
            assert.deepEqual(shown, ['new']);
            mock.timers.tick(CARD_POLL_MS);
            assert.equal(rounds.length, 3);
            rounds[2].reject(new Error('gone'));
            await settle();
            mock.timers.tick(CARD_POLL_MS);
            assert.equal(rounds.length, 4);
            assert.equal(error.mock.callCount(), 1);
            watch.stop();
            // nor does a result that cannot be shown
            let looks = 0;
            const broken = watchCards({ look: async () => { looks++; return 'card'; }, show: () => { throw new Error('draw'); } });
            await settle();
            mock.timers.tick(CARD_POLL_MS);
            assert.deepEqual([looks, error.mock.callCount()], [2, 2]);
            broken.stop();
        } finally {
            error.mock.restore();
            mock.timers.reset();
        }
    });
});

describe('writing', () => {
    const card = { ok: true, root: A.root, radioHash: 'h1' };
    const model = { canWrite: true, reasons: [], target: 'MODELS/model3.yml', yaml: 'a', needsConfirm: false, outdated: false };
    // infos, plans: one per listing, before and after the confirmation
    const run = async ({ infos = [card, card], plans = [model, model], yes = true, backup = { ok: true, dir: '/b' }, write = { ok: true, path: 'p' } } = {}) => {
        const steps = [];
        const result = await runCardWrite({
            inspect: async () => { steps.push('inspect'); return infos.shift(); },
            plan: () => plans.shift(),
            confirm: async () => { steps.push('confirm'); return yes; },
            backup: async (info) => { steps.push(`backup ${info.radioHash}`); return backup; },
            write: async (info, plan, saved) => { steps.push(`write ${info.radioHash} ${plan.target} ${plan.yaml} ${saved.dir}`); return write; },
        });
        return { status: result.status, steps, result };
    };

    test('confirmed: backup, then the confirmed model', async () => {
        const { status, steps, result } = await run();
        assert.equal(status, 'written');
        assert.deepEqual(steps, ['inspect', 'confirm', 'inspect', 'backup h1', 'write h1 MODELS/model3.yml a /b']);
        assert.deepEqual([result.backup.dir, result.write.path, result.info, result.plan], ['/b', 'p', card, model]);
    });

    test('locked or cancelled: nothing is touched', async () => {
        assert.deepEqual((await run({ plans: [{ ...model, canWrite: false, reasons: ['RADIO_MISMATCH'] }] })).steps, ['inspect']);
        assert.equal((await run({ plans: [null] })).status, 'locked');
        const no = await run({ yes: null });
        assert.deepEqual([no.status, no.steps], ['cancelled', ['inspect', 'confirm']]);
    });

    test('failure 3: card pulled or swapped, or the model changed while the dialog was open: neither backup nor write', async () => {
        const cases = {
            pulled: { infos: [card, { ok: false, code: 'NOT_FOUND', root: A.root }], plans: [model, { ...model, canWrite: false }] },
            'swapped, same folder': { infos: [card, { ...card, radioHash: 'h2' }] },
            'another folder': { infos: [card, { ...card, root: B.root }] },
            'another target': { plans: [model, { ...model, target: 'MODELS/model4.yml' }] },
            'another model': { plans: [model, { ...model, yaml: 'b' }] },
            'a new doubt about the switches': { plans: [model, { ...model, needsConfirm: true }] },
            'the FC has other modes now': { plans: [model, { ...model, outdated: true }] },
            'tab left': { plans: [model, null] },
        };
        for (const [name, options] of Object.entries(cases)) {
            const { status, steps } = await run(options);
            assert.deepEqual([status, steps], ['changed', ['inspect', 'confirm', 'inspect']], name);
        }
        // A doubt the pilot has confirmed is none
        const doubt = { ...model, needsConfirm: true, outdated: true };
        assert.equal((await run({ plans: [doubt, doubt] })).status, 'written');
    });

    test('pulled later: the failure of that step, nothing after it', async () => {
        const backup = await run({ backup: { ok: false, code: 'CARD_GONE' } });
        assert.deepEqual([backup.status, backup.steps.length, backup.result.backup.code], ['backupFailed', 4, 'CARD_GONE']);
        const write = await run({ write: { ok: false, code: 'CARD_CHANGED' } });
        assert.deepEqual([write.status, write.result.write.code, write.result.backup.dir], ['writeFailed', 'CARD_CHANGED', '/b']);
    });
});

describe('after writing', () => {
    test('the dialog says what "Reset session" on the radio does to the arm lock, in the note box', async () => {
        const seen = [];
        const finish = evaluate([tabSource('finishRadioWizardCardWrite')], {
            GUI: { log() {} }, radioWizardPlainMessage: (key) => key, radioWizardNotice: async (title, options) => { seen.push(options); },
        }, 'finishRadioWizardCardWrite');
        const plan = { placement: { storage: 'slots', position: 1, file: 'model00.yml' }, computed: { edgetx: { modelName: 'INAV' } } };
        await finish('Save', { status: 'written', plan, info: { ejectable: false }, backup: { dir: '/b' }, write: { path: '/r/MODELS/model00.yml' } });
        assert.deepEqual(seen.map((o) => [o.error, o.warning]), [[undefined, 'auxiliaryRadioWizardSdResetFlight']]);
    });
});

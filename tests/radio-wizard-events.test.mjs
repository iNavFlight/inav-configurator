/**
 * Modes & Radio Wizard: what the events of the tab start. initRadioWizard() and the dialogs of tabs/auxiliary.js and the
 * radio editor run as they are; what a test does not look at is a stand-in (helpers/tabSource.mjs).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newDraft } from '../js/radioWizardRadio.js';
import { tabSource as source, evaluateLoose, recordHandlers } from './helpers/tabSource.mjs';

const settle = () => new Promise((resolve) => { setImmediate(resolve); });
const event = { preventDefault() {} };
const lost = async () => { throw new Error('lost'); };

describe('opening the tab', () => {
    // The tab opened with the wizard on: its handlers, a log of the calls named in logged, and the state of the tab
    const open = (logged, more = {}) => {
        const { $, handlers } = recordHandlers();
        const log = [];
        const scope = { $, normalizeWizardState: () => ({ enabled: true }), radioWizardFailed: (err) => log.push(`failed: ${err.message}`), ...more };
        logged.forEach((name) => { scope[name] = (...args) => { log.push([name, ...args]); }; });
        evaluateLoose([source('initRadioWizard')], scope, 'initRadioWizard')({});
        log.length = 0;
        return { handlers, log, scope };
    };

    test('a choice or a dialog that fails is told', async () => {
        const { handlers, log } = open([], {
            chooseRadioWizardTransmitter: lost, chooseRadioWizardModel: lost, openRadioWizardControl: lost,
            createPointerDrag: () => ({ consumeClick: () => false }), positionEditActive: () => false,
        });
        const control = { attr: () => 'SA', val: () => 'x' };
        const avatar = '.tab-auxiliary .radio-wizard-avatar';
        for (const name of ['#radio-wizard-transmitter change', '#radio-wizard-model change', `${avatar} click .editable`, `${avatar} keydown .editable`]) {
            handlers[name].call(control, { ...event, key: 'Enter' });
            await settle();
            assert.deepEqual(log.splice(0), ['failed: lost'], name);
        }
    });

    test('every button runs its own action, all through the one that allows one at a time', () => {
        const ACTIONS = {
            'apply-fc': 'applyRadioWizardToFc', 'apply-radio': 'applyRadioWizardToRadio', load: 'loadRadioWizardFromRadio',
            'custom-save': 'saveRadioWizardCustom', 'load-file': 'loadRadioWizardFromFile', reset: 'resetRadioWizardChanges',
        };
        const { handlers, log } = open(['runRadioWizardAction'], Object.fromEntries(Object.values(ACTIONS).map((name) => [name, name])));
        for (const [button, action] of Object.entries(ACTIONS)) {
            const link = {};
            handlers[`.tab-auxiliary .radio-wizard-${button} click`].call(link, event);
            assert.deepEqual(log.splice(0), [['runRadioWizardAction', link, action]], button);
        }
    });

    test('the model name: typing sets the state and the dropdown, leaving the field stores it', () => {
        const { handlers, log, scope } = open(['saveRadioWizardSetup', 'renderRadioWizardCustom', 'renderRadioWizard'], { setCustomName: (_, name) => ({ setup: name }) });
        handlers['#radio-wizard-custom-name input'].call({ val: () => 'Glider' });
        assert.deepEqual([scope.radioWizardSetup, log.splice(0)], ['Glider', [['renderRadioWizardCustom']]]);
        handlers['#radio-wizard-custom-name change']();
        assert.deepEqual(log, [['saveRadioWizardSetup']]);
    });

    test('Edit Physical Switch Positions: on with its button, not while an action or a dialog runs', () => {
        for (const [busy, dialog, mode] of [[false, null, 'own-a'], [true, null, null], [false, {}, null]]) {
            const { handlers, scope } = open([], { radioWizardTemplateId: () => 'own-a', isCustomRadio: () => true, togglePositionEdit: (_, id, own) => own && id });
            Object.assign(scope, { radioWizardBusy: busy, radioWizardTabDialog: dialog });
            handlers['.tab-auxiliary .radio-wizard-avatar click .radio-wizard-positions-edit'](event);
            assert.equal(scope.radioWizardPositionEdit, mode);
        }
    });

    test('what the FC holds is unread at every opening and read again', () => {
        const READS = {
            RangeLogic: 'radioWizardRangeLogic', Arming: 'radioWizardArming', Adjustments: 'radioWizardAdjustments',
            RssiChannel: 'radioWizardRssiChannel', SettingChannels: 'radioWizardSettingChannels', Osd: 'radioWizardOsd', VideoSystems: 'radioWizardVideo',
        };
        const read = [];
        const before = Object.fromEntries(Object.values(READS).map((name) => [name, 'of the FC before']));
        const readers = Object.fromEntries(Object.keys(READS).map((what) => [`loadRadioWizard${what}`, () => { read.push(what); }]));
        const { scope } = open([], { ...before, ...readers });
        assert.deepEqual([read.sort(), Object.values(READS).filter((name) => scope[name] !== null)], [Object.keys(READS).sort(), []]);
    });
});

test('the folder dialog of the card question and the save of Camber and Butterfly tell their failure too', async () => {
    const failed = [];
    const { $, handlers } = recordHandlers();
    const scope = {
        $, radioWizardFailed: (err) => failed.push(err.message), dialog: { showOpenDialog: lost }, runTriggerSave: lost,
        cardChoice: () => ({ cards: [], usable: false, root: null }), radioWizardAsk: async (_, opened) => { opened({ enable() {} }); return null; },
    };
    await evaluateLoose([source('askRadioWizardCard')], scope, 'askRadioWizardCard')('Save', null);
    Object.entries(handlers).filter(([name]) => name.endsWith(' click')).forEach(([, click]) => click(event));
    await settle();
    evaluateLoose([source('runGliderSave')], scope, 'runGliderSave')({}, {});
    await settle();
    assert.deepEqual(failed, ['lost', 'lost']);
});

// radioWizardArmNotice() itself: radio-arm-step.test.mjs
describe('ARM on a slow element is told after a change, never before it is taken', () => {
    const scope = (log, more) => ({
        radioWizardShown: true, radioWizardBusy: false, radioWizardTabDialog: null, armOnSlowElement: () => ['places before'],
        setRadioWizardAssignment: (next) => log.push(['set', next]), radioWizardArmNotice: async (before) => { log.push(['notice', before]); },
        focusRadioWizardControl: () => log.push(['focus']), wizardModelPreset: () => null, ...more,
    });

    test('from the dialog of a control', async () => {
        const log = [];
        await evaluateLoose([source('openRadioWizardControl')], scope(log, {
            $: recordHandlers().$, openControl: () => ({ kind: 'knob', knobs: {} }), avatarElement: () => ({}), TEMPLATES: {}, applyControl: () => ({ status: 'changed', state: 'next' }),
            radioWizardAsk: async () => true, radioWizardKnobSelect: recordHandlers().$.bind(null, '<select>'),
        }), 'openRadioWizardControl')('S1');
        assert.deepEqual(log, [['set', 'next'], ['notice', ['places before']], ['focus']]);
    });

    test('with a model from the card: wherever ARM was before', async () => {
        const log = [];
        const { $, handlers } = recordHandlers();
        await evaluateLoose([source('loadRadioWizardFromRadio')], scope(log, {
            $, radioWizardEthosShown: () => false, askRadioWizardCard: async () => '/card',
            radioWizardMainCall: async () => ({ ok: true, models: [{ file: 'model1.yml' }], text: 'model' }), radioWizardLoadInput: () => 'input', loadRadioModel: () => ({ state: 'done' }),
            radioWizardAsk: async (_, opened) => {
                opened({ enable() {} });
                await handlers['<select> change'].call({ val: () => 'model1.yml' });
                return true;
            },
            editKey: () => 'same', applyLoaded: () => 'loaded',
        }), 'loadRadioWizardFromRadio')('Load');
        assert.deepEqual(log, [['set', 'loaded'], ['notice', []]]);
    });
});

test('the name of a radio of the pilot\'s own: typing updates the buttons and the dropdown, leaving the field stores it', () => {
    const editor = readFileSync(new URL('../js/radioWizardRadioEditor.js', import.meta.url), 'utf8').replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
    const { $, handlers } = recordHandlers();
    const log = [];
    const env = { $root: $('root'), text: String, help: String, radios: () => [], modelCount: () => 0, persist: (edit) => log.push(['persist', edit.draft]), changed: () => log.push('changed') };
    evaluateLoose([editor], { $, env, setRadioName: (_, name) => name }, 'createRadioEditor(env)').open({ draft: newDraft() });
    log.length = 0;
    handlers['<input type="text" spellcheck="false"> input'].call({ val: () => 'Trainer' });
    assert.deepEqual(log.splice(0), ['changed']);
    handlers['<input type="text" spellcheck="false"> change']();
    assert.deepEqual(log, [['persist', 'Trainer']]);
});

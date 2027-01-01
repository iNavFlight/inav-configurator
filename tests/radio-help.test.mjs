#!/usr/bin/env node
/**
 * Help icons of the Modes tab: a tooltip goes with its icon. "Reset changes" asks before it deletes. The Air Brakes
 * category has only rows that do something.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resetModelChanges } from '../js/radioWizardCustom.js';
import { editKey } from '../js/radioWizardEdit.js';
import { wizardModelPreset } from '../js/radioWizard.js';
import { normalizeWizardSetup } from '../js/radioWizardPanel.js';
import { presetModel } from '../js/radioWizardKnobs.js';
import { BOX } from '../js/radioSetup/index.js';
import { CAMBER_BOXES } from '../js/gliderTriggers.js';
import { tabSource as source, tabBlock as block, evaluate } from './helpers/tabSource.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const en = JSON.parse(read('locale/en/messages.json'));
const gui = read('js/gui.js');

test('help of the in-flight tuning: over the drawing, only with the preset that has it', () => {
    const part = block(/^ {4}if \(computed\.edgetx\.tuning\) \{[\s\S]*?^ {4}\}/m);
    const shown = (tuning) => {
        const added = [];
        const face = { first: () => face, append: (icon) => added.push(icon) };
        evaluate([part], { computed: { edgetx: { tuning } }, $: () => face, GUI: { helpIcon: (key) => key } }, 'null');
        return added;
    };
    const tuningOf = (preset) => presetModel({ transmitter: 'horus', preset, linkChannels: 12, modelName: 'A', rcmap: 'AETR' }).edgetx.tuning;
    assert.deepEqual(shown(tuningOf('maidenTuning')), ['auxiliaryRadioWizardTuningHelp']);
    assert.deepEqual([shown(tuningOf('flightNav')), shown(undefined)], [[], []]);   // undefined: the Custom model
});

describe('GUI.helpIcon(): the static icon with its tooltip', () => {
    // An icon as jQuery has it, and the tooltips made for it
    const setup = () => {
        const log = [];
        const icon = () => {
            const own = { data: {}, on: {}, attrs: {} };
            const $icon = {
                own,
                attr(name, value) { own.attrs[name] = value; return $icon; },
                data(name, value) { if (value === undefined) return own.data[name]; own.data[name] = value; return $icon; },
                on(name, handler) { own.on[name] = handler; return $icon; },
                jBox(type, options) {
                    log.push(`${type} ${options.position.x}`);
                    return { close: (o) => log.push(`close ${o.ignoreDelay}`), destroy: () => log.push('destroy') };
                },
            };
            return $icon;
        };
        const made = [];
        const scope = { i18n: { getMessage: (key) => `text ${key}` }, GUI_control: { prototype: {} }, $: (what) => { if (what.own) return what; made.push(what); return icon(); } };
        const part = (pattern) => pattern.exec(gui)[0];
        const helpIcon = evaluate([part(/^function helpTooltip[\s\S]*?^}/m), part(/^GUI_control\.prototype\.helpIcon = [\s\S]*?^};/m)], scope, 'GUI_control.prototype.helpIcon');
        const each = part(/ {8}if \(!\$\(this\)\.data\('helpIcon'\)\) \{[\s\S]*?\n {8}\}/);
        const ready = evaluate([part(/^function helpTooltip[\s\S]*?^}/m), `function each() {\n${each}\n}`], scope, 'each');
        return { log, made, icon, helpIcon, ready };
    };

    test('the element of the HTML files, its text and one tooltip, also when content_ready() comes later', () => {
        const t = setup();
        const $icon = t.helpIcon('someHelp');
        assert.deepEqual([t.made, $icon.own.attrs], [['<div class="helpicon cf_tip"></div>'], { title: 'text someHelp' }]);
        assert.deepEqual(t.log, ['Tooltip right']);
        t.ready.call($icon);
        assert.equal(t.log.length, 1);
        t.ready.call(t.icon());   // a static one gets its own
        assert.equal(t.log.length, 2);
    });

    test('the tooltip closes and goes when the icon is removed', () => {
        const t = setup();
        t.helpIcon('someHelp').own.on.remove();
        assert.deepEqual(t.log, ['Tooltip right', 'close true', 'destroy']);
    });
});

describe('"Reset changes" asks first', () => {
    const KNOBS = { S2: { steps: [BOX.BEEPER, null] } };
    const custom = { transmitter: 'horus', model: 'assignment', setup: normalizeWizardSetup({ overrides: { horus: { SB: { 0: BOX.BEEPER } } } }), knobs: { horus: KNOBS }, customs: {} };
    const preset = { ...custom, model: 'maidenTuning', setup: normalizeWizardSetup({}) };

    // answer: of the pilot; during: what happens to the state while the question is open
    const reset = async (state, { answer = true, during = (now) => now, left = false } = {}) => {
        const t = { now: state, asked: [], told: [] };
        const run = evaluate(['let radioWizardShown = true;', source('radioWizardCancelOr'), source('resetRadioWizardChanges')], {
            resetModelChanges, editKey, wizardModelPreset, radioWizardAssignment: () => t.now, setRadioWizardAssignment: (next) => { t.now = next; },
            radioWizardPlainMessage: (key) => { assert.ok(en[key], key); return key; },
            radioWizardAsk: async (options) => { t.asked.push(options); t.now = during(t.now); if (left) t.leave(); return answer; },
            radioWizardNotice: async (_, options) => { t.told.push(options.error); },
        }, '{ run: resetRadioWizardChanges, leave: () => { radioWizardShown = false; } }');
        t.leave = run.leave;
        await run.run('Reset changes');
        return t;
    };

    test('yes: the changes and all knobs of the radio go, the question says so for the model shown', async () => {
        const t = await reset(custom);
        assert.deepEqual([t.now.setup.overrides.horus, t.now.knobs.horus, t.told], [{}, {}, []]);
        assert.deepEqual([t.asked[0].intro, t.asked[0].notes], ['auxiliaryRadioWizardResetCustom', ['auxiliaryRadioWizardResetKnobs']]);
        assert.deepEqual(t.asked[0].buttons.map((b) => [b.label, b.value]), [['auxiliaryRadioWizardDialogCancel', null], ['auxiliaryRadioWizardReset', true]]);
        // a preset with nothing but knobs: they are in every model
        const p = await reset(preset);
        assert.deepEqual([p.asked[0].intro, p.now.knobs.horus], ['auxiliaryRadioWizardResetPreset', {}]);
        ['Custom', 'Preset', 'Knobs'].forEach((key) => assert.ok(en[`auxiliaryRadioWizardReset${key}`]?.message));
    });

    test('no, or the tab left: nothing changes', async () => {
        assert.equal((await reset(custom, { answer: null })).now, custom);
        assert.equal((await reset(custom, { left: true })).now, custom);
    });

    test('nothing to delete: no question', async () => {
        const empty = { ...custom, setup: normalizeWizardSetup({}), knobs: { horus: {} } };
        const t = await reset(empty);
        assert.deepEqual([t.asked, t.now === empty], [[], true]);
        // changes of the Custom model are not those of the preset shown
        assert.equal((await reset({ ...custom, model: 'flightNav', knobs: { horus: {} } })).asked.length, 0);
    });

    test('another radio or model shown meanwhile: nothing is reset, and that is said', async () => {
        for (const change of [{ transmitter: 'pocket' }, { model: 'flightNav' }]) {
            const other = { ...custom, ...change, knobs: { horus: KNOBS, pocket: { S1: { steps: [BOX.BEEPER, null] } } } };
            const t = await reset(custom, { during: () => other });
            assert.deepEqual([t.now === other, t.told], [true, ['auxiliaryRadioWizardControlStale']], JSON.stringify(change));
        }
    });

    test('its button is locked while there is nothing to delete', () => {
        const locked = (state) => {
            const set = {};
            evaluate([block(/^ {4}\$\('\.tab-auxiliary \.radio-wizard-reset'\)\.toggleClass\(.*$/m)],
                { $: () => ({ toggleClass: (name, on) => { set[name] = on; } }), resetModelChanges, radioWizardAssignment: () => state }, 'null');
            return set.disabled;
        };
        assert.deepEqual([locked(custom), locked({ ...custom, setup: normalizeWizardSetup({}), knobs: { horus: {} } })], [false, true]);
    });
});

test('Air Brakes has the Butterfly row only: no SPOILERS, no GLIDER LAND ASSIST', () => {
    const read = { gateMissing: false };
    const rows = [];
    const $body = { first: () => $body, children: () => $body, remove: () => $body, append: (all) => rows.push(...all) };
    const render = evaluate([source('insertGliderRows'), source('renderGliderTriggers')], {
        glider: { shown: true, read, model: { camber: {}, butterfly: {} } }, withoutFailsafeGate: (given) => given.gateMissing, gliderNoteRow: (key) => key, $: () => $body, CAMBER_BOXES, interval: { add() {} }, pollGliderStatus: null, GLIDER_STATUS_INTERVAL_MS: 1,
        gliderSection: (key) => `[${key}]`, buildGliderCamberBox: (box) => box, buildGliderButterflyBox: () => 'butterfly', gliderBox: (key) => key,
        gliderInsertAnchor: () => [], updateGliderLimits: () => {},
    }, 'renderGliderTriggers');
    render();
    assert.deepEqual(rows, ['[camber]', 'speed', 'neutral', 'thermal', '[airBrakes]', 'butterfly']);
    // from an older Servo Wizard: the hint comes below the first header
    read.gateMissing = true;
    rows.length = 0;
    render();
    assert.deepEqual(rows.slice(0, 3), ['[camber]', 'auxiliaryGliderNoFailsafeGate', 'speed']);
    for (const text of ['Mode', 'Help']) {
        assert.deepEqual(Object.keys(en).filter((key) => key.startsWith(`auxiliaryGlider${text}_`)).sort(), ['butterfly', 'neutral', 'speed', 'thermal'].map((box) => `auxiliaryGlider${text}_${box}`));
    }
});

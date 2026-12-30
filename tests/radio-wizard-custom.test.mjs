/**
 * Custom models of the Modes & Radio Wizard (js/radioWizardCustom.js) and the end of the stages: names, saving,
 * overwriting, removing, choosing in the Model dropdown, a store from the time of the stages, a preset turned into a
 * Custom model, a model loaded from the radio, and the name in the EdgeTX file; saved preset models (a preset with the
 * pilot's knobs under a name) and the model row of tabs/auxiliary.html. No DOM.
 *
 * Expected values by hand: model name lengths from js/radioSetup/edgetxModel.js EDGETX_BOARDS (X10 15, GX12 and Pocket
 * 10 characters, EdgeTX v2.12.5 yaml_datastructs_*), the characters EdgeTX keeps (letters, digits, space, _ . + # -),
 * stage cells from js/radioSetup/profiles.js, Horus ranges as in tests/radio-wizard-panel.test.mjs (3-pos edges
 * 900 / 1250 / 1750 / 2100, 2-pos and momentary 900 / 1500 / 2100; channels SF 5, SA 6, SD 7, SB 8, SC 9, SE 10,
 * SG 11, SH 12).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BOX, STAGES, TEMPLATES, PRESET_STAGE } from '../js/radioSetup/index.js';
import { normalizeKnobs } from '../js/radioSetup/knobs.js';
import { normalizeName } from '../js/radioSetup/util.js';
import { normalizeWizardSetup, foldStage, buildWizardView } from '../js/radioWizardPanel.js';
import { assignmentModel, presetModel } from '../js/radioWizardKnobs.js';
import { openControl, applyControl, applyLoaded, presetToCustom, presetChangesOf, modeAfterLaunch, groundMotorMode } from '../js/radioWizardEdit.js';
import { loadRadioModel } from '../js/radioWizardLoad.js';
import {
    RADIO_WIZARD_CUSTOM_STORE_KEY, CUSTOM_SAVED_PREFIX, customNameMax, customNameProblem, normalizeCustomModels, customStoreValue,
    findCustom, linkCustoms, linkedCustom, customUnsaved, modelChoices, chooseModel, setCustomName, customModelName, planCustomSave, saveCustom,
    linkedPreset, linkedModel, presetUnsaved, modelUnsaved, lostChanges, customNameText, resetModelChanges, suggestedModelName, withoutSuggestedName,
} from '../js/radioWizardCustom.js';
import { wizardModelPreset as wizardPreset } from '../js/radioWizard.js';
import { presetShownOverrides } from '../js/radioWizardPreset.js';

const {
    BEEPER, BLACKBOX, NAV_ALTHOLD, NAV_CRUISE, NAV_WP, NAV_POSHOLD, NAV_LAUNCH, NAV_RTH, OSD_ALT_1, OSD_ALT_2, OSD_ALT_3, MULTI_FUNCTION, MISSION_CHANGE,
    ARM, ANGLE, MANUAL, AUTO_LEVEL_TRIM, AUTO_TUNE, SERVO_AUTOTRIM,
} = BOX;

const r = (id, aux, start, end) => ({ id, auxChannelIndex: aux, range: { start, end } });
const key = (x) => `${x.auxChannelIndex}:${x.range.start}:${x.id}`;
const sorted = (list) => [...list].sort((a, b) => (key(a) < key(b) ? -1 : 1));

// The pilot's state as the tab keeps it
const state = (more = {}) => ({
    transmitter: 'horus', model: 'assignment', ...more,
    setup: linkCustoms(normalizeWizardSetup(more.setup || {}), normalizeCustomModels(more.customs || {})),
    knobs: normalizeKnobs(more.knobs || {}),
    customs: normalizeCustomModels(more.customs || {}),
});
const GLIDER = { name: 'Glider', overrides: { SB: { 0: BEEPER } }, knobs: { S1: { steps: [OSD_ALT_1, null] } } };
const TRAINER = { name: 'Trainer', overrides: { SC: { 2: NAV_ALTHOLD } }, knobs: {} };
const withGlider = (more = {}) => state({
    customs: { horus: [GLIDER, TRAINER] },
    setup: { overrides: { horus: GLIDER.overrides }, names: { horus: 'Glider' }, saved: { horus: 'Glider' } },
    knobs: { horus: GLIDER.knobs },
    ...more,
});
const COMMON = { servoChannels: [], conditionChannels: [], linkChannels: 12 };

describe('the suggested name: craft name and preset', () => {
    const DNA = '3D BLACKBOX DNA';
    const shown = (transmitter, model, craftName = DNA) => customNameText({ ...state({ transmitter, model }), craftName });

    test('every radio: only the craft name is cut, the prefix stays, no space twice or at the end', () => {
        for (const id of Object.keys(TEMPLATES)) {
            const long = customNameMax(id) === 15;
            assert.ok(long || customNameMax(id) === 10, id);
            assert.deepEqual(['maidenTuning', 'flightNav', 'assignment'].map((model) => shown(id, model)),
                long ? ['MT 3D BLACKBOX', 'FN 3D BLACKBOX', DNA] : ['MT 3D BLAC', 'FN 3D BLAC', '3D BLACKBO'], id);
            for (let n = 1; n <= 20; n++) {
                for (const model of ['maidenTuning', 'flightNav', 'assignment']) {
                    const name = shown(id, model, 'A B CD EFG HIJK LMNOP'.slice(0, n));
                    assert.ok(planCustomSave({ ...state({ transmitter: id, model }) }, name).ok, name);
                    assert.doesNotMatch(name, /  |^ | $/);
                }
            }
        }
        assert.equal(shown('horus', 'maidenTuning', ' Fl\u00fcgel  1 '), 'MT Fl_gel 1');
        assert.deepEqual(['', '   ', undefined].map((craft) => suggestedModelName({ ...state({ model: 'flightNav' }), craftName: craft })), ['', '', '']);
    });

    test('follows the preset and the radio; a name of the pilot stays, an emptied field has the suggestion again', () => {
        const start = { ...state({ transmitter: 'gx12', model: 'maidenTuning' }), craftName: DNA };
        const fn = chooseModel(start, 'flightNav').state;
        assert.equal(customModelName(fn), 'FN 3D BLAC');
        assert.equal(customModelName({ ...fn, transmitter: 'tx16smk3' }), 'FN 3D BLACKBOX');
        const own = setCustomName(fn, 'Blacky');
        assert.equal(customModelName(chooseModel(own, 'maidenTuning').state), 'Blacky');
        // the name belongs to that radio: another one has its own, and it is there again on the way back
        assert.equal(customModelName({ ...own, transmitter: 'tx16smk3' }), 'FN 3D BLACKBOX');
        assert.equal(customModelName(setCustomName(own, '  ')), 'FN 3D BLAC');
        // the suggestion typed is no name of the pilot
        assert.deepEqual(setCustomName(own, 'FN 3D BLAC').setup.presetNames.gx12, '');
    });

    test('is no unsaved change, and nothing is lost with it; saved it is the name of the model', () => {
        for (const model of ['maidenTuning', 'flightNav', 'assignment']) {
            const start = { ...state({ model }), craftName: DNA };
            assert.equal(modelUnsaved(start), false, model);
            assert.equal(chooseModel(start, model === 'flightNav' ? 'maidenTuning' : 'flightNav').discards, false);
            const saved = saveCustom(start, planCustomSave(start, customNameText(start)).name);
            assert.equal(modelUnsaved(saved), false);
            // on the next aircraft the saved model is still that model
            const next = withoutSuggestedName({ ...saved, craftName: 'Other' });
            assert.deepEqual([customModelName(next), modelUnsaved(next)], [customModelName(start), false]);
            assert.equal(modelUnsaved({ ...setCustomName(saved, ''), craftName: 'Other' }), true);
        }
    });
});

describe('names', () => {
    test('white space: ends dropped, runs as one space', () => {
        assert.equal(normalizeName('  My \t Glider\n '), 'My Glider');
        assert.equal(normalizeName(undefined), '');
        assert.equal(normalizeName(null), '');
    });

    test('failure 4: longest name per radio; too long, characters EdgeTX does not keep, empty', () => {
        assert.deepEqual([customNameMax('horus'), customNameMax('gx12'), customNameMax('pocket'), customNameMax('taranis')], [15, 10, 10, 0]);
        assert.equal(customNameProblem('horus', 'Glider 2.0_A+#-'), null);                     // 15, every allowed kind
        assert.deepEqual(customNameProblem('horus', 'Glider 2.0_A+#-x'), { code: 'TOO_LONG', params: ['15'] });
        assert.equal(customNameProblem('gx12', 'LongGlider'), null);                           // 10
        assert.deepEqual(customNameProblem('gx12', 'LongGlider1'), { code: 'TOO_LONG', params: ['10'] });
        assert.deepEqual(customNameProblem('pocket', ' Wing/2:ok/ '), { code: 'CHARS', params: ['/ :'] });
        assert.deepEqual(customNameProblem('horus', 'Glider ü'), { code: 'CHARS', params: ['ü'] });
        assert.deepEqual(customNameProblem('horus', ' \t '), { code: 'EMPTY', params: [] });
        assert.deepEqual(customNameProblem('horus', ''), { code: 'EMPTY', params: [] });
        // Counted after the white space is cleaned
        assert.equal(customNameProblem('gx12', '  Long   Wing  '), null);
        // Every code has its text
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        ['EMPTY', 'TOO_LONG', 'CHARS'].forEach((code) => assert.ok(messages[`auxiliaryRadioWizardName_${code}`], code));
    });
});

describe('the store', () => {
    test('failure 3: garbage and models of a template that is gone are not offered, nothing breaks', () => {
        const empty = { horus: [], gx12: [], pocket: [], tx16smk3: [], tx15: [], t15: [], boxer: [] };
        [undefined, null, 'x', 7, [], { horus: 'x' }, { horus: [null, 3, 'x', [], {}, { name: 5 }, { name: '   ' }] }].forEach((stored) => {
            assert.deepEqual(normalizeCustomModels(stored), empty, JSON.stringify(stored));
        });
        const stored = {
            horus: [
                { name: ' Glider ', overrides: { SB: { 0: BEEPER }, SF: { 1: BEEPER }, SX: { 0: BEEPER } }, knobs: { S1: { steps: [OSD_ALT_1, null] }, XX: { channel: 9 } } },
                { name: 'glider', overrides: { SC: { 0: BEEPER } } },          // same name, other case: the first one stays
                { name: 'Wing', overrides: 'x', knobs: [] },
            ],
            taranis: [{ name: 'Old', overrides: {} }],
        };
        assert.deepEqual(normalizeCustomModels(stored), {
            horus: [
                // (SF Down, the core ARM cell, is kept: the core is no lock)
                { name: 'Glider', overrides: { SB: { 0: BEEPER }, SF: { 1: BEEPER } }, knobs: { S1: { steps: [OSD_ALT_1, null] } } },
                { name: 'Wing', overrides: {}, knobs: {} },
            ],
            gx12: [],
            pocket: [],
            tx16smk3: [],
            tx15: [],
            t15: [],
            boxer: [],
        });
        // What goes back into the store keeps the template this configurator does not know
        const customs = normalizeCustomModels(stored);
        assert.deepEqual(customStoreValue(customs, stored), { taranis: [{ name: 'Old', overrides: {} }], ...customs });
        assert.deepEqual(customStoreValue(customs, 'x'), customs);
        assert.equal(RADIO_WIZARD_CUSTOM_STORE_KEY, 'radioWizardCustomModels');
    });

    test('a name the radio would not take as it is stays usable; only saving under it is refused', () => {
        const customs = normalizeCustomModels({ gx12: [{ name: 'A very long name', overrides: {} }] });
        assert.deepEqual(customs.gx12.map((e) => e.name), ['A very long name']);
        const s = state({ transmitter: 'gx12', customs: { gx12: [{ name: 'A very long name', overrides: {} }] }, setup: { names: { gx12: 'A very long name' }, saved: { gx12: 'A very long name' } } });
        assert.deepEqual(planCustomSave(s, s.setup.names.gx12), { ok: false, code: 'TOO_LONG', params: ['10'] });
    });

    test('the link to a saved model: gone -> none, other case -> its stored name', () => {
        const customs = normalizeCustomModels({ horus: [GLIDER] });
        assert.deepEqual(linkCustoms({ saved: { horus: 'gone', gx12: null, pocket: 'GLIDER' } }, customs).saved, { horus: null, gx12: null, pocket: null });
        assert.deepEqual(linkCustoms({ saved: { horus: ' GLIDER ' } }, customs).saved, { horus: 'Glider' });
        assert.equal(findCustom(customs, 'horus', 'glider  '), customs.horus[0]);
        assert.equal(findCustom(customs, 'gx12', 'Glider'), null);
    });
});

describe('saving', () => {
    test('a new name: saved for this template only, the Custom model becomes a copy of it', () => {
        const s = setCustomName(state({ setup: { overrides: { horus: { SC: { 0: BEEPER } } } }, knobs: { horus: { S2: { steps: [OSD_ALT_2, null] } } } }), '  My   Wing ');
        assert.equal(s.setup.names.horus, '  My   Wing ');
        const plan = planCustomSave(s, s.setup.names.horus);
        assert.deepEqual(plan, { ok: true, name: 'My Wing', overwrites: null });
        const next = saveCustom(s, plan.name);
        assert.deepEqual(next.customs, {
            horus: [{ name: 'My Wing', overrides: { SC: { 0: BEEPER } }, knobs: { S2: { steps: [OSD_ALT_2, null] } } }], gx12: [], pocket: [],
            tx16smk3: [], tx15: [], t15: [], boxer: [],
        });
        assert.deepEqual([next.setup.names.horus, next.setup.saved.horus, next.model, customUnsaved(next)], ['My Wing', 'My Wing', 'assignment', false]);
        // A copy, not the same object: a later change of the Custom model does not reach the saved one
        assert.notEqual(next.customs.horus[0].overrides, next.setup.overrides.horus);
        assert.deepEqual(modelChoices({ ...next, transmitter: 'gx12' }).choices.filter((c) => c.kind === 'saved'), []);
    });

    test('failure 2: the same name in another case or spacing is the same model and needs the question', () => {
        const s = setCustomName(withGlider({ setup: { overrides: { horus: { SE: { 0: BEEPER } } } } }), ' gLiDeR ');
        assert.deepEqual(planCustomSave(s, s.setup.names.horus), { ok: true, name: 'gLiDeR', overwrites: 'Glider' });
        const next = saveCustom(s, 'gLiDeR');
        // Replaced in its place, under the new spelling; the other one stays
        assert.deepEqual(next.customs.horus.map((e) => [e.name, e.overrides]), [['gLiDeR', { SE: { 0: BEEPER } }], ['Trainer', TRAINER.overrides]]);
        assert.deepEqual(next.setup.saved.horus, 'gLiDeR');
        // Under the name of another saved model: that one is asked for
        assert.deepEqual(planCustomSave(withGlider(), 'TRAINER').overwrites, 'Trainer');
    });

    test('nothing to save: empty name, no template; a preset is saved by the same rules', () => {
        assert.deepEqual(planCustomSave(state(), '  '), { ok: false, code: 'EMPTY', params: [] });
        assert.deepEqual(planCustomSave(state({ model: 'flightNav' }), 'Glider'), { ok: true, name: 'Glider', overwrites: null });
        assert.equal(planCustomSave(state({ transmitter: 'nv14' }), 'Glider'), null);
    });
});

describe('the Model dropdown', () => {
    test('Custom, the saved models of this transmitter by name, the presets', () => {
        const s = state({ customs: { horus: [TRAINER, { ...GLIDER, name: 'arrow' }, GLIDER], gx12: [{ name: 'Other', overrides: {} }] } });
        assert.deepEqual(modelChoices(s), {
            choices: [
                { value: 'assignment', kind: 'custom', group: 'custom', name: null, preset: null, changed: false },
                { value: 'saved:arrow', kind: 'saved', group: 'custom', name: 'arrow', preset: null, changed: false },
                { value: 'saved:Glider', kind: 'saved', group: 'custom', name: 'Glider', preset: null, changed: false },
                { value: 'saved:Trainer', kind: 'saved', group: 'custom', name: 'Trainer', preset: null, changed: false },
                { value: 'maidenTuning', kind: 'preset', group: 'preset', name: null, preset: 'maidenTuning', changed: false },
                { value: 'flightNav', kind: 'preset', group: 'preset', name: null, preset: 'flightNav', changed: false },
            ],
            value: 'assignment',
        });
        assert.equal(CUSTOM_SAVED_PREFIX, 'saved:');
        assert.equal(modelChoices(withGlider()).value, 'saved:Glider');
        assert.equal(modelChoices(withGlider({ model: 'maidenTuning' })).value, 'maidenTuning');
        assert.deepEqual(modelChoices(state({ transmitter: 'nv14' })), { choices: [], value: null });
    });

    test('failure 1: a saved model changed, then another transmitter or model chosen', () => {
        const s = withGlider();
        assert.equal(customUnsaved(s), false);
        const view = assignmentModel({ ...COMMON, transmitter: 'horus', overrides: s.setup.overrides.horus, knobs: s.knobs.horus }).view;
        const changed = applyControl(s, openControl(s, view, 'SC'), { 0: String(BLACKBOX) }).state;
        assert.equal(customUnsaved(changed), true);
        assert.equal(modelChoices(changed).choices.find((c) => c.name === 'Glider').changed, true);
        // Another transmitter: its own Custom model; back again, the changes are still there and still marked
        const gx12 = chooseModel({ ...changed, transmitter: 'gx12' }, 'assignment').state;
        const back = { ...gx12, transmitter: 'horus' };
        assert.deepEqual(back.setup.overrides.horus, { SB: { 0: BEEPER }, SC: { 0: BLACKBOX } });
        assert.equal(modelChoices(back).choices.find((c) => c.name === 'Glider').changed, true);
        // A preset and back to the same saved model: nothing asked, the changes stay
        const preset = chooseModel(changed, 'flightNav');
        assert.deepEqual([preset.discards, preset.state.model, preset.state.setup], [false, 'flightNav', changed.setup]);
        const again = chooseModel(preset.state, 'saved:Glider');
        assert.deepEqual([again.discards, again.state.model, again.state.setup.overrides.horus], [false, 'assignment', { SB: { 0: BEEPER }, SC: { 0: BLACKBOX } }]);
        // Another saved model: it would discard the changes, so the tab asks; what it would show is the other one
        const other = chooseModel(changed, 'saved:trainer');
        assert.equal(other.discards, true);
        assert.deepEqual([other.state.setup.overrides.horus, other.state.knobs.horus, other.state.setup.names.horus, other.state.setup.saved.horus],
            [TRAINER.overrides, {}, 'Trainer', 'Trainer']);
        assert.equal(changed.setup.overrides.horus.SC[0], BLACKBOX);   // the state before is untouched
        // Without changes nothing is asked
        assert.equal(chooseModel(s, 'saved:Trainer').discards, false);
    });

    test('a changed name or knob counts as a change too', () => {
        assert.equal(customUnsaved(setCustomName(withGlider(), 'Glider ')), false);
        assert.equal(customUnsaved(setCustomName(withGlider(), 'Glider2')), true);
        assert.equal(customUnsaved(withGlider({ knobs: { horus: {} } })), true);
    });

    test('Custom: no copy any more and no name, the cells stay; nothing is lost, nothing asked', () => {
        const changed = withGlider({ setup: { overrides: { horus: { SB: { 0: BLACKBOX } } }, names: { horus: 'Glider' }, saved: { horus: 'Glider' } } });
        const custom = chooseModel(changed, 'assignment');
        assert.deepEqual([custom.discards, custom.state.setup.overrides.horus, custom.state.setup.names.horus, custom.state.setup.saved.horus],
            [false, { SB: { 0: BLACKBOX } }, '', null]);
        assert.equal(custom.state.customs, changed.customs);
    });

    test('a Custom model that was never saved: replacing it asks, when there is anything to lose', () => {
        assert.equal(chooseModel(state({ customs: { horus: [GLIDER] } }), 'saved:Glider').discards, false);
        assert.equal(chooseModel(state({ customs: { horus: [GLIDER] }, setup: { overrides: { horus: { SC: { 0: BEEPER } } } } }), 'saved:Glider').discards, true);
        assert.equal(chooseModel(state({ customs: { horus: [GLIDER] }, setup: { names: { horus: 'x' } } }), 'saved:Glider').discards, true);
        assert.equal(chooseModel(state({ customs: { horus: [GLIDER] }, knobs: { horus: { S1: { channel: 9 } } } }), 'saved:Glider').discards, true);
        // A choice that is not there changes nothing
        const s = withGlider();
        assert.deepEqual(chooseModel(s, 'saved:Nope'), { state: s, discards: false });
        assert.deepEqual(chooseModel(s, 'nonsense'), { state: s, discards: false });
    });

    test('name for the radio file: that of the model shown, the Custom model\'s or the preset\'s', () => {
        assert.equal(customModelName(setCustomName(state(), '  My  Wing ')), 'My Wing');
        // With a preset the field is the preset's: the Custom model's name stays for the Custom model
        const preset = setCustomName(state({ model: 'maidenTuning', setup: { names: { horus: 'Custom one' } } }), ' My  Wing');
        assert.deepEqual([customModelName(preset), preset.setup.presetNames.horus, preset.setup.names.horus], ['My Wing', ' My  Wing', 'Custom one']);
        assert.equal(customModelName(state({ model: 'maidenTuning', setup: { names: { horus: 'Custom one' } } })), '');
        assert.equal(customModelName(state()), '');
        assert.equal(linkedCustom(state()), null);
    });
});

describe('a stage folded into the cells of the Custom model', () => {
    test('stage mission with changes: the same cells, by hand', () => {
        const overrides = {
            horus: { SB: { 1: NAV_ALTHOLD, 2: null }, SE: { 0: null }, SF: { 1: BEEPER } },
            gx12: {},
            pocket: { SD: { 0: BEEPER } },
        };
        const folded = Object.fromEntries(Object.keys(TEMPLATES).map((id) => [id, foldStage(id, 'mission', overrides[id])]));
        assert.deepEqual(folded, {
            // SF Down BEEPER on the core ARM cell is kept: validate.js reports the missing ARM
            horus: { SB: { 0: NAV_CRUISE, 1: NAV_ALTHOLD, 2: null }, SE: { 0: null }, SF: { 1: BEEPER }, SD: { 0: NAV_POSHOLD }, SC: { 0: OSD_ALT_1, 2: OSD_ALT_2 }, SH: { 1: MULTI_FUNCTION } },
            gx12: { SC: { 0: NAV_CRUISE, 1: NAV_POSHOLD, 2: NAV_WP }, SE: { 0: NAV_LAUNCH }, SH: { 1: MULTI_FUNCTION }, SD: { 1: MISSION_CHANGE }, GR1: { 0: OSD_ALT_1, 1: OSD_ALT_2, 2: OSD_ALT_3 } },
            pocket: { SD: { 0: BEEPER, 1: NAV_LAUNCH }, SC: { 0: NAV_POSHOLD }, SE: { 1: MULTI_FUNCTION } },
            tx16smk3: { SB: { 0: NAV_CRUISE, 2: NAV_WP }, SD: { 0: NAV_POSHOLD }, SC: { 0: OSD_ALT_1, 2: OSD_ALT_2 }, SE: { 0: NAV_LAUNCH }, SH: { 1: MULTI_FUNCTION } },
            tx15: { SC: { 0: NAV_CRUISE, 1: NAV_POSHOLD, 2: NAV_WP }, SD: { 0: NAV_LAUNCH }, SF: { 1: MULTI_FUNCTION }, SE: { 1: MISSION_CHANGE }, GR1: { 0: OSD_ALT_1, 1: OSD_ALT_2, 2: OSD_ALT_3 } },
            t15: { SD: { 0: NAV_CRUISE, 1: NAV_POSHOLD, 2: NAV_WP }, SB: { 0: NAV_LAUNCH }, SF: { 1: MULTI_FUNCTION }, SE: { 1: MISSION_CHANGE }, GR1: { 0: OSD_ALT_1, 1: OSD_ALT_2, 2: OSD_ALT_3 } },
            boxer: { SC: { 0: NAV_POSHOLD }, SD: { 1: NAV_LAUNCH }, SF: { 1: MULTI_FUNCTION } },
        });
        assert.deepEqual(foldStage('horus', 'proving', {}),
            { SC: { 0: AUTO_LEVEL_TRIM, 2: AUTO_TUNE }, SD: { 0: NAV_POSHOLD }, SE: { 0: NAV_LAUNCH }, SG: { 0: SERVO_AUTOTRIM } });
    });

    test('the ranges of stage mission folded, by hand', () => {
        const ranges = assignmentModel({ ...COMMON, transmitter: 'horus', overrides: foldStage('horus', 'mission') }).view.fcRanges;
        assert.deepEqual(sorted(ranges), sorted([
            r(ARM, 0, 1500, 2100), r(ANGLE, 1, 900, 1250), r(MANUAL, 1, 1750, 2100), r(NAV_POSHOLD, 2, 900, 1250), r(NAV_RTH, 2, 1750, 2100),
            r(NAV_CRUISE, 3, 900, 1250), r(NAV_WP, 3, 1750, 2100), r(OSD_ALT_1, 4, 900, 1250), r(OSD_ALT_2, 4, 1750, 2100), r(NAV_LAUNCH, 5, 900, 1250),
            // SG carries no mode in this model and takes no channel: SH on CH11
            r(MULTI_FUNCTION, 6, 1500, 2100),
        ]));
    });

    test('every stage, with changes and knobs: ranges and radio file byte for byte as the stage itself', () => {
        const changes = {
            horus: [{}, { SB: { 0: BEEPER } }, { SC: { 0: null, 2: BEEPER } }, { SE: { 0: null }, SH: { 1: null } }, { '6POS': { 0: OSD_ALT_1 } }],
            gx12: [{}, { SC: { 1: null } }, { SF: { 1: BEEPER } }, { GR1: { 0: null, 4: BEEPER } }],
            pocket: [{}, { SD: { 0: BEEPER } }, { SE: { 1: null } }, { SC: { 0: null } }],
            tx16smk3: [{}, { SB: { 0: BEEPER } }, { SH: { 1: null } }, { GR1: { 2: BEEPER } }],
            tx15: [{}, { SC: { 1: null } }, { SE: { 1: BEEPER } }, { GR1: { 0: null, 4: BEEPER } }],
            t15: [{}, { SD: { 1: null } }, { SF: { 1: null } }, { GR1: { 0: null, 4: BEEPER } }],
            boxer: [{}, { SD: { 0: BEEPER } }, { SF: { 1: null } }, { '6POS': { 0: OSD_ALT_1 } }],
        };
        const knobs = [{}, { S1: { steps: [OSD_ALT_1, null, OSD_ALT_2] } }, { S1: { channel: 9 } }];
        let cases = 0;
        Object.keys(TEMPLATES).forEach((id) => STAGES.forEach((stage) => changes[id].forEach((overrides) => knobs.forEach((k) => {
            const shared = { ...COMMON, transmitter: id, knobs: k, servoChannels: [9], linkChannels: 16 };
            const before = assignmentModel({ ...shared, stage, overrides });
            const after = assignmentModel({ ...shared, overrides: foldStage(id, stage, overrides) });
            const what = `${id} ${stage} ${JSON.stringify(overrides)} ${JSON.stringify(k)}`;
            assert.equal(after.edgetx.yaml, before.edgetx.yaml, what);
            assert.deepEqual(after.view.fcRanges, before.view.fcRanges, what);
            assert.deepEqual(after.view.rows.map((row) => [row.sw, row.channel, row.cells.map((c) => c.value)]),
                before.view.rows.map((row) => [row.sw, row.channel, row.cells.map((c) => c.value)]), what);
            assert.equal(after.edgetx.ok, before.edgetx.ok, what);
            cases++;
        }))));
        assert.equal(cases, 3 * (5 + 4 + 4 + 4 * 4) * 3);
    });

    test('foldStage: a cell the overrides set already stays theirs, the empty stage adds nothing', () => {
        assert.deepEqual(foldStage('horus', 'none', { SB: { 0: BEEPER } }), { SB: { 0: BEEPER } });
        assert.deepEqual(foldStage('horus', 'nope', {}), {});
        assert.deepEqual(foldStage('pocket', 'proving', { SC: { 0: null } }), { SC: { 0: null }, SD: { 1: AUTO_TUNE }, SE: { 1: MULTI_FUNCTION } });
    });
});

describe('a changed preset stays a preset; as Custom only on the pilot\'s word', () => {
    test('a switch change goes into the preset\'s changes; the Custom model stays as it was', () => {
        Object.entries({ horus: 'horus', gx12: 'gx12', pocket: 'pocket' }).forEach(([tx, id]) => Object.keys(PRESET_STAGE).forEach((preset) => {
            const s = state({ transmitter: tx, model: preset, setup: { overrides: { [id]: { SB: { 1: BLACKBOX } } }, names: { [id]: 'Mine' }, saved: { [id]: null } } });
            const view = presetModel({ ...COMMON, transmitter: id, preset }).view;
            // the GX12: SF Up, free since the presets arm with SA + SG; its first free cell with a
            // channel (SE Mid on the mode channel) does not fit the preset
            const row = id === 'gx12' ? view.rows.find((x) => x.sw === 'SF') : view.rows.find((x) => x.cells.some((c) => !c.locked && c.value === ''));
            const cell = row.cells.find((c) => !c.locked && c.value === '');
            const result = applyControl(s, openControl(s, view, row.sw), { [cell.pos]: String(BEEPER) });
            const next = result.state;
            assert.equal(result.status, 'changed');
            assert.deepEqual([next.model, next.setup.overrides[id], next.setup.names[id]], [preset, s.setup.overrides[id], 'Mine'], `${id} ${preset}`);
            assert.deepEqual(presetChangesOf(next, id, preset), { [row.sw]: { [cell.pos]: BEEPER } }, `${id} ${preset}`);
            assert.deepEqual(next.setup.presetChanges[id], { [preset]: { [row.sw]: { [cell.pos]: BEEPER } } }, 'only on this preset');
            // the change shows on the preset's view as the pilot's cell
            const changed = presetModel({ ...COMMON, transmitter: id, preset, changes: presetChangesOf(next, id, preset) }).view;
            const shownCell = changed.rows.find((x) => x.sw === row.sw).cells[cell.pos];
            assert.deepEqual([shownCell.value, shownCell.src], [String(BEEPER), 'user'], `${id} ${preset}`);
            // set back to the preset's own value: no change any more
            const back = applyControl(next, openControl(next, changed, row.sw), { [cell.pos]: '' });
            assert.deepEqual([back.status, presetChangesOf(back.state, id, preset)], ['changed', {}], `${id} ${preset}`);
        }));
    });

    test('continue as Custom: NAV LAUNCH with a navigation mode stays NAV LAUNCH, wherever the pilot put the two', () => {
        const moved = presetShownOverrides('pocket', 'maidenTuning', { SC: { 0: BOX.NAV_RTH, 2: [NAV_LAUNCH, NAV_POSHOLD] } });
        assert.deepEqual(moved.SC, { 0: BOX.NAV_RTH, 2: NAV_LAUNCH });
        assert.deepEqual(presetShownOverrides('horus', 'maidenTuning', { SE: { 0: [NAV_LAUNCH, NAV_CRUISE] } }).SE, { 0: NAV_LAUNCH });
        // without the box there is no launch to keep
        const knownIds = Object.values(BOX).filter((id) => id !== NAV_LAUNCH);
        assert.deepEqual(presetShownOverrides('pocket', 'maidenTuning', {}, knownIds).SC, { 0: NAV_POSHOLD });
    });

    test('the note in the dialog of a switch: the mode after the launch', () => {
        assert.deepEqual(['36+11', '36+1', '36', '11', '', 'ACRO', '10+36'].map(modeAfterLaunch),
            [NAV_POSHOLD, null, null, null, null, null, null]);
        assert.equal(modeAfterLaunch(`${NAV_CRUISE}+${NAV_LAUNCH}`), NAV_CRUISE);
        assert.deepEqual(['36+11', '36+1', '36', '11', '', 'ACRO', '10+36'].map(groundMotorMode), [NAV_POSHOLD, null, null, NAV_POSHOLD, null, null, null]);
    });

    test('every radio with presets has a position whose note says that loiter can start the motor on the ground', () => {
        ['horus', 'gx12', 'pocket', 'tx16smk3', 'tx15', 't15', 'boxer'].forEach((id) => ['maidenTuning', 'flightNav'].forEach((preset) => {
            const view = presetModel({ ...COMMON, transmitter: id, preset }).view;
            assert.ok(view.rows.some((r) => r.cells.some((c) => groundMotorMode(c.value) === NAV_POSHOLD)), `${id} ${preset}`);
        }));
    });

    test('continue as Custom: exactly what the preset showed, plus the change, cell by cell; no error', () => {
        Object.entries({ horus: 'horus', gx12: 'gx12', pocket: 'pocket' }).forEach(([tx, id]) => Object.keys(PRESET_STAGE).forEach((preset) => {
            const s = state({ transmitter: tx, model: preset, setup: { overrides: { [id]: { SB: { 1: BLACKBOX } } }, names: { [id]: 'Mine' }, saved: { [id]: null } } });
            const view = presetModel({ ...COMMON, transmitter: id, preset }).view;
            // a free cell of a switch without the core (no cell is locked; a mode next to the GX12's ARM pair
            // would be an error)
            const row = view.rows.find((x) => !x.cells.some((c) => c.src === 'core') && x.cells.some((c) => c.value === ''));
            const cell = row.cells.find((c) => c.value === '');
            const next = presetToCustom(applyControl(s, openControl(s, view, row.sw), { [cell.pos]: String(BEEPER) }).state);
            const shown = (v) => v.rows.flatMap((x) => x.cells.map((c) => [x.sw, c.pos, c.value])).sort();
            const after = assignmentModel({ ...COMMON, transmitter: id, overrides: next.setup.overrides[id] });
            // The Custom model takes exactly the cells the preset shows (only what its file does: a
            // stage cell no channel of the preset carries, e.g. OSD on SC of the Horus while the OSD runs on S1, or
            // MULTI FUNCTION on the GX12's chain button SH, is not taken), plus the change. Core cells too: the GX12
            // arms on the pair SA + SG in the preset and in the Custom model alike.
            // One position with NAV LAUNCH before and POSHOLD after the launch (Pocket SC Up) keeps NAV LAUNCH: both at once
            // would keep INAV from arming.
            const expected = shown(view).map(([sw, pos, value]) => [sw, pos, sw === row.sw && pos === cell.pos ? String(BEEPER)
                : value === '36+11' ? '36' : value]).sort();
            assert.deepEqual(shown(after.view), expected, `${id} ${preset}`);
            assert.equal(after.view.hasErrors, false, `${id} ${preset}`);
            assert.deepEqual([next.model, next.setup.names[id], next.setup.saved[id]], ['assignment', '', null]);
        }));
    });
});

describe('loaded from the radio', () => {
    test('a Custom model with the name of the file, not saved; the name in the file the wizard writes', () => {
        const yaml = (name, transmitter = 'horus') => assignmentModel({ ...COMMON, transmitter, overrides: { SB: { 2: BEEPER } }, modelName: name }).edgetx;
        assert.deepEqual([yaml('Glider 2').modelName, yaml('Glider 2').yaml.startsWith('header:\r\n   name: "Glider 2"\r\n')], ['Glider 2', true]);
        // GX12 takes 10 characters: cut, with the warning that says so
        const gx12 = yaml('LongGlider1', 'gx12');
        assert.deepEqual([gx12.modelName, gx12.yaml.startsWith('header:\r\n   name: "LongGlider"\r\n'), gx12.findings.some((f) => f.code === 'NAME_ADJUSTED')], ['LongGlider', true, true]);

        const { view, edgetx } = assignmentModel({ ...COMMON, transmitter: 'horus', overrides: { SB: { 2: BEEPER } }, modelName: 'Glider 2' });
        const radioText = 'board: x10\nswitchConfig: \n' + TEMPLATES.horus.inventory.filter((e) => ['2pos', '3pos', 'momentary'].includes(e.type))
            .map((e) => `   ${e.name}:\n      type: ${{ '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' }[e.type]}\n`).join('');
        const result = loadRadioModel({
            modelText: edgetx.yaml, radioText, linkChannels: 12, servoChannels: [], presets: [],
            fc: { ranges: view.fcRanges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
        });
        assert.deepEqual([result.state, result.model, result.name, result.overrides, result.skipped], ['done', 'assignment', 'Glider 2', { SB: { 2: BEEPER } }, []]);
        const s = withGlider();
        const next = { ...applyLoaded(s, result, 'x10'), customs: s.customs };
        assert.deepEqual([next.setup.names.horus, next.setup.saved.horus, next.setup.overrides.horus, customModelName(next)], ['Glider 2', null, { SB: { 2: BEEPER } }, 'Glider 2']);
        assert.equal(modelChoices(next).value, 'assignment');
        assert.deepEqual(planCustomSave(next, next.setup.names.horus), { ok: true, name: 'Glider 2', overwrites: null });
        // The view it shows is the Custom model's
        assert.deepEqual(buildWizardView({ transmitter: 'horus', overrides: next.setup.overrides.horus }).fcRanges, view.fcRanges);
    });
});

describe('preset models', () => {
    const S2 = { S2: { steps: [OSD_ALT_2, null] } };
    const LS = { LS: { channel: 9 } };
    const ZEPHYR = { name: 'Zephyr', preset: 'maidenTuning', knobs: S2 };
    const ALPHA = { name: 'alpha', preset: 'flightNav', knobs: {} };
    const all = { horus: [TRAINER, ZEPHYR, GLIDER, ALPHA] };
    // Glider being worked on, Zephyr shown
    const onZephyr = (more = {}) => withGlider({
        customs: all, model: 'maidenTuning', knobs: { horus: S2 },
        setup: { overrides: { horus: GLIDER.overrides }, names: { horus: 'Glider' }, saved: { horus: 'Glider' }, presetNames: { horus: 'Zephyr' }, presetSaved: { horus: 'Zephyr' } },
        ...more,
    });

    test('the store: old entries are Custom models, preset entries keep their preset, an unknown preset and a name of the other kind are left out', () => {
        const stored = {
            horus: [
                { name: 'Old', overrides: { SB: { 0: BEEPER } } },
                { name: ' Zephyr ', preset: 'maidenTuning', overrides: { SB: { 0: BEEPER } }, knobs: { S2: { steps: [OSD_ALT_2, null] }, XX: { channel: 9 } } },
                { name: 'old', preset: 'flightNav' },                // the name of the Custom model above
                { name: 'Future', preset: 'acrobatics', knobs: {} },  // a preset this configurator does not know
                { name: 'Plain', preset: null, overrides: {} },       // null: a Custom model
            ],
        };
        assert.deepEqual(normalizeCustomModels(stored).horus, [
            { name: 'Old', overrides: { SB: { 0: BEEPER } }, knobs: {} },
            { name: 'Zephyr', preset: 'maidenTuning', knobs: { S2: { steps: [OSD_ALT_2, null] } }, changes: {} },   // an old entry: no switch changes
            { name: 'Plain', overrides: {}, knobs: {} },
        ]);
        // The links: each to its own kind only
        const customs = normalizeCustomModels(stored);
        assert.deepEqual(linkCustoms({ saved: { horus: 'zephyr' }, presetSaved: { horus: 'old' } }, customs), { saved: { horus: null }, presetSaved: { horus: null } });
        assert.deepEqual(linkCustoms({ saved: { horus: 'old' }, presetSaved: { horus: 'ZEPHYR' } }, customs), { saved: { horus: 'Old' }, presetSaved: { horus: 'Zephyr' } });
    });

    test('dropdown: Custom and the saved Custom models, then the presets and the saved preset models, each by name', () => {
        const { choices, value } = modelChoices(state({ customs: all }));
        assert.deepEqual(choices.map((c) => [c.value, c.group, c.preset]), [
            ['assignment', 'custom', null], ['saved:Glider', 'custom', null], ['saved:Trainer', 'custom', null],
            ['maidenTuning', 'preset', 'maidenTuning'], ['flightNav', 'preset', 'flightNav'],
            ['saved:alpha', 'preset', 'flightNav'], ['saved:Zephyr', 'preset', 'maidenTuning'],
        ]);
        assert.equal(value, 'assignment');
        assert.equal(modelChoices(onZephyr()).value, 'saved:Zephyr');
        assert.equal(modelChoices(onZephyr({ model: 'flightNav' })).value, 'flightNav');
        assert.equal(modelChoices(onZephyr({ model: 'assignment' })).value, 'saved:Glider');
    });

    test('saving a preset: the preset and the knobs under the name, the Custom model untouched', () => {
        const s = setCustomName(withGlider({ model: 'flightNav', knobs: { horus: LS } }), ' My  Wing ');
        assert.equal(customNameText(s), ' My  Wing ');
        const plan = planCustomSave(s, customNameText(s));
        assert.deepEqual(plan, { ok: true, name: 'My Wing', overwrites: null });
        const next = saveCustom(s, plan.name);
        assert.deepEqual(next.customs.horus, [GLIDER, TRAINER, { name: 'My Wing', preset: 'flightNav', knobs: LS, changes: {} }]);
        assert.deepEqual([next.model, next.setup.presetNames.horus, next.setup.presetSaved.horus], ['flightNav', 'My Wing', 'My Wing']);
        assert.deepEqual([next.setup.overrides.horus, next.setup.names.horus, next.setup.saved.horus], [GLIDER.overrides, 'Glider', 'Glider']);
        assert.deepEqual([linkedPreset(next).name, linkedModel(next).name, presetUnsaved(next), modelUnsaved(next)], ['My Wing', 'My Wing', false, false]);
        assert.equal(modelChoices(next).value, 'saved:My Wing');
        assert.notEqual(next.customs.horus[2].knobs, next.knobs.horus);
        // The same rules as Custom: empty, too long, characters
        assert.deepEqual(planCustomSave(s, ' '), { ok: false, code: 'EMPTY', params: [] });
        assert.deepEqual(planCustomSave(s, 'A name too long!'), { ok: false, code: 'TOO_LONG', params: ['15'] });
        assert.deepEqual(planCustomSave(s, 'Wing/2'), { ok: false, code: 'CHARS', params: ['/'] });
    });

    test('one name is one model: the question also across the kinds, the replaced model is no copy any more', () => {
        // A preset saved under the name of the Custom model being worked on (other case and spacing)
        const s = setCustomName(withGlider({ model: 'flightNav' }), ' gLiDeR ');
        assert.deepEqual(planCustomSave(s, customNameText(s)), { ok: true, name: 'gLiDeR', overwrites: 'Glider' });
        const next = saveCustom(s, 'gLiDeR');
        assert.deepEqual(next.customs.horus[0], { name: 'gLiDeR', preset: 'flightNav', knobs: GLIDER.knobs, changes: {} });
        assert.deepEqual([next.setup.saved.horus, linkedCustom(next), next.setup.presetSaved.horus], [null, null, 'gLiDeR']);
        // And the other way: the Custom model under the name of the saved preset model being worked on
        const back = saveCustom(setCustomName({ ...onZephyr(), model: 'assignment' }, 'ZEPHYR'), 'ZEPHYR');
        assert.deepEqual([back.setup.saved.horus, back.setup.presetSaved.horus, linkedPreset(back)], ['ZEPHYR', null, null]);
        assert.equal(findCustom(back.customs, 'horus', 'zephyr').preset, undefined);
    });

    test('choosing a saved preset model: its preset, knobs and name; the Custom model stays; and back again', () => {
        const s = withGlider({ customs: all });
        const z = chooseModel(s, 'saved:zephyr');
        assert.deepEqual([z.discards, z.state.model, z.state.knobs.horus, z.state.setup.presetNames.horus, z.state.setup.presetSaved.horus], [false, 'maidenTuning', S2, 'Zephyr', 'Zephyr']);
        assert.deepEqual([z.state.setup.overrides, z.state.setup.names, z.state.setup.saved], [s.setup.overrides, s.setup.names, s.setup.saved]);
        assert.equal(modelUnsaved(z.state), false);
        // Back to Glider: its knobs again, nothing changed, nothing asked
        const g = chooseModel(z.state, 'saved:Glider');
        assert.deepEqual([g.discards, g.state.model, g.state.knobs.horus, customUnsaved(g.state)], [false, 'assignment', GLIDER.knobs, false]);
        // Zephyr is still the preset's copy: back to it, its knobs again
        const z2 = chooseModel(g.state, 'saved:Zephyr');
        assert.deepEqual([z2.discards, z2.state.model, z2.state.knobs.horus, modelUnsaved(z2.state)], [false, 'maidenTuning', S2, false]);
    });

    test('a changed knob: unsaved changes, marked, asked before another saved model replaces it', () => {
        const changed = onZephyr({ knobs: { horus: { ...S2, ...LS } } });
        assert.deepEqual([presetUnsaved(changed), modelUnsaved(changed), customUnsaved(changed)], [true, true, true]);
        assert.equal(modelChoices(changed).choices.find((c) => c.name === 'Zephyr').changed, true);
        // Glider is marked as it would come back: with the changed knobs (they go along), not with Zephyr's unchanged ones
        assert.equal(modelChoices(changed).choices.find((c) => c.name === 'Glider').changed, true);
        assert.equal(modelChoices(onZephyr()).choices.find((c) => c.name === 'Glider').changed, false);
        const other = chooseModel(changed, 'saved:alpha');
        assert.deepEqual([other.discards, lostChanges(changed, other.state)], [true, { name: 'Zephyr' }]);
        assert.deepEqual([other.state.model, other.state.knobs.horus, other.state.setup.presetSaved.horus], ['flightNav', {}, 'alpha']);
        assert.equal(chooseModel(changed, 'saved:Trainer').discards, true);
        // The plain preset: no copy any more and no name, the knobs stay; nothing is lost
        const plain = chooseModel(changed, 'maidenTuning');
        assert.deepEqual([plain.discards, plain.state.model, plain.state.knobs.horus, plain.state.setup.presetNames.horus, plain.state.setup.presetSaved.horus],
            [false, 'maidenTuning', { ...S2, ...LS }, '', null]);
        // Without changes nothing is asked; a renamed one is a change
        assert.equal(chooseModel(onZephyr(), 'saved:alpha').discards, false);
        const renamed = setCustomName(onZephyr(), 'Zephyr 2');
        assert.deepEqual([modelUnsaved(renamed), chooseModel(renamed, 'saved:alpha').discards, lostChanges(renamed, chooseModel(renamed, 'saved:alpha').state)],
            [true, true, { name: 'Zephyr' }]);
    });

    test('a preset never saved: a typed name or knobs nobody saved are asked for', () => {
        const typed = setCustomName(state({ customs: all, model: 'flightNav' }), 'x');
        assert.deepEqual([chooseModel(typed, 'saved:Zephyr').discards, lostChanges(typed, chooseModel(typed, 'saved:Zephyr').state)], [true, { name: null }]);
        assert.equal(chooseModel(state({ customs: all, model: 'flightNav', knobs: { horus: LS } }), 'saved:Zephyr').discards, true);
        assert.equal(chooseModel(state({ customs: all, model: 'flightNav' }), 'saved:Zephyr').discards, false);
        // The Custom model never saved loses its knobs to a saved preset model: asked as well
        assert.equal(chooseModel(state({ customs: all, knobs: { horus: LS } }), 'saved:Zephyr').discards, true);
        // ... but not its cells, they stay
        const cells = chooseModel(state({ customs: all, setup: { overrides: { horus: { SC: { 0: BEEPER } } } } }), 'saved:Zephyr');
        assert.deepEqual([cells.discards, cells.state.setup.overrides.horus], [false, { SC: { 0: BEEPER } }]);
    });

    test('a saved preset model makes exactly what the preset makes with these knobs, under its name', () => {
        const chosen = chooseModel(withGlider({ customs: all }), 'saved:Zephyr').state;
        const shared = { ...COMMON, transmitter: 'horus', servoChannels: [], conditionChannels: [] };
        // As the tab builds it (radioWizardCompute): the model choice, the knobs of the template, the name
        const fromState = presetModel({ ...shared, preset: wizardPreset(chosen.model), knobs: chosen.knobs.horus, modelName: customModelName(chosen) || 'Craft' });
        // By hand: Maiden & Tuning, S2 with OSD ALT 2 on its first step, named Zephyr
        const byHand = presetModel({ ...shared, preset: 'maidenTuning', knobs: { S2: { steps: [OSD_ALT_2, null] } }, modelName: 'Zephyr' });
        assert.equal(fromState.edgetx.yaml, byHand.edgetx.yaml);
        assert.deepEqual(fromState.edgetx.fcRanges, byHand.edgetx.fcRanges);
        assert.equal(fromState.edgetx.yaml.startsWith('header:\r\n   name: "Zephyr"\r\n'), true);
        // The knob is there: other than the plain preset
        assert.notEqual(byHand.edgetx.yaml, presetModel({ ...shared, preset: 'maidenTuning', modelName: 'Zephyr' }).edgetx.yaml);
    });

    test('a switch changed on a saved preset model: still that preset model, unsaved; saved with its changes, chosen again with them', () => {
        const s = onZephyr();
        const view = presetModel({ ...COMMON, transmitter: 'horus', preset: 'maidenTuning' }).view;
        // SB is free in Maiden & Tuning on the Horus: SB Up BEEPER
        const next = applyControl(s, openControl(s, view, 'SB'), { 0: String(BEEPER) }).state;
        assert.deepEqual([next.model, next.setup.presetNames.horus, next.setup.presetSaved.horus, next.customs], ['maidenTuning', 'Zephyr', 'Zephyr', s.customs]);
        assert.deepEqual([next.setup.overrides.horus, next.setup.names.horus, next.setup.saved.horus], [GLIDER.overrides, 'Glider', 'Glider'], 'Custom model untouched');
        assert.deepEqual([presetUnsaved(next), modelUnsaved(next), modelChoices(next).value], [true, true, 'saved:Zephyr']);
        assert.equal(modelChoices(next).choices.find((c) => c.value === 'saved:Zephyr').changed, true);
        // Saving under its name: the preset model with the change, no longer unsaved
        assert.deepEqual(planCustomSave(next, customNameText(next)), { ok: true, name: 'Zephyr', overwrites: 'Zephyr' });
        const saved = saveCustom(next, 'Zephyr');
        assert.deepEqual(findCustom(saved.customs, 'horus', 'Zephyr'), { name: 'Zephyr', preset: 'maidenTuning', knobs: ZEPHYR.knobs, changes: { SB: { 0: BEEPER } } });
        assert.equal(presetUnsaved(saved), false);
        // Through the store and back: the changes stay
        const stored = normalizeCustomModels(customStoreValue(saved.customs, null));
        assert.deepEqual(findCustom(stored, 'horus', 'Zephyr').changes, { SB: { 0: BEEPER } });
        // Another saved preset model (alpha, flightNav) and back to Zephyr: its changes come with it
        const alpha = chooseModel(saved, 'saved:alpha');
        assert.equal(alpha.discards, false);
        const again = chooseModel({ ...alpha.state, setup: { ...alpha.state.setup, presetChanges: { horus: {} } } }, 'saved:Zephyr').state;
        assert.deepEqual([again.model, presetChangesOf(again, 'horus', 'maidenTuning'), presetUnsaved(again)], ['maidenTuning', { SB: { 0: BEEPER } }, false]);
        // Unsaved changes would be lost by choosing another saved model that brings its own: the tab asks
        const changedAgain = applyControl(again, openControl(again, view, 'SB'), { 2: String(BLACKBOX) }).state;
        const plainZephyr = { ...again, customs: { horus: [TRAINER, ZEPHYR, GLIDER, ALPHA, { name: 'Other', preset: 'maidenTuning', knobs: {}, changes: { SC: { 1: BEEPER } } }] } };
        assert.deepEqual(lostChanges({ ...changedAgain, customs: plainZephyr.customs }, chooseModel({ ...changedAgain, customs: normalizeCustomModels(plainZephyr.customs) }, 'saved:Other').state),
            { name: 'Zephyr' });
        // A plain preset chosen: shown without the name, the changes stay (as Custom keeps its cells), nothing lost
        const plain = chooseModel(next, 'maidenTuning');
        assert.deepEqual([plain.discards, presetChangesOf(plain.state, 'horus', 'maidenTuning'), plain.state.setup.presetSaved.horus], [false, { SB: { 0: BEEPER } }, null]);
        // Continue as Custom: under the preset's name, the preset model and the preset's changes stay
        const custom = presetToCustom(next);
        assert.deepEqual([custom.model, custom.setup.names.horus, custom.setup.saved.horus, custom.setup.overrides.horus.SB], ['assignment', 'Zephyr', null, { 0: BEEPER }]);
        assert.deepEqual(presetChangesOf(custom, 'horus', 'maidenTuning'), { SB: { 0: BEEPER } });
        assert.equal(presetToCustom(s.model === 'assignment' ? s : { ...s, model: 'assignment' }), null);
    });
});

describe('the model row and the buttons below', () => {
    const html = readFileSync(new URL('../tabs/auxiliary.html', import.meta.url), 'utf8');
    const tab = readFileSync(new URL('../tabs/auxiliary.js', import.meta.url), 'utf8');
    const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
    // The buttons (class of the <a>) of the markup from the first line containing start up to the next containing end
    const buttons = (start, end) => {
        const from = html.indexOf(start);
        assert.ok(from >= 0, start);
        const to = html.indexOf(end, from);
        assert.ok(to > from, end);
        return [...html.slice(from, to).matchAll(/<a href="#" class="(radio-wizard-[a-z-]+)"/g)].map((m) => m[1]);
    };

    test('the model row: Save Model to File, the two loads, then the two Save Settings buttons; none below', () => {
        // Edit Physical Switch Positions is no longer here: it stands between the drawings (tests/radio-row-templates.test.mjs)
        assert.deepEqual(buttons('<div class="radio-wizard-options">', '<label class="radio-wizard-video"'),
            ['radio-wizard-custom-save', 'radio-wizard-load', 'radio-wizard-load-file', 'radio-wizard-apply-fc', 'radio-wizard-apply-radio']);
        assert.equal(tab.includes('radio-wizard-custom-remove'), false);
        ['auxiliaryRadioWizardCustomRemove', 'auxiliaryRadioWizardCustomRemoveConfirm', 'auxiliaryRadioWizardCustomRemoveYes',
            'auxiliaryRadioWizardPositionLock', 'auxiliaryRadioWizardPositionReset'].forEach((key) => assert.equal(messages[key], undefined, key));
        assert.equal(messages.auxiliaryRadioWizardPositionsEdit.message, 'Edit Physical Switch Positions');
        assert.equal(messages.auxiliaryRadioWizardPositionsDone.message, 'Done');
        assert.equal(messages.auxiliaryRadioWizardCustomSave.message, 'Save Model to File');
        assert.equal(messages.auxiliaryRadioWizardLoad.message, 'Load Model File from Radio');
        assert.equal(messages.auxiliaryRadioWizardModelFileLoad.message, 'Load Model File from File');
        assert.equal(messages.auxiliaryRadioWizardApplyFc.message, 'Save Settings to Flight Controller');
        assert.equal(messages.auxiliaryRadioWizardApplyRadio.message, 'Save Settings to Radio');
        assert.deepEqual(buttons('<ul class="radio-wizard-errors">', '<div class="clear-both">'), []);
        // Groups of the Model dropdown and the label of a saved preset model
        ['auxiliaryRadioWizardModelGroup_custom', 'auxiliaryRadioWizardModelGroup_preset', 'auxiliaryRadioWizardModelSavedPreset',
            'auxiliaryRadioLoadPresetSaved', 'auxiliaryRadioLoadPresetNamed'].forEach((key) => assert.ok(messages[key]?.message, key));
    });

    test('nothing is left of "Save Settings as a File"', () => {
        [html, tab].forEach((text) => {
            ['save-file', 'saveRadioWizardFile', 'SaveFile', 'radioWizardCardFiles', 'Save Settings as a File', 'showSaveDialog'].forEach((word) => {
                assert.equal(text.includes(word), false, word);
            });
        });
        ['auxiliaryRadioWizardSaveFile', 'auxiliaryRadioWizardFileSaved', 'auxiliaryRadioWizardFileRow', 'auxiliaryRadioWizardEdgetxSaved',
            'auxiliaryRadioWizardEdgetxPath', 'auxiliaryRadioWizardSaveAnyway', 'auxiliaryRadioWizardSave'].forEach((key) => assert.equal(key in messages, false, key));
    });
});

// ---- the own channels of switches go with the Custom model ------------------------------------------

describe('own channels in saved models, "(unsaved changes)" and Reset changes', () => {
    const PINNED = { name: 'Pinned', overrides: { SB: { 0: BEEPER } }, knobs: {}, channels: { SB: 11 } };
    const pinnedState = (channels = { SB: 11 }) => state({
        customs: { horus: [PINNED, TRAINER] },
        setup: { overrides: { horus: PINNED.overrides }, names: { horus: 'Pinned' }, saved: { horus: 'Pinned' }, channels: { horus: channels } },
    });

    test('the store keeps them; garbage left out; a model without any has no key (old stores unchanged)', () => {
        const stored = normalizeCustomModels({ horus: [{ ...PINNED, channels: { SB: 11, XX: 9, SC: 3, SD: 17, SE: 'x' } }, TRAINER] });
        assert.deepEqual(stored.horus[0].channels, { SB: 11 });
        assert.equal(Object.hasOwn(stored.horus[1], 'channels'), false);
        assert.deepEqual(normalizeCustomModels(JSON.parse(JSON.stringify(customStoreValue(stored, {})))).horus[0].channels, { SB: 11 });
    });

    test('Save Model takes them, choosing a saved model brings them back, another one without channels clears them', () => {
        const saved = saveCustom(state({ setup: { overrides: { horus: { SB: { 0: BEEPER } } }, channels: { horus: { SB: 11 } } } }), 'Pinned');
        assert.deepEqual(saved.customs.horus[0].channels, { SB: 11 });
        assert.equal(modelUnsaved(saved), false);
        const trainer = chooseModel({ ...saved, customs: { horus: [...saved.customs.horus, TRAINER] } }, `${CUSTOM_SAVED_PREFIX}Trainer`).state;
        assert.deepEqual(trainer.setup.channels.horus, {});
        const back = chooseModel(trainer, `${CUSTOM_SAVED_PREFIX}Pinned`).state;
        assert.deepEqual([back.setup.channels.horus, modelUnsaved(back)], [{ SB: 11 }, false]);
    });

    test('a channel changed, added or taken away: unsaved changes; lost when another model is chosen', () => {
        assert.equal(modelUnsaved(pinnedState()), false);
        for (const channels of [{ SB: 12 }, { SB: 11, SC: 13 }, {}]) {
            assert.equal(modelUnsaved(pinnedState(channels)), true, JSON.stringify(channels));
        }
        // an unsaved Custom model with nothing but an own channel has something to lose
        const only = state({ setup: { channels: { horus: { SB: 11 } } } });
        assert.equal(customUnsaved(only), true);
        const other = pinnedState({ SB: 12 });
        const away = chooseModel(other, `${CUSTOM_SAVED_PREFIX}Trainer`);
        assert.deepEqual([lostChanges(other, away.state), away.discards], [{ name: 'Pinned' }, true]);
        const clean = chooseModel(pinnedState(), `${CUSTOM_SAVED_PREFIX}Trainer`);
        assert.deepEqual([lostChanges(pinnedState(), clean.state), clean.discards], [null, false]);
    });

    test('Reset changes: the Custom model loses its cells, own channels and knobs; name and saved model stay', () => {
        const busy = { ...pinnedState({ SB: 12 }), knobs: normalizeKnobs({ horus: { S1: { steps: [OSD_ALT_1, null] } } }) };
        const reset = resetModelChanges(busy);
        assert.deepEqual([reset.setup.overrides.horus, reset.setup.channels.horus, reset.knobs.horus], [{}, {}, {}]);
        assert.deepEqual([reset.setup.names.horus, reset.setup.saved.horus], ['Pinned', 'Pinned']);
        // other transmitters stay
        const two = { ...busy, setup: { ...busy.setup, channels: { ...busy.setup.channels, pocket: { SB: 9 } } } };
        assert.deepEqual(resetModelChanges(two).setup.channels.pocket, { SB: 9 });
        // a preset: its switch changes and the knobs; the Custom model's cells and channels are not in sight and stay
        const onPreset = { ...busy, model: 'maidenTuning', setup: { ...busy.setup, presetChanges: { horus: { maidenTuning: { SB: { 0: BEEPER } } } } } };
        const presetReset = resetModelChanges(onPreset);
        assert.deepEqual([presetReset.setup.presetChanges.horus, presetReset.setup.channels.horus, presetReset.setup.overrides.horus, presetReset.knobs.horus],
            [{}, { SB: 12 }, PINNED.overrides, {}]);
        assert.equal(resetModelChanges({ ...busy, transmitter: 'nope' }), null);
    });

    test('the tab\'s Reset changes goes through resetModelChanges()', () => {
        const tab = readFileSync(new URL('../tabs/auxiliary.js', import.meta.url), 'utf8');
        assert.match(tab, /const next = resetModelChanges\(radioWizardAssignment\(\)\);\s*if \(next\) \{\s*setRadioWizardAssignment\(next\);/);
    });
});

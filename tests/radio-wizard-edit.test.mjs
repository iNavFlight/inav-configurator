/**
 * Dialogs of the Modes & Radio Wizard: which modes they offer, what opens on a click on the drawing and what
 * OK makes of it (js/radioWizardEdit.js). Expected values by hand from templates.js and stages.js.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BOX, MODES, RADIOS, TEMPLATES, modeById } from '../js/radioSetup/index.js';
import { FLIGHT_MODES } from '../js/flightModes.js';
import { normalizeKnobs } from '../js/radioSetup/knobs.js';
import { normalizeWizardSetup, buildWizardView } from '../js/radioWizardPanel.js';
import { assignmentModel, presetModel, setKnob, setKnobStep } from '../js/radioWizardKnobs.js';
import { buildAvatarModel } from '../js/radioAvatar.js';
import { renderAvatarSvg } from '../js/radioAvatarSvg.js';
import { modeGroups, editKey, openControl, applyControl, applyLoaded, presetToCustom, presetEditVerdict } from '../js/radioWizardEdit.js';
import { presetChangesOf, withPresetChanges } from '../js/radioWizardCustom.js';
import { TEXTS } from './helpers/avatarCheck.mjs';
import { stageCells } from './helpers/stageCells.mjs';

const { ARM, ANGLE, NAV_RTH, NAV_ALTHOLD, NAV_POSHOLD, NAV_CRUISE, NAV_WP, BEEPER, OSD_ALT_1, OSD_ALT_2, MANUAL, TURTLE } = BOX;
// Horus with the cells of the old stage mission as a Custom model
const MISSION = stageCells('horus', 'mission');
const state = (more = {}) => ({
    transmitter: 'horus', model: 'assignment', ...more,
    setup: normalizeWizardSetup(more.setup || { overrides: { horus: MISSION } }), knobs: normalizeKnobs(more.knobs || {}),
});
const viewOf = (s) => {
    const transmitter = RADIOS.find((r) => r.id === s.transmitter).template;
    const shared = { transmitter, knobs: s.knobs[transmitter], servoChannels: [], conditionChannels: [] };
    return s.model === 'assignment'
        ? assignmentModel({ ...shared, overrides: s.setup.overrides[transmitter] }).view
        : presetModel({ ...shared, preset: s.model }).view;
};
const open = (s, sw) => openControl(s, viewOf(s), sw);

describe('modes to choose from', () => {
    test('what the list of the tab shows, in its categories and order, with its names; ARM on a switch and on a knob', () => {
        const shown = [
            { id: ARM, name: 'ARM', section: 'Arming' }, { id: BOX.PREARM, name: 'PREARM', section: 'Arming' },
            { id: ANGLE, name: 'ANGLE', section: 'Flight Modes' }, { id: MANUAL, name: 'MANUAL', section: 'Flight Modes' },
            { id: NAV_POSHOLD, name: 'NAV LOITER', section: 'Navigation Modes' }, { id: TURTLE, name: 'TURTLE', section: 'Multi-rotor' },
            { id: 250, name: 'SOMETHING NEW', section: 'Misc Modes' },
        ];
        assert.deepEqual(modeGroups(shown), [
            { section: 'Arming', modes: [{ value: '0', label: 'ARM' }, { value: '51', label: 'PREARM' }] },
            { section: 'Flight Modes', modes: [{ value: '1', label: 'ANGLE' }, { value: '12', label: 'MANUAL' }] },
            { section: 'Navigation Modes', modes: [{ value: '11', label: 'NAV LOITER' }] },
            { section: 'Multi-rotor', modes: [{ value: '52', label: 'TURTLE' }] },
        ]);
        // A knob passes through its steps: neither MANUAL nor TURTLE
        assert.deepEqual(modeGroups(shown, { knob: true }).map((g) => g.section), ['Arming', 'Flight Modes', 'Navigation Modes']);
        assert.deepEqual(modeGroups(shown, { knob: true })[0].modes, [{ value: '0', label: 'ARM' }, { value: '51', label: 'PREARM' }]);
        assert.deepEqual(modeGroups(undefined), []);
    });

    test('the wizard knows every mode the list can show, by the same name; KILLSWITCH is left out on purpose', () => {
        const missing = FLIGHT_MODES.filter((m) => modeById(m.permanentId)?.name !== m.boxName).map((m) => m.boxName);
        assert.deepEqual(missing, ['KILLSWITCH']);
        assert.equal(new Set(MODES.map((m) => m.id)).size, MODES.length);
    });
});

describe('every control of the drawing opens its dialog', () => {
    // Positions by hand: 3 per 3-position switch, 2 per 2-position switch and button, 6 for 6POS and GR1, null = knob or slider
    const HORUS = { SA: 3, SB: 3, SC: 3, SD: 3, SE: 3, SF: 2, SG: 3, SH: 2, '6POS': 6, S1: null, S2: null, LS: null, RS: null };
    const CONTROLS = {
        horus: HORUS,
        tx16s: HORUS,
        gx12: { SA: 2, SB: 3, SC: 3, SD: 2, SE: 3, SF: 3, SG: 2, SH: 2, GR1: 6, S1: null, S2: null, P1: null, P2: null },
        pocket: { SA: 2, SB: 3, SC: 3, SD: 2, SE: 2, S1: null },
        // Beta transmitters: SW1-SW6 as GR1, the Boxer's six buttons 6P as 6POS
        tx16smk3: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 3, SF: 2, SG: 3, SH: 2, GR1: 6, S1: null, S2: null, LS: null, RS: null },
        tx15: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 2, SF: 2, GR1: 6, S1: null, S2: null },
        boxer: { SA: 2, SB: 3, SC: 3, SD: 2, SE: 2, SF: 2, '6POS': 6, S1: null, S2: null },
    };
    const T15 = { SA: 3, SB: 3, SC: 3, SD: 3, SE: 2, SF: 2, GR1: 6, S1: null, S2: null };
    Object.assign(CONTROLS, { t15: T15, t15pro: T15, t15h7: T15 });
    const groups = (svg, pattern) => [...svg.matchAll(pattern)].map((m) => m[1]);

    test('the radios are all of those with a template', () => {
        assert.deepEqual(RADIOS.filter((r) => r.template).map((r) => r.id).sort(), Object.keys(CONTROLS).sort());
    });

    Object.entries(CONTROLS).forEach(([radio, controls]) => {
        ['assignment', 'maidenTuning', 'flightNav'].forEach((model) => {
            test(`${radio}, ${model}: symbol and box are targets, one stop per control, all positions in the dialog`, () => {
                const s = state({ transmitter: radio, model });
                const avatar = buildAvatarModel(viewOf(s), { radio, readOnly: model !== 'assignment' });
                const svg = avatar.faces.map((face) => renderAvatarSvg(avatar, face, TEXTS)).join('');
                // In a preset the knob S1 carries the OSD layouts (IFWG stage 2): no stop, no dialog
                const owned = model === 'assignment' ? [] : ['S1'];
                const stops = Object.keys(controls).filter((sw) => !owned.includes(sw));
                const symbols = groups(svg, /<g class="radio-avatar-el radio-avatar-(?:switch|analog)[^"]* editable(?: used)?" data-sw="([^"]+)"/g);
                assert.deepEqual(symbols.sort(), stops.sort());
                const boxes = groups(svg, /<g class="radio-avatar-callout [^"]*editable" data-sw="([^"]+)"/g);
                assert.deepEqual(boxes.sort(), stops.filter((sw) => controls[sw]).sort());
                assert.equal(svg.split('tabindex="0"').length - 1, stops.length);
                owned.forEach((sw) => assert.equal(open(s, sw), null, sw));
                stops.forEach((sw) => {
                    const positions = controls[sw];
                    const dialog = open(s, sw);
                    assert.equal(dialog.kind, positions ? 'switch' : 'knob', sw);
                    if (!positions) return;
                    assert.equal(dialog.cells.length, positions, sw);
                    assert.equal(dialog.converts, undefined, 'a change never turns a preset into a Custom model by itself');
                });
            });
        });
    });

    test('six buttons of one block lie in the same target', () => {
        [['tx16s', '6POS'], ['gx12', 'GR1']].forEach(([radio, sw]) => {
            const svg = renderAvatarSvg(buildAvatarModel(viewOf(state({ transmitter: radio })), { radio }), 'front', TEXTS);
            const group = new RegExp(`<g class="radio-avatar-el radio-avatar-switch [^"]*editable" data-sw="${sw}">((?:<g class="radio-avatar-btn[^]*?</g>)+)`).exec(svg)[1];
            assert.equal(group.split('class="radio-avatar-btn').length - 1, 6);
        });
    });

    test('an assigned knob has its box as the stop; 6POS takes a mode', () => {
        const s = state({ knobs: { horus: { S1: { steps: [OSD_ALT_1, null] } } } });
        const svg = renderAvatarSvg(buildAvatarModel(viewOf(s)), 'front', TEXTS);
        assert.match(svg, /<g class="radio-avatar-callout used editable" data-sw="S1" tabindex="0" role="button"/);
        assert.equal(svg.split('data-sw="S1" data-el="S1"').length - 1, 1);
        assert.doesNotMatch(svg, /data-el="S1" tabindex/);
        const sixPos = open(state(), '6POS');
        const result = applyControl(state(), sixPos, { 2: String(BEEPER) });
        assert.deepEqual(result.state.setup.overrides.horus, { ...MISSION, '6POS': { 2: BEEPER } });
        const view = buildWizardView({ transmitter: 'horus', overrides: result.state.setup.overrides.horus });
        assert.equal(view.hasErrors, false);
    });

    test('no dialog: trim, unknown name, switch of another radio, transmitter without a template', () => {
        ['T1', 'XX', 'GR1'].forEach((sw) => assert.equal(open(state(), sw), null, sw));
        const bare = RADIOS.find((r) => !r.template);
        assert.equal(openControl(state({ transmitter: bare.id }), viewOf(state()), 'SA'), null);
        assert.equal(openControl(state(), null, 'SA'), null);
    });
});

describe('switch dialog', () => {
    test('the core is only filled in: no cell locked, a change on the ARM cell is taken', () => {
        const locked = (sw) => open(state(), sw).cells.filter((c) => c.locked).map((c) => c.pos);
        assert.deepEqual([locked('SA'), locked('SB'), locked('SD'), locked('SF')], [[], [], [], []]);
        const s = state();
        const result = applyControl(s, open(s, 'SF'), { 1: String(BEEPER) });
        assert.deepEqual([result.status, result.state.setup.overrides.horus.SF], ['changed', { 1: BEEPER }]);
    });

    test('OK takes all positions together; the state before stays as it is', () => {
        const s = state({ setup: { overrides: { horus: { SC: { 0: BEEPER } } }, names: { horus: 'Glider' }, saved: { horus: 'Glider' } } });
        const before = JSON.stringify(s);
        const result = applyControl(s, open(s, 'SB'), { 0: String(OSD_ALT_1), 2: String(NAV_ALTHOLD) });
        assert.equal(result.status, 'changed');
        // A change of the Custom model keeps its name and what it is a copy of
        assert.deepEqual(result.state.setup, { ...s.setup, overrides: { ...s.setup.overrides, horus: { SC: { 0: BEEPER }, SB: { 0: OSD_ALT_1, 2: NAV_ALTHOLD } } } });
        assert.equal(result.state.model, 'assignment');
        assert.equal(JSON.stringify(s), before);
    });

    test('several modes in one position stay until that position is changed', () => {
        const s = state({ setup: { overrides: { horus: { SB: { 1: [BEEPER, OSD_ALT_2] } } } } });
        const dialog = open(s, 'SB');
        assert.equal(dialog.cells[1].value, `${BEEPER}+${OSD_ALT_2}`);
        assert.equal(applyControl(s, dialog, { 1: dialog.cells[1].value }).status, 'unchanged');
        assert.deepEqual(applyControl(s, dialog, { 0: String(OSD_ALT_1) }).state.setup.overrides.horus.SB, { 0: OSD_ALT_1, 1: [BEEPER, OSD_ALT_2] });
        assert.deepEqual(applyControl(s, dialog, { 1: String(BEEPER) }).state.setup.overrides.horus.SB, { 1: BEEPER });
    });

    test('a position is freed', () => {
        const s = state();                                     // mission: POSHOLD on SD Up
        const result = applyControl(s, open(s, 'SD'), { 0: '' });
        assert.deepEqual(result.state.setup.overrides.horus, { ...MISSION, SD: { 0: null } });
        assert.equal(open(result.state, 'SD').cells[0].value, '');
    });
});

describe('a changed preset stays a preset', () => {
    // GX12: SF free (SA is half of the ARM pair)
    const own = { overrides: { horus: { SC: { 0: BEEPER } }, gx12: { SF: { 1: BEEPER } } }, names: { horus: 'Glider', gx12: 'Trainer' }, saved: { horus: 'Glider', gx12: 'Trainer' } };

    test('failure 5: OK without a change leaves the preset and the earlier assignment alone', () => {
        const s = state({ model: 'flightNav', setup: own });
        const dialog = open(s, 'SB');
        const same = Object.fromEntries(dialog.cells.map((c) => [c.pos, c.value]));
        [{}, same].forEach((values) => {
            const result = applyControl(s, dialog, values);
            assert.equal(result.status, 'unchanged');
            assert.equal(result.state, s);
        });
    });

    test('a position free because the FC has no NAV LAUNCH: another mode and free again leaves no change', () => {
        const offered = Object.values(BOX).filter((id) => id !== BOX.NAV_LAUNCH);
        const set = (s, value, knownIds) => {
            const view = presetModel({ transmitter: 'horus', preset: 'flightNav', servoChannels: [], conditionChannels: [], knownIds, changes: presetChangesOf(s, 'horus', 'flightNav') }).view;
            return applyControl(s, openControl(s, view, 'SE'), { 0: value }, undefined, knownIds).state;
        };
        const start = { transmitter: 'horus', model: 'flightNav', setup: normalizeWizardSetup({}), knobs: { horus: {} }, customs: { horus: [] } };
        const edited = set(start, String(BOX.NAV_COURSE_HOLD), offered);
        assert.deepEqual(presetChangesOf(edited, 'horus', 'flightNav'), { SE: { 0: BOX.NAV_COURSE_HOLD } });
        assert.deepEqual(presetChangesOf(set(edited, '', offered), 'horus', 'flightNav'), {});
        // with the box offered, freeing it is the pilot's change
        assert.deepEqual(presetChangesOf(set(start, '', null), 'horus', 'flightNav'), { SE: { 0: null } });
    });

    test('a change stays on the preset; as Custom (presetToCustom): the cells the preset shows plus the change, the Custom model replaced', () => {
        // Cells of the presets by hand from profiles.js: Maiden & Tuning = proving, Flight & Navigation = mission. Since
        // only those the preset shows: OSD on SC of Flight & Navigation is not (the OSD runs on S1 there)
        const cells = {
            maidenTuning: { SC: { 0: BOX.AUTO_LEVEL_TRIM, 2: BOX.AUTO_TUNE }, SD: { 0: NAV_POSHOLD }, SE: { 0: BOX.NAV_LAUNCH }, SG: { 0: BOX.SERVO_AUTOTRIM }, SB: { 1: OSD_ALT_1 } },
            flightNav: {
                SB: { 0: NAV_CRUISE, 1: OSD_ALT_1, 2: NAV_WP }, SD: { 0: NAV_POSHOLD }, SE: { 0: BOX.NAV_LAUNCH }, SH: { 1: BOX.MULTI_FUNCTION },
            },
        };
        Object.keys(cells).forEach((model) => {
            const s = state({ model, setup: own });
            const { status, state: kept } = applyControl(s, open(s, 'SB'), { 1: String(OSD_ALT_1) });
            assert.equal(status, 'changed');
            assert.deepEqual([kept.model, kept.setup.overrides, kept.setup.names, kept.setup.saved], [model, s.setup.overrides, s.setup.names, s.setup.saved]);
            assert.deepEqual(presetChangesOf(kept, 'horus', model), { SB: { 1: OSD_ALT_1 } });
            const next = presetToCustom(kept);
            assert.equal(next.model, 'assignment');
            assert.equal('stage' in next.setup, false);
            assert.deepEqual(next.setup.overrides.horus, cells[model]);
            // No longer a copy of the saved model, no name; other transmitters keep theirs
            assert.deepEqual([next.setup.names.horus, next.setup.saved.horus, next.setup.names.gx12, next.setup.saved.gx12], ['', null, 'Trainer', 'Trainer']);
            assert.deepEqual(next.setup.overrides.gx12, { SF: { 1: BEEPER } });
            // The Custom model shows what the preset showed, cell by cell, but for the change; nothing hidden comes back
            const shown = (view) => view.rows.flatMap((r) => r.cells.map((c) => [r.sw, c.pos, c.value])).filter(([sw, pos]) => !(sw === 'SB' && pos === 1)).sort();
            assert.deepEqual(shown(viewOf(next)), shown(viewOf(s)), model);
        });
    });

    test('a knob changes with the preset staying chosen; S1 is the preset\'s (OSD layouts) and opens nothing', () => {
        const s = state({ model: 'maidenTuning', setup: own });
        assert.equal(open(s, 'S1'), null);
        const dialog = open(s, 'S2');
        assert.equal(dialog.converts, undefined);
        const draft = setKnob(TEMPLATES.horus, dialog.knobs, 'S2', 'steps3', []);
        const result = applyControl(s, dialog, setKnobStep(TEMPLATES.horus, draft, 'S2', 0, String(OSD_ALT_1)));
        assert.deepEqual([result.status, result.state.model, result.state.setup === s.setup], ['changed', 'maidenTuning', true]);
        assert.deepEqual(result.state.knobs.horus, { S2: { steps: [OSD_ALT_1, null, null] } });
    });
});

describe('knob dialog', () => {
    test('only this knob changes; free and back is no change', () => {
        const s = state({ knobs: { horus: { LS: { channel: 9 }, S1: { steps: [OSD_ALT_1, null] } } } });
        const dialog = open(s, 'S1');
        assert.deepEqual(dialog.knobs, s.knobs.horus);
        assert.equal(applyControl(s, dialog, dialog.knobs).status, 'unchanged');
        const freed = applyControl(s, dialog, {});
        assert.deepEqual([freed.status, freed.state.knobs.horus], ['changed', { LS: { channel: 9 } }]);
        assert.deepEqual(s.knobs.horus.S1, { steps: [OSD_ALT_1, null] });
    });
});

describe('failure 4: the assignment changed while a dialog was open', () => {
    const s = state();
    const other = (more) => ({ ...s, ...more });
    const changed = {
        transmitter: other({ transmitter: 'gx12' }),
        'transmitter with the same template': other({ transmitter: 'tx16s' }),
        model: other({ model: 'flightNav' }),
        cells: other({ setup: { ...s.setup, overrides: { ...s.setup.overrides, horus: { SC: { 0: BEEPER } } } } }),
        knobs: other({ knobs: { ...s.knobs, horus: { S1: { steps: [null, null] } } } }),
    };
    Object.entries(changed).forEach(([what, now]) => {
        test(`${what}: nothing of the old dialog is taken`, () => {
            assert.notEqual(editKey(now), editKey(s));
            assert.deepEqual(applyControl(now, open(s, 'SB'), { 0: String(BEEPER) }), { status: 'stale', state: now });
            assert.deepEqual(applyControl(now, open(s, 'S1'), { S1: { steps: [BEEPER, null] } }), { status: 'stale', state: now });
        });
    });

    test('a change on another transmitter does not concern it', () => {
        const now = other({ setup: { ...s.setup, overrides: { ...s.setup.overrides, gx12: { SF: { 1: BEEPER } } } } });
        assert.equal(applyControl(now, open(s, 'SB'), { 0: String(BEEPER) }).status, 'changed');
    });
});

describe('a loaded model', () => {
    const loaded = { state: 'done', templateId: 'gx12', model: 'assignment', overrides: { SF: { 1: BEEPER } }, knobs: { P1: { steps: [OSD_ALT_1, null] } }, name: ' Glider\t2 ', taken: [], skipped: [] };
    const mine = { horus: { SC: { 0: BEEPER } }, gx12: { SC: { 0: OSD_ALT_2 } } };

    test('a card of another transmitter switches to it; the others keep their assignment', () => {
        const s = state({ model: 'flightNav', setup: { overrides: mine, names: { gx12: 'Old', horus: 'Mine' }, saved: { gx12: 'Old', horus: 'Mine' } }, knobs: { horus: { LS: { channel: 9 } } } });
        const next = applyLoaded(s, loaded, 'gx12');
        assert.deepEqual([next.transmitter, next.model], ['gx12', 'assignment']);
        // Custom with the model name of the file, not saved; the other transmitter keeps its own
        assert.deepEqual([next.setup.names.gx12, next.setup.saved.gx12, next.setup.names.horus, next.setup.saved.horus], ['Glider 2', null, 'Mine', 'Mine']);
        assert.equal(applyLoaded(s, { ...loaded, name: undefined }, 'gx12').setup.names.gx12, '');
        assert.deepEqual([next.setup.overrides.horus, next.setup.overrides.gx12], [mine.horus, { SF: { 1: BEEPER } }]);
        assert.deepEqual([next.knobs.horus, next.knobs.gx12], [{ LS: { channel: 9 } }, { P1: { steps: [OSD_ALT_1, null] } }]);
    });

    test('a preset: chosen with the knobs of the card, the own assignment stays', () => {
        const s = state({ setup: { overrides: mine } });
        const preset = { ...loaded, model: 'maidenTuning', overrides: undefined };
        const next = applyLoaded(s, preset, 'gx12');
        assert.deepEqual([next.transmitter, next.model, next.knobs.gx12], ['gx12', 'maidenTuning', { P1: { steps: [OSD_ALT_1, null] } }]);
        // The Custom model stays as it is; the preset takes the model name of the file, not saved
        assert.deepEqual([next.setup.overrides, next.setup.names, next.setup.saved], [s.setup.overrides, s.setup.names, s.setup.saved]);
        assert.deepEqual([next.setup.presetNames.gx12, next.setup.presetSaved.gx12, next.setup.presetNames.horus], ['Glider 2', null, '']);
        // A saved preset model of that name on the same preset: a copy of it, under its stored name
        const customs = { gx12: [{ name: 'glider 2', preset: 'maidenTuning', knobs: {} }], horus: [] };
        const linked = applyLoaded({ ...s, customs }, preset, 'gx12');
        assert.deepEqual([linked.setup.presetNames.gx12, linked.setup.presetSaved.gx12], ['glider 2', 'glider 2']);
        // On another preset, or a Custom model of that name: no copy of it
        [[{ name: 'Glider 2', preset: 'flightNav', knobs: {} }], [{ name: 'Glider 2', overrides: {}, knobs: {} }]].forEach((gx12) => {
            const other = applyLoaded({ ...s, customs: { gx12 } }, preset, 'gx12');
            assert.deepEqual([other.setup.presetNames.gx12, other.setup.presetSaved.gx12], ['Glider 2', null]);
        });
    });

    test('core cells of a loaded result are taken (no lock), and a result for another radio is refused', () => {
        const s = state();
        // GX12: cells on the core (ARM pair SA + SG, stabilisation SB) are kept, the checks judge them; a position the
        // switch lacks is dropped
        assert.deepEqual(applyLoaded(s, { ...loaded, overrides: { SB: { 0: BEEPER }, SA: { 0: BEEPER, 1: BEEPER }, SG: { 0: NAV_RTH }, SF: { 1: BEEPER, 7: NAV_RTH } } }, 'gx12').setup.overrides.gx12,
            { SB: { 0: BEEPER }, SA: { 0: BEEPER, 1: BEEPER }, SG: { 0: NAV_RTH }, SF: { 1: BEEPER } });
        assert.equal(applyLoaded(s, loaded, 'pocket'), null);
        assert.equal(applyLoaded(s, loaded, 'nope'), null);
        assert.equal(applyLoaded(s, { ...loaded, model: 'x' }, 'gx12'), null);
    });
});

// What the tab does with a switch change on a preset (takeRadioWizardPresetEdit, tabs/auxiliary.js): the findings of the
// preset model before and after
describe('a switch change on a preset: taken, refused or the way to Custom', () => {
    const COMMON = { servoChannels: [], conditionChannels: [], linkChannels: 12 };
    const findings = (preset, changes, more = {}) => presetModel({ ...COMMON, ...more, transmitter: 'horus', preset, changes }).edgetx.findings;
    const verdict = (preset, changes, more = {}) => presetEditVerdict(findings(preset, {}, more), findings(preset, changes, more));

    test('fits: taken', () => {
        assert.deepEqual(verdict('maidenTuning', { SE: { 0: BOX.NAV_POSHOLD } }), { kind: 'ok', findings: [] });
        assert.equal(verdict('maidenTuning', { SB: { 0: BOX.NAV_WP } }).kind, 'ok');
    });

    test('a guard: refused, with the guard\'s finding', () => {
        // ARM moved to the push button SH (no other channel of Maiden & Tuning uses it): ARM on a single button, refused
        const arm = verdict('maidenTuning', { SF: { 1: null }, SH: { 1: BOX.ARM } });
        assert.deepEqual([arm.kind, arm.findings.map((f) => f.code)[0]], ['refused', 'CORE_ARM']);
        // RTH on a switch off the mode channel: the way to Custom (PRESET_EDIT RTH_CHANNEL), not refused
        const rth = verdict('maidenTuning', { SB: { 0: BOX.NAV_RTH } });
        assert.deepEqual([rth.kind, rth.findings.map((f) => [f.code, f.reason])], ['custom', [['PRESET_EDIT', 'RTH_CHANNEL']]]);
        assert.deepEqual(verdict('maidenTuning', { SG: { 0: BOX.MANUAL } }).findings.map((f) => f.code), ['LAUNCH_EXCLUSIVE']);
        assert.equal(verdict('flightNav', { SG: { 0: BOX.NAV_LAUNCH } }).kind, 'refused');
    });

    test('does not fit the channels: the way to Custom', () => {
        const levels = verdict('maidenTuning', { SC: { 1: BOX.BEEPER } });
        assert.deepEqual([levels.kind, levels.findings.map((f) => f.code)], ['custom', ['TOO_MANY_LEVELS']]);
        const mode = verdict('flightNav', { SE: { 2: BOX.BEEPER } });
        assert.deepEqual([mode.kind, mode.findings.map((f) => [f.code, f.reason])], ['custom', [['PRESET_EDIT', 'MODE_CHANNEL']]]);
    });

    test('an error that was there before does not count against the change', () => {
        // a Servo Wizard channel on CH6: CORE_CHANNEL_RESERVED with and without the change
        const before = findings('maidenTuning', {}, { reservedChannels: [6] });
        assert.ok(before.some((f) => f.code === 'CORE_CHANNEL_RESERVED'));
        assert.equal(verdict('maidenTuning', { SE: { 0: BOX.NAV_POSHOLD } }, { reservedChannels: [6] }).kind, 'ok');
        // nothing at all before or after
        assert.deepEqual(presetEditVerdict(null, undefined), { kind: 'ok', findings: [] });
        // a new guard error next to a new channel error: refused wins (safer)
        const both = presetEditVerdict([], [{ level: 'error', code: 'TOO_MANY_LEVELS', text: 'a' }, { level: 'error', code: 'RTH_PRIORITY', text: 'b' }]);
        assert.equal(both.kind, 'refused');
        // warnings never block
        assert.equal(presetEditVerdict([], [{ level: 'warn', code: 'CORE_RTH', text: 'x' }]).kind, 'ok');
    });

    test('the changes per transmitter and preset; set back to none, the entry goes', () => {
        const s = state({ model: 'flightNav' });
        const a = withPresetChanges(s, 'horus', 'flightNav', { SB: { 1: BOX.BEEPER } });
        assert.deepEqual(presetChangesOf(a, 'horus', 'flightNav'), { SB: { 1: BOX.BEEPER } });
        assert.deepEqual([presetChangesOf(a, 'horus', 'maidenTuning'), presetChangesOf(a, 'gx12', 'flightNav')], [{}, {}]);
        assert.deepEqual(presetChangesOf(withPresetChanges(a, 'horus', 'flightNav', {}), 'horus', 'flightNav'), {});
        // editKey follows them: a dialog opened before a change does not apply after it
        assert.notEqual(editKey(a), editKey(s));
    });
});

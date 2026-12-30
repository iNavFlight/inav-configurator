#!/usr/bin/env node
/**
 * Ethos transmitters in the Modes & Radio Wizard (js/radioSetup/radios.js ETHOS_RADIOS), beta:
 *   - rows: ids, order, labels, inventories, no EdgeTX board; lookups;
 *   - drawings: through the per-drawing audit of tests/radio-avatar-drawings.test.mjs (it runs over these rows too),
 *     here the avatar of the template the wizard draws;
 *   - templates (js/radioSetup/rowTemplates.js ethosTemplate()): avatar, switch table and Model dropdown, no EdgeTX file;
 *   - model files naming an Ethos row: saved and loaded as for any row;
 *   - the tab: own group in the Transmitter dropdown, the beta note, FC and file actions as for any row, Save to Radio
 *     the Ethos way (its flow: tests/radio-ethos-tab.test.mjs), Load from Radio locked and refused; EdgeTX rows as
 *     before. The Ethos model itself: tests/radio-ethos-model.test.mjs, main process: tests/ethos-main.test.mjs.
 *
 * Expected values written by hand, never computed with the code under test:
 *   ids in the order maker, then name (case-insensitive; ' ' before '/' before 'R'): x18, x20pro, x20proaw, x20, x20r,
 *   xe, twxlite, x14, kavan_v15, kavan_v20.
 *   X20 row: SA-SE 3POS, SF 2POS, SG 3POS, SH SI SJ TOGGLE, SW1-SW6 function buttons; P1 P2 pots (printed S1, S2,
 *   drawings/x20.js), SL1-SL3 sliders (SL3 named S3 as in the firmware). XE row: SA 3POS, SB 2POS, SD SE 3POS, SH 2POS,
 *   SI SK SL 3POS; P1-P4, SL1-SL4 (SL1, SL2 printed L1, L2, drawings/xe.js). X20 Pro AW: as the X20 Pro, SG 2POS.
 *   KAVAN V15: as the X14, but SE 2POS and SF TOGGLE (the Ethos 26.2.1 simulators of the targets).
 *   Core proposal (customRadios.js effectiveCore()): ARM the first latching 2-position switch by name, stabilisation the
 *   first 3-position switch, RTH the next one: X20 SF / SA / SB, XE SB / SA / SD, Twin X Lite SC / SA / SB.
 *   Channels: CH5 ARM, CH6 stabilisation, CH7 RTH; X20 FC ranges: ARM SF Down 1500-2100 on CH5 (aux 0), ANGLE SA Up
 *   900-1250 and MANUAL SA Down 1750-2100 on CH6 (aux 1), NAV RTH SB Down 1750-2100 on CH7 (aux 2); box ids ARM 0,
 *   ANGLE 1, NAV RTH 10, MANUAL 12.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    RADIOS, ETHOS_RADIOS, TEMPLATES, PROFILES, BOX, MODES, isEthosRadio, radioById, radioForBoard, radioTemplateId, radioModelBoard,
    registerRowTemplates, unregisterRowTemplates, templateWithoutPresets, normalizeKnobs, planAdjustments, adjustmentsWritten, otherAdjustmentChannels, dependsOnChannel, planOsdLayouts, platformProfile,
    wizardPlatform, PRESETS, DEFAULT_RCMAP, ethosRowTargets, ethosModel,
} from '../js/radioSetup/index.js';
import { rcMapToString } from '../js/radioWizardPanel.js';
import { TEMPLATE_RADIO_BOARDS } from '../js/radioSetup/radioSd.js';
import { radioDrawing } from '../js/radioSetup/drawings/index.js';
import { normalizeWizardState } from '../js/radioWizard.js';
import { wizardModelPreset } from '../js/radioWizard.js';
import { normalizeWizardSetup, planApply } from '../js/radioWizardPanel.js';
import { assignmentModel, presetModel, checkStoredRanges } from '../js/radioWizardKnobs.js';
import { presetUsedSwitches } from '../js/radioWizardPreset.js';
import { normalizeCustomModels, linkCustoms, customModelName, modelChoices, saveCustom, customNameText, lostChanges } from '../js/radioWizardCustom.js';
import { presetChangesOf } from '../js/radioWizardEdit.js';
import { logicConditionChannelUses, triggerRcChannels } from '../js/gliderTriggers.js';
import {
    MODEL_FILE_FORMAT, MODEL_FILE_VERSION, modelFileData, serializeModelFile, parseModelFile, resolveModelFile, applyModelFile, readModelFile,
} from '../js/radioWizardFile.js';
import { buildAvatarModel } from '../js/radioAvatar.js';
import { renderAvatarSvg } from '../js/radioAvatarSvg.js';
import { auditSvg } from './helpers/avatarAudit.mjs';
import { TEXTS } from './helpers/avatarCheck.mjs';
import { tabSource as source, tabBlock as block, evaluate } from './helpers/tabSource.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const messages = JSON.parse(read('locale/en/messages.json'));
const text = (key, params = []) => params.reduce((t, p, i) => t.replaceAll(`$${i + 1}`, p), messages[key]?.message ?? `no text ${key}`);

const IDS = ['x18', 'x20pro', 'x20proaw', 'x20', 'x20r', 'xe', 'twxlite', 'x14', 'kavan_v15', 'kavan_v20'];
const FC_INPUT = { servoChannels: [], conditionChannels: [], reservedChannels: [], linkChannels: 12 };
const inventory = (id) => TEMPLATES[id].inventory.filter((e) => e.type !== 'trim').map((e) => `${e.name}:${e.type}`);
const state = (more = {}) => ({
    transmitter: 'horus', model: 'assignment', ...more,
    setup: linkCustoms(normalizeWizardSetup(more.setup || {}), normalizeCustomModels({})),
    knobs: normalizeKnobs({}),
    customs: normalizeCustomModels({}),
});

before(() => { registerRowTemplates(); });
after(() => { unregisterRowTemplates(); });

describe('Ethos rows (radios.js ETHOS_RADIOS)', () => {
    test('ten rows in the order of maker and name, ids unique and none of an EdgeTX row or a radio of the pilot\'s own', () => {
        assert.deepEqual(ETHOS_RADIOS.map((r) => r.id), IDS);
        const edgetx = new Set(RADIOS.map((r) => r.id));
        IDS.forEach((id) => {
            assert.equal(edgetx.has(id), false, id);
            assert.equal(id.startsWith('own-'), false, id);
        });
        for (let i = 1; i < ETHOS_RADIOS.length; i++) {
            const key = (r) => `${r.maker.toUpperCase()}|${r.label.toUpperCase()}`;
            assert.ok(key(ETHOS_RADIOS[i - 1]) < key(ETHOS_RADIOS[i]), ETHOS_RADIOS[i].id);
        }
        ETHOS_RADIOS.forEach((r) => assert.ok(r.label.startsWith(r.maker), r.id));
        assert.equal(radioById('x20').label, 'FrSky Tandem X20/X20S/X20 HD');
        assert.equal(radioById('kavan_v15').label, 'KAVAN V15');
        assert.deepEqual([radioById('x20pro').label, radioById('x20proaw').label], ['FrSky Tandem X20 Pro', 'FrSky Tandem X20 Pro AW']);
    });

    test('marked Ethos; no template, family, colour or EdgeTX board of their own', () => {
        ETHOS_RADIOS.forEach((r) => {
            assert.deepEqual([r.system, r.template, r.family, r.color, r.variants], ['ethos', null, null, null, []], r.id);
            assert.ok(r.targets.length > 0, r.id);
        });
        assert.deepEqual(radioById('x20').targets, ['X20', 'X20S', 'X20HD', 'X20SHD']);
        assert.ok(Object.isFrozen(ETHOS_RADIOS) && Object.isFrozen(ETHOS_RADIOS[0]) && Object.isFrozen(ETHOS_RADIOS[0].switches));
    });

    test('X20 and XE inventories as written by hand', () => {
        assert.deepEqual(radioById('x20').switches, [
            'SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:3POS', 'SF:2POS', 'SG:3POS', 'SH:TOGGLE', 'SI:TOGGLE', 'SJ:TOGGLE',
            'SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS', 'SW5:FS', 'SW6:FS',
        ]);
        assert.deepEqual(radioById('x20').pots, ['P1:POT', 'P2:POT', 'SL1:SLIDER', 'SL2:SLIDER', 'SL3:SLIDER']);
        assert.deepEqual(radioById('xe').switches, ['SA:3POS', 'SB:2POS', 'SD:3POS', 'SE:3POS', 'SH:2POS', 'SI:3POS', 'SK:3POS', 'SL:3POS',
            'SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS', 'SW5:FS', 'SW6:FS']);
        assert.deepEqual(radioById('x20proaw').switches, [
            'SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:3POS', 'SF:2POS', 'SG:2POS', 'SH:TOGGLE', 'SI:TOGGLE', 'SJ:TOGGLE', 'SK:2POS', 'SL:2POS',
            'SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS', 'SW5:FS', 'SW6:FS',
        ]);
        assert.deepEqual(radioById('kavan_v15').switches, ['SA:3POS', 'SB:3POS', 'SC:3POS', 'SD:3POS', 'SE:2POS', 'SF:TOGGLE', 'SG:TOGGLE', 'SH:TOGGLE',
            'SW1:FS', 'SW2:FS', 'SW3:FS', 'SW4:FS']);
        assert.deepEqual(radioById('xe').pots, ['P1:POT', 'P2:POT', 'P3:POT', 'P4:POT', 'SL1:SLIDER', 'SL2:SLIDER', 'SL3:SLIDER', 'SL4:SLIDER']);
    });

    test('lookups: found by id, never by a board; isEthosRadio() only for these rows', () => {
        IDS.forEach((id) => {
            assert.equal(radioById(id).id, id);
            assert.equal(isEthosRadio(id), true, id);
            assert.equal(radioForBoard(id), null, id);
            // an Ethos target may be named like an EdgeTX board (T14: the Jumper T14), it still finds no Ethos row
            radioById(id).targets.forEach((t) => assert.equal(isEthosRadio(radioForBoard(t)?.id), false, `${id} ${t}`));
            assert.equal(radioModelBoard(id), null, id);
        });
        ['horus', 'x9d', 'tx16s', 'own-abc', 'x10', '', null, undefined, 'toString'].forEach((id) => assert.equal(isEthosRadio(id), false, String(id)));
        // none of them is in the EdgeTX list
        assert.equal(RADIOS.length, 47);
    });

    test('a stored choice of an Ethos row is kept (shown, its buttons locked by the tab)', () => {
        assert.equal(normalizeWizardState({ transmitter: 'x20' }).transmitter, 'x20');
        assert.equal(normalizeWizardState({ transmitter: 'kavan_v20' }).transmitter, 'kavan_v20');
    });

    test('every row has a drawing with a front and a shoulder (XE: front only), sources without private notes', () => {
        IDS.forEach((id) => {
            const d = radioDrawing(id);
            assert.ok(d && d.front, id);
            assert.equal(d.top === null, id === 'xe', id);
            const file = read(`js/radioSetup/drawings/${id}.js`);
            assert.doesNotMatch(file, /radio-setup|FUNKEN|avatar-refs|facts\.json|inventory\.json|20\d\d-\d\d|\d\d\.\d\d\.20\d\d/, id);
        });
    });
});

describe('templates of the Ethos rows', () => {
    test('a generated template each, without model file, board or SD card; marked ethos', () => {
        IDS.forEach((id) => {
            const t = TEMPLATES[id];
            assert.equal(radioTemplateId(id), id, id);
            assert.deepEqual([t.ethos, t.generated, t.custom, t.noModelFile, t.edgetxRadioBoard], [true, true, true, true, null], id);
            assert.equal(TEMPLATE_RADIO_BOARDS[id], undefined, id);
            assert.deepEqual(t.rowPlaced, [], id);   // every element has its place in the drawing
            assert.equal(templateWithoutPresets(id), true, id);
        });
    });

    test('X20 and XE: elements as the rows list them, pots named as printed; function buttons drawn only', () => {
        assert.deepEqual(inventory('x20'), ['SA:3pos', 'SB:3pos', 'SC:3pos', 'SD:3pos', 'SE:3pos', 'SF:2pos', 'SG:3pos', 'SH:momentary', 'SI:momentary',
            'SJ:momentary', 'S1:pot', 'S2:pot', 'SL1:slider', 'SL2:slider', 'S3:slider']);
        assert.deepEqual(TEMPLATES.x20.shownButtons, ['SW1', 'SW2', 'SW3', 'SW4', 'SW5', 'SW6']);
        assert.deepEqual(inventory('xe'), ['SA:3pos', 'SB:2pos', 'SD:3pos', 'SE:3pos', 'SH:2pos', 'SI:3pos', 'SK:3pos', 'SL:3pos',
            'P1:pot', 'P2:pot', 'P3:pot', 'P4:pot', 'L1:slider', 'L2:slider', 'SL3:slider', 'SL4:slider']);
    });

    test('core proposal by hand: X20 SF / SA / SB, XE SB / SA / SD, Twin X Lite SC / SA / SB, KAVAN V15 SE / SA / SB', () => {
        const core = (id) => [PROFILES[id].core.ARM.sw, PROFILES[id].core.STAB.sw, PROFILES[id].core.RTH.sw];
        assert.deepEqual(core('x20'), ['SF', 'SA', 'SB']);
        assert.deepEqual(core('xe'), ['SB', 'SA', 'SD']);
        assert.deepEqual(core('twxlite'), ['SC', 'SA', 'SB']);
        assert.deepEqual(core('kavan_v15'), ['SE', 'SA', 'SB']);
    });

    test('the Custom model: switch table and FC ranges for viewing, no model file at all', () => {
        const { view, edgetx } = assignmentModel({ transmitter: 'x20', overrides: {}, ...FC_INPUT, modelName: 'X', board: radioModelBoard('x20') });
        assert.deepEqual(view.rows.filter((r) => r.channel).map((r) => [r.sw, r.channel]), [['SF', 5], ['SA', 6], ['SB', 7]]);
        assert.deepEqual(view.fcRanges, [
            { id: BOX.ARM, auxChannelIndex: 0, range: { start: 1500, end: 2100 } },
            { id: BOX.ANGLE, auxChannelIndex: 1, range: { start: 900, end: 1250 } },
            { id: BOX.MANUAL, auxChannelIndex: 1, range: { start: 1750, end: 2100 } },
            { id: BOX.NAV_RTH, auxChannelIndex: 2, range: { start: 1750, end: 2100 } },
        ]);
        assert.deepEqual([edgetx.ok, edgetx.noFile, edgetx.yaml, edgetx.path], [false, true, null, null]);
        // the Model dropdown: Custom only, no presets
        const choices = modelChoices({ ...state({ transmitter: 'x20' }) }).choices;
        assert.deepEqual(choices.filter((c) => c.group === 'custom').map((c) => c.value), ['assignment']);
    });

    test('the avatar the wizard draws from the template: every element placed, nothing overlaps', () => {
        IDS.forEach((id) => {
            const { view } = assignmentModel({ transmitter: id, overrides: {}, ...FC_INPUT, modelName: 'X', board: null });
            const model = buildAvatarModel(view, { radio: id });
            assert.deepEqual(model.unplaced, [], id);
            assert.equal(model.name, radioById(id).label, id);
            model.faces.forEach((face) => assert.deepEqual(auditSvg(renderAvatarSvg(model, face, TEXTS)), [], `${id} ${face}`));
            assert.deepEqual(model.faces, id === 'xe' ? ['front'] : ['front', 'top'], id);
        });
    });
});

describe('model files and Ethos rows', () => {
    test('a file is made for an Ethos row, naming it; it loads onto that row again', () => {
        ['x20', 'kavan_v15'].forEach((id) => {
            const s = state({ transmitter: id, setup: { names: { [id]: 'Glider' } } });
            const data = modelFileData(saveCustom(s, 'Glider'), { linkChannels: 12 });
            assert.deepEqual([data.name, data.transmitter, data.model.kind, data.linkChannels], ['Glider', { id, template: id, radio: null }, 'custom', 12], id);
            const parsed = parseModelFile(serializeModelFile(data));
            assert.equal(parsed.ok, true, id);
            const target = resolveModelFile(parsed.file);
            assert.deepEqual(target, { ok: true, transmitter: id, templateId: id }, id);
            const loaded = applyModelFile(state(), parsed.file, target);
            assert.equal(loaded.state.transmitter, id, id);
        });
    });

    test('a file naming an Ethos template on another row goes to the Ethos row; a preset on it is refused; EdgeTX as before', () => {
        const raw = (id, template, model = { kind: 'custom', overrides: {}, channels: {} }) => JSON.stringify({
            format: MODEL_FILE_FORMAT, formatVersion: MODEL_FILE_VERSION, configurator: '10.0.0', name: 'Glider',
            transmitter: { id, template, radio: null }, model, knobs: {}, videoSystem: null, linkChannels: 12, positions: null,
        });
        const resolve = (...args) => resolveModelFile(parseModelFile(raw(...args)).file);
        assert.deepEqual(resolve('horus', 'x20'), { ok: true, transmitter: 'x20', templateId: 'x20' });
        assert.deepEqual(resolve('x20', 'x20', { kind: 'preset', preset: PRESETS[0], changes: {} }), { ok: false, code: 'NO_PRESETS', params: [] });
        assert.deepEqual(resolve('tx16s', 'horus'), { ok: true, transmitter: 'tx16s', templateId: 'horus' });
        const moved = resolve('x20', 'horus');
        assert.deepEqual([moved.ok, radioTemplateId(moved.transmitter), moved.templateId], [true, 'horus', 'horus']);
        assert.equal(messages.auxiliaryRadioWizardModelFile_ETHOS, undefined);
    });
});

// ---- the tab -------------------------------------------------------------------------------------------------------

// A stand-in for jQuery: elements by selector (or made from '<tag>'), with what the tab sets on them
function fakeDom() {
    const els = {};
    const node = (tag) => ({ tag, classes: new Set(), attrs: {}, shown: null, children: [], value: undefined, label: undefined, data: {} });
    const wrap = (n) => {
        const api = {
            node: n,
            toggle(v) { n.shown = v; return api; },
            toggleClass(c, on) { if (on) n.classes.add(c); else n.classes.delete(c); return api; },
            hasClass: (c) => n.classes.has(c),
            attr(k, v) { if (v === undefined) return n.attrs[k]; n.attrs[k] = v; return api; },
            empty() { n.children = []; return api; },
            append(...items) { items.flat().forEach((i) => n.children.push(i.node || i)); return api; },
            appendTo(parent) { parent.node.children.push(n); return api; },
            val(v) { if (v === undefined) return n.value; n.value = v; return api; },
            text(t) { if (t === undefined) return n.label; n.label = t; return api; },
            data(k, v) { if (v === undefined) return n.data[k]; n.data[k] = v; return api; },
        };
        return api;
    };
    const $ = (sel) => {
        if (typeof sel === 'string' && sel.startsWith('<')) return wrap(node(sel.slice(1, -1)));
        if (!els[sel]) els[sel] = node(sel);
        return wrap(els[sel]);
    };
    return { $, els };
}

const BUTTONS = ['.radio-wizard-custom-save', '.radio-wizard-load', '.radio-wizard-load-file', '.radio-wizard-apply-fc', '.radio-wizard-apply-radio'];

describe('tab: the Transmitter dropdown', () => {
    test('EdgeTX and Ethos rows in one list by maker, then name; then the pilot\'s own radios in their group', () => {
        const { $, els } = fakeDom();
        evaluate([source('fillRadioWizardTransmitters')], {
            $, RADIOS, ETHOS_RADIOS, radioWizardRadioEditor: null, radioWizardRadios: [], draftUnsaved: () => false, NEW_RADIO_VALUE: 'new-radio',
            radioWizardPlainMessage: (key) => key, i18n: { getMessage: (key) => key }, radioWizardState: { transmitter: 'x20' },
        }, 'fillRadioWizardTransmitters')();
        const select = els['#radio-wizard-transmitter'];
        const options = select.children.filter((c) => c.tag === 'option');
        const groups = select.children.filter((c) => c.tag === 'optgroup');
        const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });
        const expected = RADIOS.concat(ETHOS_RADIOS).sort((a, b) => byName(a.maker, b.maker) || byName(a.label, b.label));
        assert.deepEqual(options.map((o) => o.value), expected.map((r) => r.id));
        assert.equal(options.length, RADIOS.length + IDS.length);
        // FrSky Ethos rows follow the FrSky EdgeTX rows, before Jumper; KAVAN after Jumper
        const ids = options.map((o) => o.value);
        const makerOf = new Map(expected.map((r) => [r.id, r.maker]));
        assert.deepEqual([...new Set(ids.map((id) => makerOf.get(id)))], ['BETAFPV', 'Fatfish', 'FlySky', 'FrSky', 'HelloRadioSky', 'iFlight', 'Jumper', 'KAVAN', 'RadioMaster']);
        assert.deepEqual(groups.map((g) => g.attrs.label), ['auxiliaryRadioWizardRadioGroup']);
        assert.deepEqual(groups[0].children.map((o) => o.value), ['new-radio']);
        assert.equal(select.value, 'x20');
        assert.equal(text('auxiliaryRadioWizardRadioGroup'), 'Custom EdgeTX radios');
    });
});

describe('tab: the model row with an Ethos row chosen', () => {
    // renderRadioWizard() with a model that would allow every button
    const render = (transmitter, { sd = true, noFile = false, ethos = null } = {}) => {
        const { $, els } = fakeDom();
        const computed = {
            plan: { ok: true }, adjust: { ok: true }, edgetx: { ok: !noFile, noFile }, ethos, fcFindings: [], radioFindings: [], view: { transmitter }, preset: null,
        };
        evaluate([source('radioWizardEthosShown'), source('renderRadioWizard')], {
            $, isEthosRadio, radioWizardState: { enabled: true, transmitter }, radioWizardTab: {}, radioWizardShown: true,
            radioWizardCompute: () => computed, showRadioWizardExpanded: () => {}, showRadioWizardVideo: () => {}, radioWizardFindingTexts: () => [],
            window: { electronAPI: sd ? { radioSdInspect: () => {} } : {} }, isCustomRadio: () => false, radioWizardTemplateId: () => transmitter,
            radioWizardPositionKind: () => null, positionEditActive: () => false, radioWizardPositionEdit: null, renderRadioWizardTranscribe: () => {},
            renderRadioWizardCustom: () => {}, renderRadioWizardTable: () => {}, renderRadioWizardAvatar: () => {}, radioWizardLoadRefresh: null,
        }, 'renderRadioWizard')();
        const at = (sel) => els[`.tab-auxiliary ${sel}`];
        return {
            // a button the render never touches (the file buttons) is free: [name, disabled, aria-disabled or 'false']
            locked: BUTTONS.map((b) => (at(b) ? [b, at(b).classes.has('disabled'), at(b).attrs['aria-disabled']] : [b, false, 'false'])),
            note: at('.radio-wizard-ethos').shown,
            sd: at('.radio-wizard-sd').shown,
        };
    };

    test('an Ethos row: FC, both file buttons and Save to Radio free when its Ethos model is ok; Load from Radio locked; the note shown', () => {
        const free = (b) => [b, b === '.radio-wizard-load', String(b === '.radio-wizard-load')];
        IDS.forEach((id) => {
            const r = render(id, { noFile: true, ethos: { ok: true } });
            assert.deepEqual(r.locked, BUTTONS.map(free), id);
            assert.equal(r.note, true, id);
            assert.equal(r.sd, true, id);
        });
        // an Ethos model that may not go to the radio (an error, or no measured simulator for the row): Save to Radio locked
        const notOk = render('x20', { noFile: true, ethos: { ok: false } });
        assert.deepEqual(notOk.locked.find(([b]) => b === '.radio-wizard-apply-radio'), ['.radio-wizard-apply-radio', true, 'true']);
        // the browser build has no access to the radio: those two stay hidden there, as for every radio
        assert.equal(render('x20', { sd: false, noFile: true, ethos: { ok: true } }).sd, false);
    });

    test('an EdgeTX row as before: nothing locked that the model allows, no note', () => {
        const r = render('horus');
        assert.deepEqual(r.locked, BUTTONS.map((b) => [b, false, 'false']));
        assert.equal(r.note, false);
        assert.equal(r.sd, true);
        // a radio of the pilot's own without radio.yml: no SD buttons, as before
        assert.equal(render('own-abc', { noFile: true }).sd, false);
    });

    test('the note is an existing note box of the tab with its English text', () => {
        const html = read('tabs/auxiliary.html');
        assert.match(html, /<div class="note radio-wizard-ethos" style="display: none">\s*<div class="note_spacer">\s*<p i18n="auxiliaryRadioWizardEthos"><\/p>/);
        assert.equal(text('auxiliaryRadioWizardEthos'), 'Ethos support is beta. Ethos models are generated with FrSky\'s Ethos simulator and need Ethos 26.2 or newer on the radio. Check the model on the radio before flying. Loading a model from the radio is not supported yet.');
    });

    test('the table to set a radio up by hand is not shown for an Ethos row', () => {
        const run = (transmitter) => {
            const { $, els } = fakeDom();
            evaluate([source('radioWizardEthosShown'), source('renderRadioWizardTranscribe')], {
                $, isEthosRadio, radioWizardState: { transmitter }, TEMPLATES, radioWizardTemplateId: () => transmitter,
                transcribeRows: () => [], i18n: { getMessage: (k) => k }, radioWizardPlainMessage: (k) => k,
            }, 'renderRadioWizardTranscribe')({ edgetx: { noFile: true }, view: {} });
            return els['.tab-auxiliary .radio-wizard-transcribe'].shown;
        };
        assert.equal(run('x20'), false);
        assert.equal(run('own-abc'), true);   // a radio of the pilot's own without radio.yml: as before
    });
});

describe('tab: the actions with an Ethos row', () => {
    // Each action with the real check; the first thing it would do is recorded
    const ACTIONS = {
        saveRadioWizardCustom: (calls) => ({
            customNameText: () => { calls.push('name'); return 'Glider'; }, planCustomSave: () => { calls.push('plan'); return null; },
            radioWizardAssignment: () => ({}),
        }),
        loadRadioWizardFromFile: (calls) => ({
            radioWizardRadioEditor: { isOpen: () => false },
            readModelFile: async () => { calls.push('open'); return { status: 'canceled' }; }, window: { electronAPI: {} },
            radioWizardPlainMessage: (k) => k, radioWizardShown: true,
        }),
        applyRadioWizardToFc: (calls) => ({ radioWizardCompute: () => { calls.push('compute'); return null; } }),
        applyRadioWizardToRadio: (calls) => ({
            askRadioWizardCard: async () => { calls.push('card'); return null; }, radioWizardTemplateId: () => null,
            applyEthosRadioWizardToRadio: async () => { calls.push('ethos'); },
        }),
        loadRadioWizardFromRadio: (calls) => ({ askRadioWizardCard: async () => { calls.push('card'); return null; } }),
    };
    const run = async (name, transmitter) => {
        const calls = [];
        await evaluate([source('radioWizardEthosShown'), source(name)], {
            isEthosRadio, radioWizardState: { transmitter }, ...ACTIONS[name](calls),
        }, name)('title');
        return calls;
    };

    ['saveRadioWizardCustom', 'loadRadioWizardFromFile', 'applyRadioWizardToFc'].forEach((name) => {
        test(`${name}: an Ethos row goes on as an EdgeTX row`, async () => {
            for (const id of IDS.concat('horus')) assert.ok((await run(name, id)).length > 0, `${name} ${id}`);
        });
    });

    test('applyRadioWizardToRadio: an Ethos row takes the Ethos way, an EdgeTX row the SD card', async () => {
        for (const id of IDS) assert.deepEqual(await run('applyRadioWizardToRadio', id), ['ethos'], id);
        assert.deepEqual(await run('applyRadioWizardToRadio', 'horus'), ['card']);
    });

    test('loadRadioWizardFromRadio: nothing done for an Ethos row; an EdgeTX row goes on', async () => {
        for (const id of IDS) assert.deepEqual(await run('loadRadioWizardFromRadio', id), [], id);
        assert.ok((await run('loadRadioWizardFromRadio', 'horus')).length > 0);
    });

    test('a locked button (keyboard Enter or click) runs no action', async () => {
        const ran = [];
        const button = (disabled) => ({ hasClass: (c) => c === 'disabled' && disabled, text: () => 'Save Settings to Flight Controller' });
        const scope = { radioWizardBusy: false, console, radioWizardNotice: () => {}, radioWizardSdText: (k) => k };
        const runAction = evaluate([source('runRadioWizardAction')], scope, 'runRadioWizardAction');
        await runAction(button(true), async () => { ran.push('locked'); });
        await runAction(button(false), async () => { ran.push('free'); });
        assert.deepEqual(ran, ['free']);
    });

    test('the FC plan of an Ethos row as of any row; its Ethos model for the row\'s first target, sticks in the FC\'s order', () => {
        const compute = (transmitter, rcMap = [0, 1, 3, 2]) => evaluate(
            [block(/^const RADIO_WIZARD_FILE_FINDINGS = .*$/m), ...['radioWizardEthosShown', 'radioWizardCompute', 'radioWizardAssignment', 'radioWizardModelInput',
                'radioWizardPresetModel', 'radioWizardReservedChannels', 'gliderChannelNumber', 'radioWizardOsdPlan', 'radioWizardOsdVideo',
                'radioWizardPlatform', 'radioWizardProfile', 'radioWizardOfferedIds', 'radioWizardEthosModel'].map(source)],
            {
                isEthosRadio, ethosRowTargets, ethosModel, TEMPLATES, rcMapToString, DEFAULT_RCMAP,
                radioWizardTemplateId: () => radioTemplateId(transmitter), radioWizardTab: { knownIds: MODES.map((m) => m.id), auxChannelCount: 12 },
                FC: { MODE_RANGES: [], RC_MAP: rcMap, CONFIG: { name: 'Test' } }, wizardModelPreset, radioWizardModel: 'assignment', checkStoredRanges,
                radioWizardStoredRanges: [], planApply, assignmentModel, presetModel, presetUsedSwitches, radioWizardKnobs: normalizeKnobs({}),
                radioWizardSetup: normalizeWizardSetup({}), radioWizardState: { voice: false, transmitter }, radioWizardCustoms: normalizeCustomModels({}),
                customModelName, radioModelBoard, presetChangesOf, radioWizardKnobServoChannels: [], radioWizardRssiChannel: 0, radioWizardSettingChannels: [], triggerRcChannels, adjustmentsWritten,
                radioWizardConditionChannels: () => [], radioWizardKnobFunctions: {}, radioWizardLink: { id: 12 },
                radioWizardRangeLogic: 'OR', glider: { conditions: [], channel: {} }, logicConditionChannelUses, otherAdjustmentChannels, dependsOnChannel, gliderLabel: (k) => k, FIRST_AUX_CHANNEL: 5, radioWizardPlainMessage: (k) => k,
                planAdjustments, radioWizardArming: null, radioWizardAdjustments: [], planOsdLayouts, radioWizardOsd: null, radioWizardVideo: null,
                CONFIGURATOR: { connectionValid: false }, PROFILES, platformProfile, wizardPlatform,
            },
            'radioWizardCompute()');
        const ethos = compute('x20');
        assert.deepEqual([ethos.plan.ok, ethos.edgetx.ok, ethos.edgetx.noFile], [true, false, true]);
        assert.equal(ethos.plan.ranges.length, 4);
        assert.deepEqual([ethos.ethos.ok, ethos.ethos.target, ethos.ethos.modelName, ethos.ethos.patch.name], [true, 'X20', 'Test', 'Test']);
        // AETR (RC_MAP [0, 1, 3, 2]): CH1 aileron (member 3) .. CH4 rudder (member 0); SF SA SB on CH5-7
        assert.deepEqual(ethos.ethos.channels.map((c) => [c.channel, c.name, c.member]),
            [[1, 'Ail', 3], [2, 'Ele', 1], [3, 'Thr', 2], [4, 'Rud', 0], [5, 'SF', 5], [6, 'SA', 0], [7, 'SB', 1]]);
        // the Ethos findings stand with the radio's, never with the FC's
        assert.ok(ethos.radioFindings.some((f) => f.code === 'NO_BASICS'));
        assert.ok(!ethos.fcFindings.some((f) => f.code === 'NO_BASICS'));
        // the FC's stick order unknown: the default, and said
        const unknown = compute('x20', null);
        assert.deepEqual(unknown.ethos.channels.slice(0, 4).map((c) => c.name), ['Ail', 'Ele', 'Thr', 'Rud']);
        assert.ok(unknown.ethos.findings.some((f) => f.code === 'RCMAP_DEFAULT'));
        // the XE row: its first target (the tab asks between XE and XE RS before it writes); SB SA SD on CH5-7
        const xe = compute('xe');
        assert.deepEqual([xe.plan.ok, xe.ethos.ok, xe.ethos.target], [true, true, 'XE']);
        assert.deepEqual(xe.ethos.channels.slice(4).map((c) => [c.channel, c.name, c.member]), [[5, 'SB', 1], [6, 'SA', 0], [7, 'SD', 3]]);
        const edgetx = compute('horus');
        assert.deepEqual([edgetx.plan.ok, edgetx.edgetx.ok, edgetx.ethos], [true, true, null]);
    });

    test('no SD card write plan for an Ethos row', () => {
        const plan = evaluate([source('radioWizardEthosShown'), source('radioWizardCardPlan')], {
            isEthosRadio, radioWizardState: { transmitter: 'x20' }, radioWizardShown: true,
            radioWizardCompute: () => { throw new Error('computed'); },
        }, 'radioWizardCardPlan')({ ok: true, modelFiles: [] });
        assert.equal(plan, null);
    });

    test('Load Model from File with an EdgeTX row chosen: a file naming an Ethos row loads onto that row', async () => {
        const file = JSON.stringify({
            format: MODEL_FILE_FORMAT, formatVersion: MODEL_FILE_VERSION, configurator: '10.0.0', name: 'Glider',
            transmitter: { id: 'x20', template: 'x20', radio: null }, model: { kind: 'custom', overrides: {}, channels: {} }, knobs: {}, videoSystem: null, linkChannels: 12, positions: null,
        });
        const { $ } = fakeDom();
        const h = { set: null, notices: [], link: null };
        await evaluate([source('radioWizardEthosShown'), source('loadRadioWizardFromFile')], {
            isEthosRadio, radioWizardState: { transmitter: 'horus' }, radioWizardRadioEditor: { isOpen: () => false }, TEMPLATES, $,
            readModelFile, parseModelFile, resolveModelFile, applyModelFile, lostChanges, radioWizardRadios: [], radioWizardShown: true,
            radioWizardAssignment: () => state(), movablePositions: () => ({}), filePositionsDiffer: () => false, radioWizardMovablePositions: () => null,
            setRadioWizardLink: (n) => { h.link = n; }, radioWizardLink: { id: 12 }, radioWizardVideo: null, GUI: { log() {} },
            window: { electronAPI: { showOpenDialog: async () => ({ canceled: false, filePaths: ['/x/f.inavradio.json'] }), readFile: async () => ({ error: false, data: file }) } },
            radioWizardPlainMessage: text, radioWizardNotice: async (title, what) => { h.notices.push(what); },
            setRadioWizardAssignment: (s) => { h.set = s; }, radioWizardArmNotice: async () => {},
        }, 'loadRadioWizardFromFile')('Load Model File from File');
        assert.deepEqual([h.set.transmitter, h.notices, h.link], ['x20', [], 12]);
    });
});

test('Save Model in the tab: the file of an Ethos row names it', async () => {
    const writes = [];
    const scope = {
        isEthosRadio, radioWizardState: { transmitter: 'x20' },
        customNameText, planCustomSave: () => ({ ok: true, name: 'Glider', overwrites: null }), linkedModel: () => null, modelUnsaved: () => true, saveCustom,
        editKey: () => 'k', modelFileData, serializeModelFile, writeModelFile: async (api, w) => { writes.push(JSON.parse(w.text).transmitter); return { status: 'saved', filePath: '/x' }; },
        radioWizardAssignment: () => saveCustom(state({ transmitter: 'x20', setup: { names: { x20: 'Glider' } } }), 'Glider'),
        radioWizardRadios: [], radioWizardLink: { id: 12 }, radioWizardVideo: null, radioWizardOsdVideo: () => null,
        window: { electronAPI: { appGetVersion: () => '10.0.0' } }, radioWizardShown: true, radioWizardPlainMessage: text,
        radioWizardMovablePositions: () => ({}), radioWizardTemplateId: () => 'x20', setRadioWizardAssignment: () => { writes.push('set'); }, GUI: { log() {} },
    };
    await evaluate([source('radioWizardEthosShown'), source('saveRadioWizardCustom')], scope, 'saveRadioWizardCustom')('Save Model to File');
    assert.deepEqual(writes, [{ id: 'x20', template: 'x20', radio: null }, 'set']);
});

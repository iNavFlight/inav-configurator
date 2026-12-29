/**
 * A model of the Modes & Radio Wizard as a file on the computer (js/radioWizardFile.js) and the two buttons of the model
 * row that use it (tabs/auxiliary.js saveRadioWizardCustom(), loadRadioWizardFromFile()): the file of each kind of model,
 * the way back, files that are not ours, broken or newer, the file name offered, a cancelled dialog, a radio of the
 * pilot's own that is not on this computer. No DOM, no file system: the file API is a stand-in.
 *
 * Expected values by hand: the rows of js/radioSetup/radios.js (tx16s and horus share the template horus), the knobs of
 * the X10 / TX16S template (S1, S2, LS, RS, templates.js), the cells of the existing tests (SB Up BEEPER on the Custom
 * model and as a switch change of Maiden & Tuning, tests/radio-wizard-custom.test.mjs), radio ids as base 36 of the time
 * given (11 = own-b, 12 = own-c, customRadios.js newRadioId()).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BOX, TEMPLATES, registerCustomRadios, registerRowTemplates, unregisterRowTemplates } from '../js/radioSetup/index.js';
import { normalizeKnobs } from '../js/radioSetup/knobs.js';
import { normalizeWizardSetup } from '../js/radioWizardPanel.js';
import { presetChangesOf, editKey } from '../js/radioWizardEdit.js';
import {
    normalizeCustomModels, linkCustoms, saveCustom, planCustomSave, customNameText, linkedModel, modelUnsaved, lostChanges, linkedCustom, linkedPreset,
} from '../js/radioWizardCustom.js';
import { newDraft, addElement, setRadioName, planRadioSave, saveRadio, moveElement } from '../js/radioWizardRadio.js';
import {
    MODEL_FILE_FORMAT, MODEL_FILE_VERSION, modelFileName, modelFileData, serializeModelFile, parseModelFile, resolveModelFile, applyModelFile,
    writeModelFile, readModelFile, filePositionsDiffer,
} from '../js/radioWizardFile.js';
import { positionEditKind, movablePositions, withMovablePositions } from '../js/radioAvatarPositions.js';
import { tabSource as source, evaluate } from './helpers/tabSource.mjs';

const { BEEPER, OSD_ALT_1, NAV_POSHOLD, NAV_ALTHOLD } = BOX;

after(() => registerCustomRadios([]));

const state = (more = {}) => ({
    transmitter: 'horus', model: 'assignment', ...more,
    setup: linkCustoms(normalizeWizardSetup(more.setup || {}), normalizeCustomModels(more.customs || {})),
    knobs: normalizeKnobs(more.knobs || {}),
    customs: normalizeCustomModels(more.customs || {}),
});

// What Save Model writes for a state: saved under its name first, as the tab does
const fileOf = (s, more = {}) => {
    const saved = saveCustom(s, customNameText(s));
    return { saved, text: serializeModelFile(modelFileData(saved, { linkChannels: 12, ...more })) };
};
// What Load Model from File makes of a text on a state
const load = (s, text, radios = []) => {
    const parsed = parseModelFile(text);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    const target = resolveModelFile(parsed.file, radios, 12);
    assert.equal(target.ok, true, JSON.stringify(target));
    return { parsed, target, ...applyModelFile(s, parsed.file, target) };
};

// A radio by hand: SA 2-pos (ARM), SB / SC / SD 3-pos (STAB, RTH, free), SE momentary, S1 pot
function ownRadio(radios = [], now = 11, name = 'Trainer') {
    let d = newDraft();
    [['2pos', 0.1, 0.2], ['3pos', 0.2, 0.2], ['3pos', 0.8, 0.2], ['3pos', 0.9, 0.2], ['momentary', 0.85, 0.3], ['pot', 0.4, 0.1]].forEach(([type, x, y]) => {
        d = addElement(d, { type, face: 'front', x, y }).draft;
    });
    d = setRadioName(d, name);
    const plan = planRadioSave(radios, d, now);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    return saveRadio(radios, d, plan);
}

describe('the file of each kind of model', () => {
    test('Custom model on the TX16S: every field as written by hand', () => {
        const s = state({ transmitter: 'tx16s', setup: { overrides: { horus: { SB: { 0: BEEPER } } }, names: { horus: 'Glider' } }, knobs: { horus: { S1: { steps: [OSD_ALT_1, null] } } } });
        const { text } = fileOf(s, { videoSystem: 'HDZERO', linkChannels: 16, version: '10.0.0' });
        assert.deepEqual(JSON.parse(text), {
            format: 'inav-radio-wizard-model', formatVersion: 2, configurator: '10.0.0', name: 'Glider',
            transmitter: { id: 'tx16s', template: 'horus', radio: null },
            model: { kind: 'custom', overrides: { SB: { 0: BEEPER } }, channels: {} },
            knobs: { S1: { steps: [OSD_ALT_1, null] } },
            videoSystem: 'HDZERO', linkChannels: 16, positions: null,
        });
        assert.equal(text.endsWith('}\n'), true);
        // none known: null
        assert.deepEqual([JSON.parse(fileOf(s, { linkChannels: 9 }).text).linkChannels, JSON.parse(fileOf(s, { videoSystem: '' }).text).videoSystem], [null, null]);
        // a transmitter without a template: no file
        assert.equal(modelFileData({ ...s, transmitter: 'nope' }), null);
    });

    test('the radio link: ExpressLRS in linkChannels as ever, FrSky by its id in link', () => {
        const s = state({ setup: { names: { horus: 'Glider' } } });
        const written = (linkChannels) => JSON.parse(fileOf(s, { linkChannels }).text);
        // ExpressLRS: the file as before, no field link
        [8, 12, 16].forEach((id) => {
            const data = written(id);
            assert.deepEqual([data.linkChannels, 'link' in data, Object.keys(data).at(-2)], [id, false, 'linkChannels'], String(id));
        });
        // FrSky: linkChannels null, so a reader that does not know the field keeps its own link
        ['frsky8', 'frsky16', 'frskyR9'].forEach((id) => {
            const data = written(id);
            assert.deepEqual([data.linkChannels, data.link], [null, id], id);
            assert.deepEqual(Object.keys(data).slice(-3), ['linkChannels', 'link', 'positions'], id);
        });
        // round trip: the id comes back for every link
        [8, 12, 16, 'frsky8', 'frsky16', 'frskyR9'].forEach((id) => {
            assert.equal(parseModelFile(fileOf(s, { linkChannels: id }).text).file.linkChannels, id, String(id));
        });
        assert.deepEqual([written('frsky24').linkChannels, 'link' in written('frsky24'), 'link' in written('16')], [null, false, false]);
    });

    test('reading the link of files old and new', () => {
        const base = JSON.parse(fileOf(state({ setup: { names: { horus: 'Glider' } } })).text);
        const read = (fields) => parseModelFile(JSON.stringify({ ...base, ...fields }));
        const link = (fields) => read(fields).file.linkChannels;
        // a file from before the FrSky links: ExpressLRS
        assert.deepEqual([8, 12, 16, null].map((linkChannels) => link({ linkChannels })), [8, 12, 16, null]);
        const { linkChannels: _, ...without } = base;
        assert.equal(parseModelFile(JSON.stringify(without)).file.linkChannels, null);
        // FrSky; an id this configurator does not know counts as none, or as the ExpressLRS link beside it
        assert.deepEqual([link({ linkChannels: null, link: 'frskyR9' }), link({ linkChannels: null, link: 'crossfire12' }), link({ linkChannels: 16, link: 'nope' })],
            ['frskyR9', null, 16]);
        // the ExpressLRS ids are no values of link, a FrSky id none of linkChannels
        assert.deepEqual([link({ linkChannels: null, link: '12' }), link({ linkChannels: null, link: null })], [null, null]);
        assert.deepEqual([read({ link: 12 }).code, read({ link: ['frsky8'] }).code, read({ linkChannels: 'frsky8' }).code], ['BROKEN', 'BROKEN', 'BROKEN']);
    });

    test('preset with and without switch changes', () => {
        const plain = state({ model: 'maidenTuning', setup: { presetNames: { horus: 'Maiden' } } });
        assert.deepEqual(JSON.parse(fileOf(plain).text).model, { kind: 'preset', preset: 'maidenTuning', changes: {} });
        const changed = state({ model: 'maidenTuning', setup: { presetNames: { horus: 'Maiden' }, presetChanges: { horus: { maidenTuning: { SB: { 0: BEEPER } } } } } });
        const data = JSON.parse(fileOf(changed).text);
        assert.deepEqual(data.model, { kind: 'preset', preset: 'maidenTuning', changes: { SB: { 0: BEEPER } } });
        assert.equal(data.name, 'Maiden');
    });
});

describe('the way back', () => {
    const CUSTOM = { transmitter: 'tx16s', setup: { overrides: { horus: { SB: { 0: BEEPER }, SC: { 2: NAV_ALTHOLD } } }, names: { horus: 'Glider' } }, knobs: { horus: { S1: { steps: [OSD_ALT_1, null] } } } };

    test('Custom model on another computer: transmitter, cells, knobs and name; a copy of no saved model, so unsaved', () => {
        const { text } = fileOf(state(CUSTOM));
        const other = state({ setup: { overrides: { horus: {} } } });
        const { state: next, dropped } = load(other, text);
        assert.equal(dropped, false);
        assert.deepEqual([next.transmitter, next.model, next.setup.names.horus, next.setup.saved.horus], ['tx16s', 'assignment', 'Glider', null]);
        assert.deepEqual(next.setup.overrides.horus, { SB: { 0: BEEPER }, SC: { 2: NAV_ALTHOLD } });
        assert.deepEqual(next.knobs.horus, { S1: { steps: [OSD_ALT_1, null] } });
        assert.equal(modelUnsaved(next), true);
        assert.deepEqual(next.customs, other.customs);   // the dropdown is not touched by loading
    });

    test('on the computer it was saved on: the saved model of that name again, without unsaved changes', () => {
        const { saved, text } = fileOf(state(CUSTOM));
        const elsewhere = { ...saved, model: 'maidenTuning', setup: { ...saved.setup, overrides: { ...saved.setup.overrides, horus: {} }, saved: { horus: null } } };
        const { state: next } = load(elsewhere, text);
        assert.equal(linkedCustom(next).name, 'Glider');
        assert.equal(modelUnsaved(next), false);
        // a saved model of that name with other cells: no copy of it (Save Model then asks before it overwrites it)
        const differs = { ...elsewhere, customs: { ...elsewhere.customs, horus: [{ name: 'Glider', overrides: { SB: { 0: NAV_POSHOLD } }, knobs: {} }] } };
        assert.equal(load(differs, text).state.setup.saved.horus, null);
        assert.equal(planCustomSave(load(differs, text).state, 'Glider').overwrites, 'Glider');
    });

    test('preset without and with switch changes; the Custom model stays', () => {
        [{}, { SB: { 0: BEEPER } }].forEach((changes) => {
            const s = state({ model: 'maidenTuning', setup: { presetNames: { horus: 'Maiden' }, presetChanges: { horus: { maidenTuning: changes } } }, knobs: { horus: { S2: { steps: [OSD_ALT_1, null] } } } });
            const { saved, text } = fileOf(s);
            const other = state({ setup: { overrides: { horus: { SC: { 2: NAV_ALTHOLD } } } } });
            const { state: next, dropped } = load(other, text);
            assert.equal(dropped, false);
            assert.deepEqual([next.transmitter, next.model, next.setup.presetNames.horus, next.setup.presetSaved.horus], ['horus', 'maidenTuning', 'Maiden', null]);
            assert.deepEqual(presetChangesOf(next, 'horus', 'maidenTuning'), changes);
            assert.deepEqual(next.knobs.horus, { S2: { steps: [OSD_ALT_1, null] } });
            assert.deepEqual(next.setup.overrides.horus, { SC: { 2: NAV_ALTHOLD } });
            // where it was saved: its saved preset model
            const back = load({ ...saved, model: 'assignment', setup: { ...saved.setup, presetSaved: { horus: null }, presetNames: { horus: '' } } }, text).state;
            assert.equal(linkedPreset(back).name, 'Maiden');
            assert.equal(modelUnsaved(back), false);
            // a saved preset model of that name with other switch changes or knobs: no copy of it
            [{ changes: { SC: { 0: BEEPER } } }, { knobs: {} }].forEach((other) => {
                const entry = { ...saved.customs.horus[0], ...other };
                const s2 = { ...saved, customs: { ...saved.customs, horus: [entry] } };
                assert.equal(load(s2, text).state.setup.presetSaved.horus, null, JSON.stringify(other));
            });
        });
    });

    test('the transmitter: the file\'s row while it has the template, else the first row of that template', () => {
        const parsed = parseModelFile(fileOf(state(CUSTOM)).text).file;
        const at = (id, template = 'horus') => resolveModelFile({ ...parsed, transmitter: { id, template, radio: null } }).transmitter;
        assert.deepEqual([at('tx16s'), at('t15pro'), at('gone'), at('gx12', 'gx12')], ['tx16s', 'horus', 'horus', 'gx12']);
    });

    test('cells and knobs that do not fit are left out and said so', () => {
        const data = JSON.parse(fileOf(state(CUSTOM)).text);
        data.model.overrides.XX = { 0: BEEPER };
        let r = load(state(), JSON.stringify(data));
        assert.deepEqual([r.dropped, r.state.setup.overrides.horus], [true, { SB: { 0: BEEPER }, SC: { 2: NAV_ALTHOLD } }]);
        delete data.model.overrides.XX;
        data.knobs.P9 = { steps: [OSD_ALT_1, null] };
        r = load(state(), JSON.stringify(data));
        assert.deepEqual([r.dropped, r.state.knobs.horus], [true, { S1: { steps: [OSD_ALT_1, null] } }]);
    });

    test('loading over changes that are not saved: lostChanges() sees them (the tab asks)', () => {
        const { text } = fileOf(state(CUSTOM));
        const busy = state({ setup: { overrides: { horus: { SD: { 0: NAV_POSHOLD } } } } });
        const { state: next, target } = load(busy, text);
        assert.notEqual(lostChanges({ ...busy, transmitter: target.transmitter }, next), null);
        assert.equal(lostChanges({ ...state(), transmitter: target.transmitter }, load(state(), text).state), null);
    });
});

describe('a radio of the pilot\'s own', () => {
    const custom = (radios) => state({
        transmitter: radios[0].id,
        setup: { overrides: { [radios[0].id]: { SD: { 0: NAV_POSHOLD }, SE: { 1: BEEPER } } }, names: { [radios[0].id]: 'Trainer1' } },
    });

    test('its whole definition goes into the file; here it is found by what it is, also when drawn elsewhere', () => {
        const { radios } = ownRadio();
        registerCustomRadios(radios);
        const s = custom(radios);
        const data = modelFileData(saveCustom(s, 'Trainer1'), { radios });
        assert.deepEqual(data.transmitter, { id: 'own-b', template: 'own-b', radio: radios[0] });
        assert.notEqual(data.transmitter.radio, radios[0]);   // a copy
        const text = serializeModelFile(data);
        const { state: next, target } = load(state(), text, radios);
        assert.deepEqual([target.transmitter, target.addRadio, next.transmitter], ['own-b', null, 'own-b']);
        assert.deepEqual(next.setup.overrides['own-b'], { SD: { 0: NAV_POSHOLD }, SE: { 1: BEEPER } });
        // moved on the avatar: the same radio
        const moved = [{ ...radios[0], elements: moveElement({ elements: radios[0].elements }, 'SD', 'top', 0.5, 0.5).elements }];
        assert.equal(resolveModelFile(parseModelFile(text).file, moved).addRadio, null);
        registerCustomRadios([]);
    });

    test('not on this computer: added under its id and name; id and name taken by another radio: a new id, "<name> 2"', () => {
        const { radios } = ownRadio();
        registerCustomRadios(radios);
        const text = serializeModelFile(modelFileData(saveCustom(custom(radios), 'Trainer1'), { radios }));
        registerCustomRadios([]);
        const fresh = resolveModelFile(parseModelFile(text).file, [], 12);
        assert.deepEqual([fresh.transmitter, fresh.addRadio.id, fresh.addRadio.name], ['own-b', 'own-b', 'Trainer']);
        assert.deepEqual(fresh.addRadio.elements, radios[0].elements);
        // another radio here with the same id and name, one element less
        const other = [{ ...radios[0], elements: radios[0].elements.filter((e) => e.name !== 'SD') }];
        const clash = resolveModelFile(parseModelFile(text).file, other, 12);
        assert.deepEqual([clash.transmitter, clash.addRadio.id, clash.addRadio.name], ['own-c', 'own-c', 'Trainer 2']);
        // once added (registered), the model goes onto it
        registerCustomRadios(other.concat(clash.addRadio));
        const next = applyModelFile(state(), parseModelFile(text).file, clash);
        assert.deepEqual([next.state.transmitter, next.dropped, next.state.setup.overrides['own-c']], ['own-c', false, { SD: { 0: NAV_POSHOLD }, SE: { 1: BEEPER } }]);
        registerCustomRadios([]);
    });

    test('a preset on such a radio, or a definition that is no radio: refused', () => {
        const { radios } = ownRadio();
        const base = { name: 'x', transmitter: { id: 'own-b', template: 'own-b', radio: radios[0] }, model: { kind: 'custom', overrides: {} }, knobs: {}, videoSystem: null, linkChannels: null };
        assert.deepEqual(resolveModelFile({ ...base, model: { kind: 'preset', preset: 'maidenTuning', changes: {} } }, []), { ok: false, code: 'NO_PRESETS', params: [] });
        assert.deepEqual(resolveModelFile({ ...base, transmitter: { ...base.transmitter, radio: { ...radios[0], elements: [] } } }, []).code, 'BROKEN');
        assert.deepEqual(resolveModelFile({ ...base, transmitter: { ...base.transmitter, template: 'own-z' } }, []).code, 'BROKEN');
        // without its definition a radio of one's own is not known
        assert.deepEqual(resolveModelFile({ ...base, transmitter: { id: 'own-b', template: 'own-b', radio: null } }, radios),
            { ok: false, code: 'UNKNOWN_TRANSMITTER', params: ['own-b'] });
    });
});

describe('files that are not ours, broken or newer', () => {
    const good = () => JSON.parse(fileOf(state({ setup: { names: { horus: 'Glider' } } })).text);
    const code = (value) => {
        const r = parseModelFile(typeof value === 'string' ? value : JSON.stringify(value));
        return r.ok ? 'ok' : [r.code, ...r.params].join(' ');
    };

    test('foreign', () => {
        assert.deepEqual(['', 'not json', '[]', 'null', '{}', JSON.stringify({ ...good(), format: 'inav-backup' }), '# INAV Backup\nset x = 1'].map(code),
            Array(7).fill('FOREIGN'));
    });

    test('newer: the version said, nothing read', () => {
        assert.equal(code({ ...good(), formatVersion: 3 }), 'NEWER 3 2');
        assert.equal(MODEL_FILE_VERSION, 2);
    });

    test('broken fields', () => {
        const g = good();
        [
            { ...g, formatVersion: '1' }, { ...g, formatVersion: 0 }, { ...g, formatVersion: 1.5 }, { ...g, name: 3 }, { ...g, transmitter: 'horus' },
            { ...g, transmitter: { id: 'horus' } }, { ...g, transmitter: { ...g.transmitter, radio: [] } }, { ...g, model: null },
            { ...g, model: { kind: 'other' } }, { ...g, model: { kind: 'custom', overrides: [] } }, { ...g, model: { kind: 'preset' } },
            { ...g, knobs: 'x' }, { ...g, videoSystem: 5 }, { ...g, linkChannels: 9 },
            { ...g, model: { kind: 'custom', overrides: {}, channels: [] } }, { ...g, positions: [] }, { ...g, positions: 'x' },
        ].forEach((file, i) => assert.equal(code(file), 'BROKEN', String(i)));
    });

    test('a preset or transmitter this configurator does not know', () => {
        const g = good();
        assert.equal(code({ ...g, model: { kind: 'preset', preset: 'aerobatic', changes: {} } }), 'UNKNOWN_PRESET aerobatic');
        const parsed = parseModelFile(JSON.stringify({ ...g, transmitter: { id: 'acme9', template: 'acme9', radio: null } }));
        assert.deepEqual(resolveModelFile(parsed.file, []), { ok: false, code: 'UNKNOWN_TRANSMITTER', params: ['acme9'] });
    });

    test('what may be missing, and a byte order mark', () => {
        const { knobs, videoSystem, linkChannels, configurator, ...rest } = good();
        const r = parseModelFile(`﻿${JSON.stringify({ ...rest, model: { kind: 'custom' } })}`);
        assert.equal(r.ok, true);
        assert.deepEqual([r.file.knobs, r.file.videoSystem, r.file.linkChannels, r.file.model.overrides], [{}, null, null, {}]);
        assert.equal(r.file.name, 'Glider');
        assert.equal(MODEL_FILE_FORMAT, rest.format);
    });

    test('every code has its text', () => {
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        ['FOREIGN', 'NEWER', 'BROKEN', 'UNKNOWN_PRESET', 'UNKNOWN_TRANSMITTER', 'NO_PRESETS']
            .forEach((c) => assert.ok(messages[`auxiliaryRadioWizardModelFile_${c}`]?.message, c));
        assert.match(messages.auxiliaryRadioWizardModelFile_NEWER.message, /\$1.*\$2/);
    });
});

describe('the file dialogs', () => {
    const api = (dialog, { writeError = false, read = { error: false, data: 'text' } } = {}) => {
        const calls = [];
        return {
            calls,
            showSaveDialog: async (options) => { calls.push(['save', options]); return dialog; },
            showOpenDialog: async (options) => { calls.push(['open', options]); return dialog; },
            writeFile: async (path, data) => { calls.push(['write', path, data]); return writeError ? new Error('EACCES') : false; },
            readFile: async (path) => { calls.push(['read', path]); return read; },
        };
    };

    test('file name from the model name; what no system takes in a name as _', () => {
        assert.deepEqual(['Glider', ' My  Wing ', 'a/b:c*?', '..x..', '', '<>', 'Glider 2.0_A+#-'].map(modelFileName),
            ['Glider.inavradio.json', 'My Wing.inavradio.json', 'a_b_c__.inavradio.json', 'x.inavradio.json', 'model.inavradio.json', '__.inavradio.json',
                'Glider 2.0_A+#-.inavradio.json']);
    });

    test('save: the name offered, the filter, then the file', async () => {
        const a = api({ canceled: false, filePath: '/somewhere/Glider.inavradio.json' });
        const r = await writeModelFile(a, { name: 'Glider', text: 'T', filterName: 'INAV radio model' });
        assert.deepEqual(r, { status: 'saved', filePath: '/somewhere/Glider.inavradio.json' });
        assert.deepEqual(a.calls, [
            ['save', { defaultPath: 'Glider.inavradio.json', filters: [{ name: 'INAV radio model', extensions: ['json'] }] }],
            ['write', '/somewhere/Glider.inavradio.json', 'T'],
        ]);
    });

    test('cancelled, changed meanwhile, or not written', async () => {
        const cancelled = api({ canceled: true, filePath: '' });
        assert.deepEqual(await writeModelFile(cancelled, { name: 'G', text: 'T', filterName: 'f' }), { status: 'canceled' });
        assert.deepEqual(cancelled.calls.map((c) => c[0]), ['save']);
        const stale = api({ canceled: false, filePath: '/x' });
        assert.deepEqual(await writeModelFile(stale, { name: 'G', text: 'T', filterName: 'f', ready: () => false }), { status: 'stale' });
        assert.deepEqual(stale.calls.map((c) => c[0]), ['save']);
        const failed = await writeModelFile(api({ canceled: false, filePath: '/x' }, { writeError: true }), { name: 'G', text: 'T', filterName: 'f' });
        assert.equal(failed.status, 'failed');
        assert.equal(failed.error.message, 'EACCES');
    });

    test('open: our files and all files; cancelled reads nothing', async () => {
        const a = api({ canceled: false, filePaths: ['/x/G.inavradio.json'] });
        assert.deepEqual(await readModelFile(a, { filterName: 'INAV radio model', allName: 'All files' }), { status: 'read', text: 'text', filePath: '/x/G.inavradio.json' });
        assert.deepEqual(a.calls, [
            ['open', { filters: [{ name: 'INAV radio model', extensions: ['json'] }, { name: 'All files', extensions: ['*'] }], properties: ['openFile'] }],
            ['read', '/x/G.inavradio.json'],
        ]);
        const cancelled = api({ canceled: true, filePaths: [] });
        assert.deepEqual(await readModelFile(cancelled, { filterName: 'f', allName: 'a' }), { status: 'canceled' });
        assert.deepEqual(cancelled.calls.map((c) => c[0]), ['open']);
        assert.equal((await readModelFile(api({ canceled: false, filePaths: ['/x'] }, { read: { error: new Error('EISDIR') } }), { filterName: 'f', allName: 'a' })).status, 'failed');
    });
});

// ---- the buttons in the tab, the functions of tabs/auxiliary.js as they are ----------------------------------------

const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
const text = (key, params = []) => params.reduce((t, p, i) => t.replaceAll(`$${i + 1}`, p), messages[key]?.message ?? `no text ${key}`);
// The places of the tab (radioWizardMovablePositions()) and what it needs, for a store of places
const placesScope = (positions) => ({ TEMPLATES, positionEditKind, movablePositions, withMovablePositions, radioWizardPositions: positions });

describe('Save Model in the tab', () => {
    const run = async ({ start, dialog = { canceled: false, filePath: '/x/Glider.inavradio.json' }, answer = true, change = null, writeError = false, positions = {}, templateId = 'horus' }) => {
        const h = { set: null, notices: [], asks: [], logs: [], writes: [] };
        let current = start;
        const electronAPI = {
            appGetVersion: () => '10.0.0',
            showSaveDialog: async (options) => { h.dialog = options; if (change) current = change(current); return dialog; },
            writeFile: async (path, data) => { h.writes.push([path, data]); return writeError ? new Error('EACCES') : false; },
        };
        const scope = {
            customNameText, planCustomSave, linkedModel, modelUnsaved, saveCustom, editKey, modelFileData, serializeModelFile, writeModelFile,
            radioWizardAssignment: () => current, radioWizardRadios: [], radioWizardLink: { id: 12 }, radioWizardVideo: null,
            radioWizardOsdVideo: () => null, window: { electronAPI }, radioWizardShown: true, radioWizardPlainMessage: text,
            radioWizardNotice: async (title, what) => { h.notices.push(what); },
            radioWizardAsk: async (what) => { h.asks.push(what.intro); return answer; },
            setRadioWizardAssignment: (s) => { h.set = s; }, GUI: { log: (line) => h.logs.push(line) },
            ...placesScope(positions), radioWizardTemplateId: () => templateId, radioWizardEthosShown: () => false,
        };
        await evaluate([source('radioWizardMovablePositions'), source('radioWizardCancelOr'), source('saveRadioWizardCustom')], scope, 'saveRadioWizardCustom')('Save Model');
        return h;
    };
    const NEW = () => state({ setup: { overrides: { horus: { SB: { 0: BEEPER } } }, names: { horus: 'Glider' } } });

    test('a new model: the file with the name offered, then the dropdown', async () => {
        const h = await run({ start: NEW() });
        assert.equal(h.dialog.defaultPath, 'Glider.inavradio.json');
        assert.equal(h.writes.length, 1);
        assert.deepEqual(JSON.parse(h.writes[0][1]).model, { kind: 'custom', overrides: { SB: { 0: BEEPER } }, channels: {} });
        assert.equal(linkedModel(h.set).name, 'Glider');
        assert.deepEqual([h.asks, h.notices, h.logs], [[], [], [text('auxiliaryRadioWizardModelFileSaved', ['Glider', '/x/Glider.inavradio.json'])]]);
    });

    test('dialog cancelled: nothing written, nothing saved, nothing said', async () => {
        const h = await run({ start: NEW(), dialog: { canceled: true, filePath: '' } });
        assert.deepEqual([h.set, h.writes, h.notices, h.logs], [null, [], [], []]);
    });

    test('changed while the dialog was open: nothing written or saved, said so', async () => {
        const h = await run({ start: NEW(), change: (s) => ({ ...s, setup: { ...s.setup, overrides: { horus: { SB: { 0: NAV_POSHOLD } } } } }) });
        assert.deepEqual([h.set, h.writes], [null, []]);
        assert.deepEqual(h.notices, [{ error: text('auxiliaryRadioWizardControlStale') }]);
    });

    test('file not written: nothing saved in the dropdown, the reason said', async () => {
        const h = await run({ start: NEW(), writeError: true });
        assert.equal(h.set, null);
        assert.deepEqual(h.notices, [{ error: text('auxiliaryRadioWizardModelFileWriteFailed', ['EACCES']) }]);
    });

    test('overwrite question as before; No: no dialog. A saved model without changes: no question, only the file', async () => {
        const saved = saveCustom(NEW(), 'Glider');
        const changed = { ...saved, setup: { ...saved.setup, overrides: { horus: { SB: { 0: NAV_POSHOLD } } } } };
        const no = await run({ start: changed, answer: null });
        assert.deepEqual([no.asks, no.dialog, no.set], [[text('auxiliaryRadioWizardCustomOverwrite', ['Glider'])], undefined, null]);
        const yes = await run({ start: changed });
        assert.deepEqual(yes.set.customs.horus[0].overrides, { SB: { 0: NAV_POSHOLD } });
        const unchanged = await run({ start: saved });
        assert.deepEqual([unchanged.asks, unchanged.writes.length], [[], 1]);
    });

    test('the places in the file: of a generated template those of its elements in the rows; a built-in one\'s never', async () => {
        const SI = { face: 'top', x: 0.5, y: 0.25 };
        const SA = { face: 'front', x: 0.3, y: 0.3 };
        const builtin = await run({ start: NEW(), positions: { horus: { SB: SA } } });
        assert.equal(JSON.parse(builtin.writes[0][1]).positions, null);
        registerRowTemplates();
        try {
            const pl = state({ transmitter: 'pl18ev', setup: { names: { pl18ev: 'Glider' } } });
            const h = await run({ start: pl, templateId: 'pl18ev', positions: { pl18ev: { SA, SI }, horus: { SB: SA } } });
            assert.deepEqual(JSON.parse(h.writes[0][1]).positions, { SI });
        } finally {
            unregisterRowTemplates();
        }
    });

    test('a name the radio does not take: told, no dialog', async () => {
        const h = await run({ start: state({ setup: { names: { horus: 'Wing/2' } } }) });
        assert.equal(h.dialog, undefined);
        assert.deepEqual(h.notices, [{ error: 'EdgeTX does not keep these characters in a name: /. Use letters, digits, spaces and _ . + # -' }]);
    });
});

describe('Load Model from File in the tab', () => {
    const run = async ({ start, file, dialog = { canceled: false, filePaths: ['/x/f.inavradio.json'] }, answers = [], radios = [], positions = {} }) => {
        const h = { set: null, notices: [], asks: [], logs: [], added: null, link: null, positions };
        const electronAPI = {
            showOpenDialog: async () => dialog,
            readFile: async () => ({ error: false, data: file }),
        };
        const scope = {
            readModelFile, parseModelFile, resolveModelFile, applyModelFile, lostChanges,
            radioWizardRadioEditor: { isOpen: () => false }, window: { electronAPI }, radioWizardShown: true, radioWizardPlainMessage: text,
            radioWizardRadios: radios, radioWizardAssignment: () => start, radioWizardVideo: null, radioWizardLink: { id: 12 },
            radioWizardNotice: async (title, what) => { h.notices.push(what); },
            radioWizardAsk: async (what) => { h.asks.push(what.intro); return answers.shift() ?? null; },
            setRadioWizardRadios: (list) => { h.added = list; registerCustomRadios(list); }, fillRadioWizardTransmitters: () => {},
            setRadioWizardLink: (v) => { h.link = v; }, $: () => ({ val: () => {} }),
            setRadioWizardAssignment: (s) => { h.set = s; }, GUI: { log: (line) => h.logs.push(line) },
            filePositionsDiffer, ...placesScope(positions), radioWizardArmNotice: async (before) => { h.armNotice = before; },
            saveRadioWizardPositions: (next) => { h.positions = next; }, radioWizardEthosShown: () => false,
        };
        await evaluate([source('radioWizardMovablePositions'), source('radioWizardCancelOr'), source('radioWizardAskDiscard'), source('loadRadioWizardFromFile')], scope, 'loadRadioWizardFromFile')('Load Model from File');
        return h;
    };
    const FILE = () => fileOf(state({ transmitter: 'tx16s', setup: { overrides: { horus: { SB: { 0: BEEPER } } }, names: { horus: 'Glider' } } }), { linkChannels: 16 }).text;

    test('loaded: the model, the link channels, said in the log', async () => {
        const h = await run({ start: state(), file: FILE() });
        assert.deepEqual([h.set.transmitter, h.set.setup.overrides.horus, h.link, h.asks, h.notices], ['tx16s', { SB: { 0: BEEPER } }, 16, [], []]);
        assert.deepEqual(h.logs, [text('auxiliaryRadioWizardModelFileLoaded', ['Glider'])]);
    });

    test('dialog cancelled: nothing', async () => {
        const h = await run({ start: state(), file: FILE(), dialog: { canceled: true, filePaths: [] } });
        assert.deepEqual([h.set, h.notices, h.asks, h.logs, h.link], [null, [], [], [], null]);
    });

    test('a file that is not ours: told, nothing loaded', async () => {
        const h = await run({ start: state(), file: '# INAV Backup' });
        assert.deepEqual([h.set, h.notices], [null, [{ error: text('auxiliaryRadioWizardModelFile_FOREIGN') }]]);
    });

    test('changes that are not saved: asked; Cancel loads nothing, the yes loads', async () => {
        const busy = state({ setup: { overrides: { horus: { SD: { 0: NAV_POSHOLD } } } } });
        const no = await run({ start: busy, file: FILE() });
        assert.deepEqual([no.set, no.link, no.asks], [null, null, [text('auxiliaryRadioWizardCustomDiscardUnsaved')]]);
        const yes = await run({ start: busy, file: FILE(), answers: [true] });
        assert.deepEqual(yes.set.setup.overrides.horus, { SB: { 0: BEEPER } });
    });

    test('a radio of one\'s own not here: added on Yes only', async () => {
        const { radios } = ownRadio();
        registerCustomRadios(radios);
        const s = state({ transmitter: 'own-b', setup: { overrides: { 'own-b': { SD: { 0: NAV_POSHOLD } } }, names: { 'own-b': 'Trainer1' } } });
        const file = serializeModelFile(modelFileData(saveCustom(s, 'Trainer1'), { radios }));
        registerCustomRadios([]);
        const no = await run({ start: state(), file });
        assert.deepEqual([no.added, no.set, no.asks], [null, null, [text('auxiliaryRadioWizardModelFileAddRadio', ['Trainer'])]]);
        const yes = await run({ start: state(), file, answers: [true] });
        assert.deepEqual(yes.added.map((r) => r.id), ['own-b']);
        assert.deepEqual([yes.set.transmitter, yes.set.setup.overrides['own-b']], ['own-b', { SD: { 0: NAV_POSHOLD } }]);
        registerCustomRadios([]);
    });
});

// ---- own channels and the places of the elements in the file -------------------------------------------

describe('own channels in the file (version 2)', () => {
    const PINNED = () => state({ transmitter: 'tx16s', setup: { overrides: { horus: { SB: { 0: BEEPER } } }, names: { horus: 'Glider' }, channels: { horus: { SB: 11 } } } });

    test('written with the Custom model, read back into the setup; the saved model holds them too', () => {
        const { text, saved } = fileOf(PINNED());
        assert.deepEqual(JSON.parse(text).model, { kind: 'custom', overrides: { SB: { 0: BEEPER } }, channels: { SB: 11 } });
        assert.deepEqual(saved.customs.horus[0].channels, { SB: 11 });
        const back = load(state(), text);
        assert.deepEqual([back.state.setup.channels.horus, back.dropped, modelUnsaved(back.state)], [{ SB: 11 }, false, true]);
        // onto the same saved model: a copy of it, nothing unsaved
        const onSaved = load(saved, text);
        assert.deepEqual([linkedCustom(onSaved.state)?.name, modelUnsaved(onSaved.state)], ['Glider', false]);
        // the same cells without the channel: not that saved model
        const other = load(saved, fileOf(state({ transmitter: 'tx16s', setup: { overrides: { horus: { SB: { 0: BEEPER } } }, names: { horus: 'Glider' } } })).text);
        assert.equal(linkedCustom(other.state), null);
    });

    test('a version 1 file (no channels, no places) loads as before: every channel automatic', () => {
        const v1 = { ...JSON.parse(fileOf(PINNED()).text), formatVersion: 1 };
        delete v1.positions;
        delete v1.model.channels;
        const back = load(state({ setup: { channels: { horus: { SC: 9 } } } }), JSON.stringify(v1));
        assert.deepEqual([back.parsed.file.model.channels, back.parsed.file.positions, back.state.setup.channels.horus, back.dropped], [{}, null, {}, false]);
    });

    test('a channel that does not fit (no such switch, below CH5, above CH16): left out and said', () => {
        const raw = JSON.parse(fileOf(PINNED()).text);
        raw.model.channels = { SB: 11, XX: 9, SC: 3, SD: 17 };
        const back = load(state(), JSON.stringify(raw));
        assert.deepEqual([back.state.setup.channels.horus, back.dropped], [{ SB: 11 }, true]);
    });
});

describe('the places of the elements in the file', () => {
    const PLACES = { SA: { face: 'top', x: 0.5, y: 0.25 } };

    test('written when some are moved, null when none; never for a radio of the pilot\'s own', () => {
        const s = state({ setup: { names: { horus: 'Glider' } } });
        assert.deepEqual(JSON.parse(fileOf(s, { positions: PLACES }).text).positions, PLACES);
        assert.equal(JSON.parse(fileOf(s, { positions: {} }).text).positions, null);
        assert.equal(JSON.parse(fileOf(s).text).positions, null);
        const { radios } = ownRadio();
        registerCustomRadios(radios);
        const mine = state({ transmitter: 'own-b', setup: { names: { 'own-b': 'T' } } });
        assert.equal(modelFileData(saveCustom(mine, 'T'), { radios, positions: PLACES }).positions, null);
        registerCustomRadios([]);
    });

    test('filePositionsDiffer(): places in the file other than those of this computer; none in the file never differ', () => {
        const file = parseModelFile(fileOf(state({ setup: { names: { horus: 'Glider' } } }), { positions: PLACES }).text).file;
        assert.equal(filePositionsDiffer(file, {}), true);
        assert.equal(filePositionsDiffer(file, PLACES), false);
        assert.equal(filePositionsDiffer({ ...file, positions: null }, PLACES), false);
    });
});

describe('Load Model from File in the tab: the places', () => {
    const run = async ({ file, answers = [], positions = {} }) => {
        const h = { set: null, asks: [], positions: null };
        const electronAPI = { showOpenDialog: async () => ({ canceled: false, filePaths: ['/x/f.inavradio.json'] }), readFile: async () => ({ error: false, data: file }) };
        const scope = {
            readModelFile, parseModelFile, resolveModelFile, applyModelFile, lostChanges,
            radioWizardRadioEditor: { isOpen: () => false }, window: { electronAPI }, radioWizardShown: true, radioWizardPlainMessage: text,
            radioWizardRadios: [], radioWizardAssignment: () => state(), radioWizardVideo: null, radioWizardLink: { id: 12 },
            radioWizardNotice: async () => {}, radioWizardAsk: async (what) => { h.asks.push(what.intro); return answers.shift() ?? null; },
            setRadioWizardRadios: () => {}, fillRadioWizardTransmitters: () => {}, setRadioWizardLink: () => {}, $: () => ({ val: () => {} }),
            setRadioWizardAssignment: (s) => { h.set = s; }, GUI: { log: () => {} },
            filePositionsDiffer, ...placesScope(positions), radioWizardArmNotice: async (before) => { h.armNotice = before; },
            saveRadioWizardPositions: (next) => { h.positions = next; }, radioWizardEthosShown: () => false,
        };
        await evaluate([source('radioWizardMovablePositions'), source('radioWizardCancelOr'), source('radioWizardAskDiscard'), source('loadRadioWizardFromFile')], scope, 'loadRadioWizardFromFile')('Load Model from File');
        return h;
    };
    // PL18EV (generated): SI, EXT1 stand in the rows, SA is placed by its drawing (tests/radio-row-templates.test.mjs)
    before(() => { registerRowTemplates(); });
    after(() => { unregisterRowTemplates(); });
    const PLACES = { SI: { face: 'top', x: 0.5, y: 0.25 } };
    const DRAWN = { face: 'front', x: 0.3, y: 0.3 };
    const MINE = { pl18ev: { EXT1: { face: 'front', x: 0.1, y: 0.1 }, SA: DRAWN }, pocket: { SA: { face: 'front', x: 0.2, y: 0.2 } } };
    const PL = (more = {}) => fileOf(state({ transmitter: 'pl18ev', setup: { names: { pl18ev: 'Glider' } } }), more).text;

    test('Take over: the file\'s places replace those of the elements in the rows; a drawn element\'s entry and other transmitters stay', async () => {
        const h = await run({ file: PL({ positions: PLACES }), answers: [true], positions: MINE });
        assert.deepEqual(h.asks, [text('auxiliaryRadioWizardPositionsFile')]);
        assert.deepEqual(h.positions, { pl18ev: { SA: DRAWN, ...PLACES }, pocket: MINE.pocket });
        assert.notEqual(h.set, null);
    });
    test('Keep mine (or the dialog closed): the places stay, the model loads', async () => {
        const h = await run({ file: PL({ positions: PLACES }), answers: [null], positions: MINE });
        assert.deepEqual([h.asks.length, h.positions], [1, null]);
        assert.notEqual(h.set, null);
    });
    test('the same places, or none in the file: no question', async () => {
        assert.deepEqual((await run({ file: PL({ positions: PLACES }), positions: { pl18ev: { ...PLACES, SA: DRAWN } } })).asks, []);
        assert.deepEqual((await run({ file: PL(), positions: MINE })).asks, []);
    });
    test('places of a drawn element or a built-in transmitter (older files): no question, nothing taken', async () => {
        const drawn = await run({ file: PL({ positions: { SA: { face: 'top', x: 0.5, y: 0.5 } } }), answers: [true], positions: MINE });
        assert.deepEqual([drawn.asks, drawn.positions], [[], null]);
        assert.notEqual(drawn.set, null);
        const builtin = await run({ file: fileOf(state({ setup: { names: { horus: 'Glider' } } }), { positions: { SA: DRAWN } }).text, answers: [true], positions: MINE });
        assert.deepEqual([builtin.asks, builtin.positions], [[], null]);
        assert.notEqual(builtin.set, null);
    });
});

describe('a generated template (a row without one of its own, rowTemplates.js) in the file', () => {
    test('Jumper T12: written and loaded onto the T12 with its channels; a preset on it refused', () => {
        registerRowTemplates();
        try {
            const t12 = state({ transmitter: 't12', setup: { overrides: { t12: { SC: { 0: BEEPER } } }, names: { t12: 'Glider' }, channels: { t12: { SC: 12 } } } });
            const { text } = fileOf(t12);
            const raw = JSON.parse(text);
            assert.deepEqual([raw.transmitter.id, raw.transmitter.template, raw.model], ['t12', 't12', { kind: 'custom', overrides: { SC: { 0: BEEPER } }, channels: { SC: 12 } }]);
            const back = load(state(), text);
            assert.deepEqual([back.target.transmitter, back.target.templateId, back.state.setup.overrides.t12, back.state.setup.channels.t12, back.dropped],
                ['t12', 't12', { SC: { 0: BEEPER } }, { SC: 12 }, false]);
            const preset = { ...parseModelFile(text).file, model: { kind: 'preset', preset: 'maidenTuning', changes: {} } };
            assert.deepEqual(resolveModelFile(preset, [], 12), { ok: false, code: 'NO_PRESETS', params: [] });
        } finally {
            unregisterRowTemplates();
        }
        // not registered (an older Configurator without it): not known
        const parsed = parseModelFile(fileOfT12Text());
        assert.equal(resolveModelFile(parsed.file, [], 12).code, 'UNKNOWN_TRANSMITTER');
    });
    // the same file, written while the templates are registered
    function fileOfT12Text() {
        registerRowTemplates();
        try {
            return fileOf(state({ transmitter: 't12', setup: { names: { t12: 'Glider' } } })).text;
        } finally {
            unregisterRowTemplates();
        }
    }
});

#!/usr/bin/env node
/**
 * Help texts of the servo wizard and the Throws Wizard: every choice, channel, safety switch and
 * step button has its help icon, each with its own text, in English and German. The rows are cut
 * out of the pages and rendered; the expected keys are given by hand.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { read, cut } from './helpers/cut.mjs';
import * as generator from '../js/servoWizardGenerator.js';

const wizard = read('tabs/servoWizard.js');
const throwsTab = read('tabs/servoDeflections.js');
const mixerTab = read('tabs/mixer.html');
const LOCALES = Object.fromEntries(['en', 'de'].map((l) => [l, JSON.parse(read(`locale/${l}/messages.json`))]));

// Text of a key, in the test named by the key itself: titles show which text an icon has
const keyText = (key) => key;
const titles = (html) => [...html.matchAll(/<div class="helpicon cf_tip" title="([^"]*)"><\/div>/g)].map((m) => m[1]);
const count = (html, pattern) => (html.match(pattern) || []).length;

// The page from the row helpers to the safety page, with the names it takes from elsewhere
function page(build, { t = keyText, W = {} } = {}) {
    const slice = (from, to) => wizard.slice(wizard.indexOf(from), wizard.indexOf(to));
    const code = slice('const noteP = ', 'function cliBlock(').replace(/\/\*[^/]*$/, '')
        + slice('const propRow = ', '// Functions with an end stop')
        + slice('function aileronOptions(b)', '// Used / available servo outputs')
        + slice('function contentSafety()', '// Progress bar of the identification');
    const env = {
        ...generator, t, W: { build, safety: {}, driveOffset: 100, ...W, gen: { servoCount: 1 } },
        esc: (s) => String(s).replace(/"/g, '&quot;'), opt: (v, current, label) => `<option value="${v}">${label}</option>`,
        options: () => '', warningP: () => '', readMotorRulesPlain: () => [], motorRulesBefore: () => [],
        servoOutputs: () => ({ positions: [] }), DRIVE_OFFSETS_US: [], outputOff: () => false, endStopFunctions: () => true,
        safetyNote: () => 'x', safetyComplete: () => true, cliBlock: () => '', servoLines: () => [], drivingServos: () => [],
        buildIndexes: () => [], FC: {}, tiltSafetyRow: () => '', onAirplane: () => true, motorBuild: (b) => b, otherMotors: () => false, twinWarning: () => '',
    };
    const names = ['airframeRows', 'driveRows', 'optionRows', 'channelRows', 'contentSafety'];
    return new Function(...Object.keys(env), `${code}; return { ${names.join(', ')} };`)(...Object.values(env));
}

const build = (input) => generator.normalizeBuild(input);
const plan = { rules: [], write: false };
const ROWS = /<div class="(select|checkbox|number)( [\w-]+)?">/g;

describe('every row of the build page has its own help', () => {
    const wing = { tail: 'conventional', drive: 'nose', ailerons: 2, flaps: 1 };

    test('wing with flaps', () => {
        const b = build(wing);
        const html = page(b).airframeRows(b);
        assert.equal(count(html, ROWS), 10);
        assert.deepEqual(titles(html), ['servoWizardAileronsHelp', 'servoWizardAileronFactorsHelp', 'servoWizardDifferentialHelp',
            'servoWizardFlapsHelp', 'servoWizardButterflyHelp', 'servoWizardCamberFlapsHelp', 'servoWizardSnapFlapsHelp',
            `servoWizardFullSpanAileronsHelp${b.camberFlaps ? '' : 'NoCamber'}`, 'servoWizardFlaperonsHelp', 'servoWizardSpoilersHelp']
            // full span ailerons on: the factors row also has the flaps' field
            .map((k) => (k === 'servoWizardAileronFactorsHelp' && b.fullSpanAilerons ? `${k} servoWizardFullSpanFactorHelp` : k)));
    });

    test('throw fields: the segments, the flaps, or both', () => {
        const factors = (input) => {
            const b = build({ ...wing, ...input });
            return titles(page(b).airframeRows(b)).filter((k) => k.includes('FactorHelp') || k.includes('FactorsHelp'));
        };
        assert.deepEqual(factors({ ailerons: 1, fullSpanAilerons: false }), []);
        assert.deepEqual(factors({ ailerons: 1, fullSpanAilerons: true }), ['servoWizardFullSpanFactorHelp']);
        assert.deepEqual(factors({ ailerons: 2, fullSpanAilerons: false }), ['servoWizardAileronFactorsHelp']);
        assert.deepEqual(factors({ ailerons: 2, fullSpanAilerons: true }), ['servoWizardAileronFactorsHelp servoWizardFullSpanFactorHelp']);
    });

    test('a flying wing keeps the text of its elevons', () => {
        const b = build({ tail: 'none', drive: 'pusher', ailerons: 1 });
        assert.equal(titles(page(b).airframeRows(b))[0], 'servoWizardWingNote');
    });

    test('drives', () => {
        const drive = (input) => { const b = build(input); return titles(page(b).driveRows(b, plan)); };
        assert.deepEqual(drive({ drive: 'nose' }), ['servoWizardDriveHelp']);
        assert.deepEqual(drive({ drive: 'mast' }), ['servoWizardDriveHelp', 'servoWizardMotorLockNote']);
        assert.deepEqual(drive({ drive: 'twin' }), ['servoWizardDriveHelp servoWizardTwinNote', 'servoWizardDiffThrustHelp']);
    });

    test('options; the source only with a gimbal', () => {
        const option = (input) => { const b = build(input); return titles(page(b).optionRows(b)); };
        assert.deepEqual(option({}), ['servoWizardGearHelp', 'servoWizardGimbalHelp', 'servoWizardFreeHelp']);
        assert.deepEqual(option({ gimbal: { axes: 0, source: 'goggles' } }), ['servoWizardGearHelp', 'servoWizardGimbalHelp', 'servoWizardFreeHelp']);
        assert.deepEqual(option({ gimbal: { axes: 2, source: 'rc' } }),
            ['servoWizardGearHelp', 'servoWizardGimbalHelp', 'servoWizardGimbalSourceHelp', 'servoWizardFreeHelp']);
    });

    test('channels: one text for all', () => {
        const b = build({ gear: true, spoilers: 'wing', free: ['lights'] });
        const html = page(b).channelRows(b);
        // spoiler, gear and the free channel
        assert.equal(count(html, ROWS), 3);
        assert.deepEqual(titles(html), ['servoWizardChannelHelp', 'servoWizardChannelHelp', 'servoWizardChannelHelp']);
    });
});

describe('safety page and step buttons', () => {
    test('safety page: every switch, and abort', () => {
        const html = page(build({})).contentSafety();
        assert.deepEqual(titles(html), ['servoWizardDriveOffsetHelp', 'servoWizardSafetyPropHelp', 'servoWizardSafetyBenchHelp',
            'servoWizardSafetyCentredHelp', 'servoWizardSafetyEndStopsHelp', 'servoWizardAbortRestoreHelp']);
    });

    test('identify: nothing moved, again and STOP', () => {
        const identify = wizard.slice(wizard.indexOf('function contentIdentify()'), wizard.indexOf('// Logic conditions of a build on an FC'));
        for (const [action, label] of [['nothing', 'NothingMoved'], ['again', 'Again'], ['abort', 'EmergencyStop']]) {
            assert.ok(identify.includes(`helpButton('${action}', t('servoWizard${label}'), t('servoWizard${label}Help')`), action);
        }
    });

    test('"Abort and restore" and "Identify again" have their help on every page', () => {
        // only the shared helpers make these buttons
        assert.equal(count(wizard, /t\('servoWizardAbortRestore'\)/g), 1);
        assert.equal(count(wizard, /t\('servoWizardRedo'\)/g), 1);
        // on the VTOL pages too
        assert.equal(count(read('tabs/servoWizardVtol.js'), /button\('(abort|redo)'/g), 0);
        // the motor step: its abort keeps a label of its own (the whole run, not the step), "Identify again" as everywhere
        assert.equal(count(read('tabs/servoWizardMotors.js'), /button\('redo'/g), 0);
    });

    test('a button and its icon stay together', () => {
        const helpButton = cut(wizard, 'function helpButton(', {
            button: cut(wizard, 'function button(', {}), helpIcon: cut(wizard, 'function helpIcon(', { esc: (s) => s }) });
        assert.match(helpButton('redo', 'Again', 'help'),
            /^<div class="servo-wizard-buttons"><a class="modal__button[^>]*data-action="redo">Again<\/a><div class="helpicon cf_tip" title="help"><\/div><\/div>$/);
    });
});

describe('Throws Wizard', () => {
    test('each value has the text of its kind', () => {
        const D = { edited: { 3: { min: 1000, middle: 1500, max: 2000 } }, working: false };
        const start = throwsTab.indexOf('const ROW_HELP = ');
        const ROW_HELP = new Function(`${throwsTab.slice(start, throwsTab.indexOf('};', start) + 2)} return ROW_HELP;`)();
        const helpIcon = cut(wizard, 'function helpIcon(', { esc: (s) => s });
        const positionRow = cut(throwsTab, 'function positionRow(', { servoWizard: { helpIcon } });
        const valueRow = cut(throwsTab, 'const valueRow = ', { D, isUnlocked: () => false, t: keyText, ROW_HELP, positionRow }, ';\n');
        const help = (id) => titles(valueRow({ index: 3 }, { id, field: 'max' }));
        for (const id of ['up', 'down', 'left', 'right', 'retracted', 'extended']) assert.deepEqual(help(id), ['servoDeflectionsEndHelp'], id);
        assert.deepEqual(help('neutral'), ['servoDeflectionsNeutralHelp']);
        assert.deepEqual(help('camberSpeed'), ['servoDeflectionsCamberHelp']);
        assert.deepEqual(help('camberThermal'), ['servoDeflectionsCamberHelp']);
        assert.deepEqual(help('butterfly'), ['servoDeflectionsButterflyHelp']);
    });

    test('its icons lose their tooltips with the page', () => {
        const hide = throwsTab.indexOf('function hide()');
        assert.match(throwsTab.slice(hide, throwsTab.indexOf('\n}', hide)), /disposeTips\(\);/);
    });
});

describe('texts', () => {
    // every key the two pages name as a whole
    const used = new Set([...`${wizard}${throwsTab}${mixerTab}`.matchAll(/['"]((?:servoWizard|servoDeflections)\w*(?:Help|HelpNoCamber|Note|Hint))['"]/g)].map((m) => m[1]));

    for (const [locale, messages] of Object.entries(LOCALES)) {
        test(`${locale}: every help text used exists and is not empty`, () => {
            assert.ok(used.size >= 40, `${used.size} keys found`);
            for (const key of used) assert.ok(messages[key]?.message.trim(), key);
        });

        test(`${locale}: replaced texts are gone`, () => {
            assert.equal(messages.servoWizardGimbalGogglesNote, undefined);
            assert.doesNotMatch(messages.servoWizardButterflyHelp.message, /still open|noch offen/);
        });

        test(`${locale}: the help names no way to set a switch that is not there`, () => {
            for (const key of ['servoWizardButterflyHelp', 'servoWizardFlapsHelp', 'servoWizardChannelHelp', 'logicFreeSlots']) {
                assert.doesNotMatch(messages[key].message, /Modes[ -]Tab|Radio Wizard/i, key);
            }
            // the threshold planLogicConditions writes
            assert.match(messages.servoWizardButterflyHelp.message, /1666 µs/);
            const slots = Array.from({ length: 64 }, () => ({ ...generator.EMPTY_LOGIC_CONDITION }));
            const { conditions } = generator.planLogicConditions(generator.generate({ ailerons: 1, flaps: 1, butterfly: true }).build, slots, null);
            assert.equal(conditions.find((c) => c.role === 'butterfly').operandBValue, 1666);
        });
    }
});

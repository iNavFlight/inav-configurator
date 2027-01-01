#!/usr/bin/env node
/**
 * Help texts of the servo wizard and the Throws Wizard: every choice, channel, safety switch and
 * step button has its help icon, each with its own text. The rows are cut out of the pages and
 * rendered; the expected keys are given by hand.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { read, cut, cutLoose, emptyLcs, slice } from './helpers/cut.mjs';
import * as generator from '../js/servoWizardGenerator.js';

const wizard = read('tabs/servoWizard.js');
const throwsTab = read('tabs/servoDeflections.js');
const messages = JSON.parse(read('locale/en/messages.json'));

// The key instead of its text shows which text an icon has; the text has to exist
const keyText = (key) => {
    assert.ok(messages[key]?.message.trim(), key);
    return key;
};
const titles = (html) => [...html.matchAll(/<div class="helpicon cf_tip" title="([^"]*)"><\/div>/g)].map((m) => m[1]);
const count = (html, pattern) => (html.match(pattern) || []).length;

const FUNCTIONS = ['button', 'helpIcon', 'helpButton', 'selectRow', 'toggleRow', 'inputRow', 'valueRow', 'aileronOptions', 'airframeRows',
    'diffThrustRow', 'lostMotorsNote', 'driveRows', 'optionRows', 'channelRow', 'channelRows', 'contentSafety'];
const code = [...FUNCTIONS.map((name) => slice(wizard, `function ${name}(`)),
    ...['noteP', 'abortButton', 'propRow', 'freshTwins', 'sharedMotors'].map((name) => slice(wizard, `const ${name} = `, ';\n')),
    slice(wizard, 'const DRIVE_NAMES = ', '};')].join('\n');

// The rows of the build page and the safety page, with the names they take from elsewhere
function page(build) {
    const env = {
        ...generator, t: keyText, W: { build, safety: {}, driveOffset: 100, gen: { servoCount: 1 } },
        esc: (s) => String(s).replace(/"/g, '&quot;'), opt: (v, current, label) => `<option value="${v}">${label}</option>`,
        options: () => '', warningP: () => '', readMotorRulesPlain: () => [], motorRulesBefore: () => [],
        servoOutputs: () => ({ positions: [] }), DRIVE_OFFSETS_US: [], outputOff: () => false, endStopFunctions: () => true,
        safetyNote: () => 'servoWizardSafetyIntro', safetyComplete: () => true, cliBlock: () => '', servoLines: () => [], drivingServos: () => [],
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
        const helpIcon = cut(wizard, 'function helpIcon(', { esc: (s) => s });
        const button = cut(wizard, 'function button(', {});
        const html = cutLoose(wizard, 'function contentIdentify(', { t: keyText, helpButton: cut(wizard, 'function helpButton(', { button, helpIcon }),
            W: { gen: { servoCount: 1 }, pos: 0, selected: null, session: null, skipped: [] }, servoOutputs: () => ({ positions: [] }), surfaceById: () => null,
            skipPicked: () => ({ skippable: [] }), isSitl: () => false, progressBar: () => '', identifyAnswer: () => '', steadyAnswer: (a) => a, pickButtons: () => '', cliBlock: () => '' })();
        assert.deepEqual(titles(html), ['servoWizardNothingMovedHelp', 'servoWizardAgainHelp', 'servoWizardEmergencyStopHelp']);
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
        const D = { ctx: { refresh() {} } };
        const element = { addClass: () => element, removeClass: () => element, find: () => element, empty: () => element };
        let disposed = 0;
        cutLoose(throwsTab, 'function hide(', { D, $: () => element, $view: () => element, stopWatchdog() {}, disposeTips: () => { disposed++; },
            servoWizard: { fc: { manual: async () => {} } } })();
        assert.equal(disposed, 1);
    });
});

test('the butterfly help names the threshold the wizard writes', () => {
    assert.match(messages.servoWizardButterflyHelp.message, /1666 µs/);
    const { conditions } = generator.planLogicConditions(generator.generate({ ailerons: 1, flaps: 1, butterfly: true }).build, emptyLcs(), null);
    assert.equal(conditions.find((c) => c.role === 'butterfly').operandBValue, 1666);
});

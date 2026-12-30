#!/usr/bin/env node
/**
 * Servo wizard, Apply page: the pilot's own servo rules that Apply deletes are named, and only
 * those (js/servoWizardSession.js lostServoRules, contentApply of tabs/servoWizard.js).
 * Rules as on the FC, expected values by hand.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cut, read } from './helpers/cut.mjs';
import { lostServoRules } from '../js/servoWizardSession.js';

const wizard = read('tabs/servoWizard.js');
const [ROLL, PITCH, FLAPERON, RC5, RC12, MAX] = [0, 1, 14, 8, 18, 29];
const rule = (target, input, rate, condition = -1, speed = 0) => ({ target, input, rate, speed, condition });
const short = (rules) => rules.map((r) => [r.target, r.input, r.rate, r.condition]);
const lost = (...args) => short(lostServoRules(...args));

// what the wizard wrote last time: camber on conditions 5 and 7
const WIZARD = [rule(1, ROLL, -30, 9), rule(1, MAX, -40, 5), rule(1, MAX, 10, 7), rule(2, PITCH, -100)];
const LAST = { rules: WIZARD.map((r) => [r.target, r.input, r.rate]), lc: [5, 7, 9].map((index) => ({ index })) };
const FREE = rule(10, RC12, 50);
const OWN_LC = rule(1, MAX, -30, 20);

describe('which servo rules a run deletes', () => {
    test('two rules of the pilot between the wizard\'s: exactly these, also on a servo and input the wizard uses', () => {
        assert.deepEqual(lost([OWN_LC, ...WIZARD, FREE], WIZARD, LAST), [[1, MAX, -30, 20], [10, RC12, 50, -1]]);
    });

    test('the same mixer again: nothing, with and without a stored run, also in another order', () => {
        assert.deepEqual(lost(WIZARD, WIZARD, LAST), []);
        assert.deepEqual(lost(WIZARD, WIZARD, null), []);
        assert.deepEqual(lost(WIZARD, [...WIZARD].reverse(), null), []);
    });

    test('rules of the last run count as replaced: other build, conditions moved, weight tuned on the Mixer tab', () => {
        assert.deepEqual(lost(WIZARD, [rule(1, ROLL, 80)], LAST), []);
        const tuned = WIZARD.map((r) => (r.rate === 10 ? { ...r, rate: 15 } : r));
        assert.deepEqual(lost([OWN_LC, ...tuned], WIZARD, LAST), [[1, MAX, -30, 20]]);
    });

    test('a rule with the weight of a wizard rule but on the pilot\'s own condition is the pilot\'s', () => {
        assert.deepEqual(lost([rule(1, MAX, 10, 20), ...WIZARD], WIZARD, LAST), [[1, MAX, 10, 20]]);
    });

    test('a rule of the pilot without a condition, equal to the wizard\'s next to it but for that, is named', () => {
        const own = rule(1, MAX, -40);
        assert.deepEqual(lost([own, ...WIZARD], WIZARD, LAST), [[1, MAX, -40, -1]]);
    });

    test('a stored run without its conditions (older entry): by servo, input and weight first', () => {
        assert.deepEqual(lost([OWN_LC, ...WIZARD], WIZARD, { rules: LAST.rules }), [[1, MAX, -30, 20]]);
    });

    test('no stored run: another weight, speed or condition is another rule', () => {
        const before = [rule(1, ROLL, 80), rule(2, PITCH, -100), rule(3, PITCH, 50, -1, 10), rule(4, PITCH, 50, 3)];
        const after = [rule(1, ROLL, 100), rule(2, PITCH, -100), rule(3, PITCH, 50), rule(4, PITCH, 50)];
        assert.deepEqual(lost(before, after, null), [[1, ROLL, 80, -1], [3, PITCH, 50, -1], [4, PITCH, 50, 3]]);
    });

    test('a rule that is there twice and written once is lost once', () => {
        assert.deepEqual(lost([FREE, FREE], [FREE], null), [[10, RC12, 50, -1]]);
        assert.deepEqual(lost([...WIZARD, { ...WIZARD[3] }], WIZARD, LAST), [[2, PITCH, -100, -1]]);
    });

    test('not named: what the page tells otherwise, placeholders, and rules behind the end of the list', () => {
        const compensation = rule(7, MAX, -4, 5);
        assert.deepEqual(lost([compensation, FREE], [], null, [compensation]), [[10, RC12, 50, -1]]);
        assert.deepEqual(lost([rule(1, FLAPERON, 1), rule(2, FLAPERON, 1)], WIZARD, null), []);
        assert.deepEqual(lost([rule(1, FLAPERON, 20)], [], null), [[1, FLAPERON, 20, -1]], 'the pilot\'s flaperon rule');
        assert.deepEqual(lost([rule(0, 0, 0), FREE], [], null), []);
        assert.deepEqual(lost([], WIZARD, null), []);
        assert.deepEqual(lost(undefined, WIZARD, null), []);
    });
});

describe('the Apply page names them', () => {
    const notes = (lostRules, compensation = {}) => cut(wizard, 'function compensationNotes() {', {
        W: { mixer: { compensation: { kept: [], dropped: [], lost: [], ...compensation } }, lostRules },
        FC: { getServoMixInputName: (i) => ({ [RC5]: 'RC Channel 5', [RC12]: 'RC Channel 12', [MAX]: 'Fixed Value' })[i] },
        t: (k, a = []) => `[${[k, ...a].join('|')}]`, noteP: (x) => `<note>${x}</note>`, warningP: (x) => `<warn>${x}</warn>`,
        lostMotorsNote: () => '', twinWarning: () => '', abortButton: () => '', button: () => '', cliBlock: () => '', mixerSetLines: () => [], presetFor: () => 0, WIZARD_HAS_FLAPS: false,
    })();

    test('one line with servo, input, weight and condition; no line without such rules', () => {
        assert.equal(notes([[OWN_LC, FREE]]), '<warn>[servoWizardApplyRulesLost|S1: Fixed Value -30 % (LC 20), S10: RC Channel 12 50 %]</warn>');
        assert.equal(notes([[]]), '');
        assert.equal(notes([[], []]), '');
    });

    test('VTOL: with the name of the mixer profile, only the profiles that lose something', () => {
        assert.equal(notes([[FREE], [rule(3, RC5, 20)]]),
            '<warn>[servoWizardApplyRulesLost|[servoWizardVtolProfile_0]: S10: RC Channel 12 50 %; [servoWizardVtolProfile_1]: S3: RC Channel 5 20 %]</warn>');
        assert.equal(notes([[], [rule(3, RC5, 20)]]), '<warn>[servoWizardApplyRulesLost|[servoWizardVtolProfile_1]: S3: RC Channel 5 20 %]</warn>');
    });

    test('a dropped compensation keeps its own note only', () => {
        assert.equal(notes([[]], { dropped: [rule(7, MAX, -4, 5)] }), '<note>[servoWizardApplyCompensationDropped]</note>');
    });

    test('VTOL plan: each profile against its own rules, before and stored', () => {
        const airplane = [rule(1, ROLL, 100)];
        const hover = [rule(1, MAX, 100)];
        const W = { backup: { profiles: [{ servoRules: [...airplane, FREE] }, { servoRules: [rule(1, MAX, 60), rule(3, RC5, 20)] }] }, vtol: {} };
        cut(wizard, 'function takeFinal() {', { W, lostServoRules, requireLogicConditions: () => {}, problemText: String,
            savedEntry: () => ({ result: { rules: [[1, ROLL, 100]], hoverRules: [[1, MAX, 60]], lc: [] } }),
            planFinal: () => ({ lc: { problems: [] }, lcWrites: [], mixer: { rules: airplane, problems: [], compensation: { kept: [], dropped: [], lost: [] } }, hover: { rules: hover } }) })();
        assert.deepEqual(W.lostRules.map(short), [[[10, RC12, 50, -1]], [[3, RC5, 20, -1]]]);
    });

    test('the texts are there in English and German', () => {
        for (const lang of ['en', 'de']) {
            const m = JSON.parse(read(`locale/${lang}/messages.json`));
            assert.match(m.servoWizardApplyRulesLost?.message ?? '', /\$1/, lang);
            // without a stored run the list has the rules of a preset as well: not all of them back
            assert.match(m.servoWizardApplyRulesLost.message, /only rules you made yourself|nur Regeln wieder ein, die du selbst/, lang);
        }
    });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { cut, cutLoose, read } from './helpers/cut.mjs';
import { ServoHolder } from '../js/servoDeflections.js';
import { leavePlan } from '../js/servoWizardUi.js';
import interval from '../js/intervals.js';
import MSPCodes from '../js/msp/MSPCodes.js';
import { stepStates, directionsFor, profileLines } from '../js/servoWizardUi.js';
import { EMPTY_LOGIC_CONDITION, isTailsitter, startBuild } from '../js/servoWizardGenerator.js';
import { ControlPose, isProvisionalMixer, resumePlan, sameConfig, usedRules } from '../js/servoWizardSession.js';
import { helperChannel, planVtolSwitch, readVtolSwitch, transitionTimer, shortestTimer, VTOL_SWITCH_DEFAULTS } from '../js/vtolSwitch.js';
import { fixedWingKind } from '../js/fixedWingTuning.js';
import { latestSwitch, hadAutotransition, hasTransitionMotor, fitTransition, mixerIo, FULL_POWER, TRANSITION_RAMP, TRANSITION_TIMER_SETTING } from '../js/vtolWrite.js';
import { LAYOUTS, TILT } from '../js/vtolMixer.js';
import { isTiltOrdered, tiltConfig, tiltStart } from '../js/vtolBuild.js';

const page = read('tabs/servoWizardVtol.js');
const wizard = read('tabs/servoWizard.js');
const t = (key, args) => (args ? `${key} ${args.join(' ')}` : key);

test('the tilt step is there only with tilt servos', () => {
    const steps = (...args) => stepStates(...args).map((s) => `${s.number} ${s.id} ${s.state}`);
    assert.deepEqual(steps('control'), ['1 build done', '2 safety done', '3 identify done', '4 review done', '5 control active', '6 apply locked']);
    assert.deepEqual(steps('tilt', { tilt: true }), ['1 build done', '2 safety done', '3 identify done', '4 review done', '5 tilt active', '6 control locked', '7 apply locked']);
    assert.deepEqual(directionsFor({ kind: 'motorTilt' }), [[1, 'servoWizardDirThrustForward'], [-1, 'servoWizardDirThrustUp']]);
});

test('CLI lines of both profiles', () => {
    const motors = [{ throttle: 1, roll: 0, pitch: 0, yaw: 0 }];
    const lines = profileLines([
        { settings: { platform_type: 1, model_preview_type: 38, motor_direction_inverted: 0, transition_pid_mmix_multiplier_yaw: 1000 }, motorRules: motors, servoRules: [{ target: 5, input: 29, rate: 100, speed: 0, condition: -1 }] },
        { settings: { platform_type: 3, mixer_control_profile_linking: 1 }, motorRules: motors, servoRules: [] },
    ]);
    const squeezed = lines.map((l) => l.replace(/\s+/g, ' '));
    assert.deepEqual(squeezed.slice(0, 6), ['mixer_profile 1', 'set platform_type = AIRPLANE', 'set model_preview_type = 38', 'set motor_direction_inverted = OFF',
        'set transition_pid_mmix_multiplier_yaw = 1000', 'mmix reset']);
    assert.ok(squeezed.includes('smix 0 5 29 100 0 -1'));
    const second = squeezed.slice(squeezed.indexOf('mixer_profile 2'));
    assert.deepEqual(second.slice(0, 4), ['mixer_profile 2', 'set platform_type = TRICOPTER', 'set mixer_control_profile_linking = ON', 'mmix reset']);
});

test('every text the page builds from an id exists in English and German', () => {
    const ids = (prefix, list) => list.map((id) => `${prefix}_${id}`);
    const codes = (source, pattern) => [...source.matchAll(pattern)].map((m) => m[1]);
    const mixerCodes = codes(read('js/vtolMixer.js'), /'([A-Z]+(?:_[A-Z]+)+)'/g);
    assert.ok(mixerCodes.includes('SPIN_NO_YAW'));
    const keys = [
        ...ids('servoWizardProblem', [...mixerCodes, 'ONE_MIXER_PROFILE', 'NOT_LOADED']),
        ...ids('servoWizardVtolPos', Object.values(LAYOUTS).flatMap((l) => l.motors.map((m) => m.id))),
        ...ids('servoWizardVtolPosition', ['horizontal', 'middle', 'vertical', 'rear']),
        ...ids('servoWizardVtolAxis', ['roll', 'pitch', 'yaw']),
        ...ids('servoWizardVtolProfile', [0, 1]),
        ...ids('servoWizardVtolAccept', ['experimental', 'swapped', 'noController', 'noControllerMotors']),
        ...ids('servoWizardPart', ['mixer', 'motorRules', 'servoRules', 'servoConfig', 'logicConditions', 'modes', 'profile']),
        ...ids('fixedWingKind', ['tail', 'wing', 'hover']),
        ...[...page.matchAll(/\bt\('([A-Za-z_]+)'[,)]/g)].map((m) => m[1]), // a prefix (t('x_' + id)): ids above
        'servoWizardStopped', 'servoWizardStoppedSaved', 'servoWizardPage_tilt', 'servoWizardDirThrustForward', 'servoWizardDirThrustUp', 'mixerVtolOneProfile', 'mixerVtolUseWizard',
    ];
    for (const locale of ['en', 'de']) {
        const texts = JSON.parse(read(`locale/${locale}/messages.json`));
        assert.deepEqual(keys.filter((k) => !texts[k]?.message), [], locale);
    }
});

test('identify again: the tilt positions of another servo or another direction are not kept', async () => {
    const W = { vtol: { tilt: {} } };
    let servos; let saved = null;
    const toTilt = cut(page, 'async function toTilt() {', { W, tiltStart, tiltServos: () => servos, endSession: async () => {}, startWatchdog: () => {},
        savedEntry: () => ({ result: { tilt: saved } }), fcIo: { readServoConfig: async () => Array.from({ length: 8 }, () => ({ middle: 1500 })) } });
    servos = [{ id: 'tilt_frontL', index: 4, rate: 1 }, { id: 'tilt_frontR', index: 5, rate: -1 }];
    await toTilt();
    Object.assign(W.vtol.tilt.tilt_frontL, { horizontal: 2000, middle: 1480, vertical: 1100 });
    Object.assign(W.vtol.tilt.tilt_frontR, { horizontal: 1000, middle: 1520, vertical: 1900 });
    const first = structuredClone(W.vtol.tilt);
    await toTilt();
    assert.deepEqual(W.vtol.tilt, first, 'the same servos: positions stay');

    servos = [{ id: 'tilt_frontL', index: 4, rate: -1 }, { id: 'tilt_frontR', index: 6, rate: -1 }];
    await toTilt();
    const us = ({ horizontal, middle, vertical }) => [horizontal, middle, vertical];
    assert.deepEqual(us(W.vtol.tilt.tilt_frontL), [1300, 1500, 1700]);
    assert.deepEqual(us(W.vtol.tilt.tilt_frontR), [1300, 1500, 1700]);
    Object.entries(W.vtol.tilt).forEach(([id, p]) => assert.ok(isTiltOrdered(tiltConfig(p, servos.find((s) => s.id === id).rate)), id));

    saved = { tilt_frontL: { index: 4, rate: -1, horizontal: 900, middle: 1500, vertical: 1900 } };
    W.vtol.tilt = {};
    await toTilt();
    assert.deepEqual(us(W.vtol.tilt.tilt_frontL), [900, 1500, 1900], 'of the last run');
});

test('without servos: no step for them, after the reboot straight to apply', () => {
    const steps = (p) => stepStates(p, { servos: false }).map((s) => `${s.number} ${s.id} ${s.state}`);
    assert.deepEqual(steps('build'), ['1 build active', '2 apply locked']);
    assert.deepEqual(steps('apply'), ['1 build done', '2 apply active']);
    // with motors the motor step comes first (it goes on to apply), without straight to apply
    for (const [servoCount, motors, before, after] of [[0, false, 'safety', 'apply'], [2, false, 'safety', 'safety'], [0, false, 'interrupted', 'interrupted'],
        [0, true, 'safety', 'motors'], [2, true, 'safety', 'safety']]) {
        const W = { page: before, gen: { servoCount } };
        let taken = 0;
        cut(wizard, 'function skipServoPages() {', { W, takeFinal: () => { taken++; }, hasMotorStep: () => motors, enterMotors: () => { W.page = 'motors'; } })();
        assert.deepEqual([W.page, taken], [after, Number(after === 'apply')]);
    }
    assert.deepEqual(stepStates('motors', { servos: false, motors: true }).map((s) => `${s.number} ${s.id} ${s.state}`),
        ['1 build done', '2 motors active', '3 apply locked']);
    const rule = { target: 1, input: 14, rate: 1 };
    const onFc = (rules, servoCount) => cut(wizard, 'function hasProvisional(build) {', { isProvisionalMixer, usedRules,
        readServoRulesPlain: () => rules, generateBuild: () => ({ servoCount }) })({});
    assert.deepEqual([onFc([], 0), onFc([], 1), onFc([rule], 1), onFc([rule], 0)], [true, false, true, false]);
    const run = { fc: 'A', phase: 'safety', backup: { servoConfig: [] } };
    assert.equal(resumePlan({ run, fcKey: 'A', rules: [], servoConfig: [], provisional: true }).page, 'safety');
    assert.equal(resumePlan({ run, fcKey: 'A', rules: [], servoConfig: [] }).page, 'interrupted');
});

test('an airplane on an FC with a VTOL switch: a hint, without the switch nothing', () => {
    const conditions = Array.from({ length: 64 }, () => ({ ...EMPTY_LOGIC_CONDITION }));
    const empty = { id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } };
    const plan = planVtolSwitch({ channel: 8, helper: 16, controller: true }, { conditions, ranges: [], current: null, maxRanges: 40 });
    const hint = (lcs, ranges) => {
        const fcVtolSwitch = cut(page, 'const fcVtolSwitch = ', { readVtolSwitch, readLogicConditionsPlain: () => lcs, FC: { MODE_RANGES: ranges } }, ';\n');
        const hasVtolSwitch = cut(page, 'const hasVtolSwitch = ', { fcVtolSwitch }, ';\n');
        return cut(page, 'const switchStays = ', { hasVtolSwitch, warningP: (text) => text, t: (key) => key }, ';\n')();
    };
    assert.equal(hint(conditions, [empty]), '');
    assert.equal(hint(conditions, plan.ranges), '');
    const set = conditions.map((c, i) => plan.conditions.find((x) => x.index === i) ?? c);
    assert.equal(hint(set, [...plan.ranges, empty]), 'servoWizardVtolSwitchStays');
    assert.match(wizard, /isVtol\(\) \? warningP\(t\('servoWizardVtolReplaces'\)\) : switchStays\(\),/);
});

test('Mixer tab: no VTOL preset with one mixer profile, the other presets as before', () => {
    const mixer = read('tabs/mixer.js');
    assert.match(mixer, /const unavailable = m\.vtol && !hasHoverProfile\(\);/);
    assert.match(mixer, /const kind = airframe\?\.vtol \? null : fixedWingKind\(/);
});

/* ---------------- apply: the notes on the switch and what has to be confirmed ---------------- */

const range = (id, aux, start, end) => ({ id, auxChannelIndex: aux, range: { start, end } });
const noLogic = Array.from({ length: 64 }, () => ({ ...EMPTY_LOGIC_CONDITION }));
const NONE = { logicConditions: noLogic, ranges: [] };
// MIXER PROFILE 2 on CH 7, MIXER TRANSITION on CH 9
const OWN = { logicConditions: noLogic, ranges: [range(62, 2, 1700, 2100), range(63, 4, 1300, 1700), range(63, 2, 1300, 1700)] };
function oursOn(channel) {
    const plan = planVtolSwitch({ channel, helper: 14, controller: true }, { conditions: noLogic, ranges: [], current: null, maxRanges: 40 });
    return { logicConditions: noLogic.map((c, i) => plan.conditions.find((x) => x.index === i) ?? c), ranges: plan.ranges };
}
const withProfiles = (state, ...platforms) => ({ ...state, profiles: platforms.map((platform_type) => ({ settings: { platform_type } })) });

// The apply page for what the FC holds now and the backup of the run
function applyPage(now, backup, { language = 'en', preset = 38, problems = [], accepted = {}, autotransition = true, profiles = Array(2).fill({ settings: {}, motorRules: [], servoRules: [] }), airspeeds = [0, 0], timers = {}, tilt = {}, tilts, lc = null, compensation = { kept: [], dropped: [], lost: [] } } = {}) {
    const build = startBuild(null, preset);
    const motors = LAYOUTS[build.vtol.layout].motors.map((m) => ({ ...m, tilt: tilt[m.id] ?? m.tilt }));
    const W = { build, lc, gen: { build: { channels: { spoiler: 8 } }, problems, vtol: { motors } }, backup, vtol: { fc: { ...now, autotransition, airspeeds, timers }, accepted, hover: { rules: [] } },
        mixer: { servos: [], rules: [], compensation }, lostRules: [], lcWrites: [] };
    const env = { W, t, FC: { getServoMixInputName: (i) => `input ${i}` }, latestSwitch, hadAutotransition, isTailsitter, SW_LIMITS: { RC_CHANNEL_MIN: 5 }, ACCEPT: ['SPIN_NO_YAW'], problemText: (p) => p.code,
        noteP: (text) => `<note>${text}</note>`, warningP: (text) => `<warning>${text}</warning>`,
        profileLines, servoLines: () => [], logicLines: () => [], finalProfiles: () => profiles, runServoConfigs: () => [], motorTable: () => '',
        hasTilt: () => tilts ?? motors.some((m) => m.tilt && m.tilt !== TILT.NONE), motorName: (id) => id, TILT, VTOL_SWITCH_DEFAULTS,
        fitTransition, transitionTimer, shortestTimer, FULL_POWER, TRANSITION_RAMP, TRANSITION_TIMER_SETTING, fixedWingKind, hasTransitionMotor,
        toggleRow: (attr, key, checked, text) => `<toggle ${attr}="${key}">${text}</toggle>`,
        button: (action, label, cls, disabled) => `[${action}${disabled ? ' disabled' : ''}]`, abortButton: () => '[abort]', cliBlock: (lines) => lines.join('\n') };
    env.seconds = cut(page, 'const seconds = ', { i18n: { getCurrentLanguage: () => language } }, ';\n');
    for (const name of ['switchAfter', 'channelsOf', 'channelsOfSwitch', 'settingBefore', 'timerOf', 'sharedLines']) env[name] = cut(page, `const ${name} = `, env, ';\n');
    for (const name of ['forThisFc', 'withTimers']) env[name] = cut(page, `const ${name} = `, env, '\n});\n');
    env.noController = cut(page, 'function noController({ current }) {', env);
    for (const name of ['spoilerWarnings', 'compensationNotes']) env[name] = cut(read('tabs/servoWizard.js'), `function ${name}(`, env);
    for (const name of ['confirmations', 'switchNotes', 'transitionNotes', 'tuningNote']) env[name] = cut(page, `function ${name}() {`, env);
    env.canApply = cut(page, 'const canApply = ', env, ';\n');
    return { html: cutLoose(page, 'function contentApply() {', env)(), keys: env.confirmations().map((c) => c.key), canApply: env.canApply(),
        apply: cutLoose(page, 'async function apply() {', { ...env, refusePlanErrors: () => { throw new Error('goes on'); } }) };
}

test('apply page: the pilot\'s own override of the spoiler channel is said here too', () => {
    const { html } = applyPage(NONE, withProfiles(NONE, 0, 0), { lc: { overrides: [20], spoilerOverrides: [20], readers: [], ruleConditions: {} } });
    assert.match(html, /<warning>servoWizardApplySpoilerOverride[^<]*<\/warning>/);
    assert.doesNotMatch(applyPage(NONE, withProfiles(NONE, 0, 0), { lc: { overrides: [], spoilerOverrides: [], readers: [], ruleConditions: {} } }).html, /servoWizardApplySpoiler|servoWizardApplyOverrides/);
});

test('apply page: a condition the pilot gave its own activator is named, failsafe does not switch it off', () => {
    const of = (ungated) => applyPage(NONE, withProfiles(NONE, 0, 0), { lc: { ungated, overrides: [], spoilerOverrides: [], readers: [], ruleConditions: {} } }).html;
    assert.match(of([0, 7]), /<warning>servoWizardApplyLogicNoFailsafe 0, 7<\/warning>/);
    assert.doesNotMatch(of([]), /servoWizardApplyLogicNoFailsafe/);
});

test('apply page: what became of the butterfly rules on the tail is said here too', () => {
    const own = { target: 5, input: 29, rate: -7, condition: 3 };
    const lc = { overrides: [], spoilerOverrides: [], readers: [], ruleConditions: { butterfly: 3 } };
    const of = (compensation) => applyPage(NONE, withProfiles(NONE, 0, 0), { lc, compensation }).html;
    assert.match(of({ kept: [], dropped: [own], lost: [] }), /<note>servoWizardApplyCompensationDropped[^<]*<\/note><note>servoWizardApplyButterflyNeutral/);
    assert.match(of({ kept: [], dropped: [], lost: [own] }), /<warning>servoWizardApplyCompensationLost[^<]*<\/warning>/);
    assert.doesNotMatch(of({ kept: [own], dropped: [], lost: [] }), /servoWizardApplyCompensation|servoWizardApplyButterflyNeutral/);
});

test('apply page: the settings Apply changes besides the mixers are named, each only where it does', () => {
    const plain = { settings: {}, motorRules: [], servoRules: [] };
    const of = (hover, autotransition = true) => applyPage(NONE, withProfiles(NONE, 0, 0), { autotransition, profiles: [plain, { ...plain, ...hover }] }).html;
    assert.match(of({}), /<note>servoWizardVtolApplyTuning fixedWingKind_\w+<\/note>/, 'the flight values and tpa_on_yaw always');
    assert.match(of({ motorRules: [{ throttle: -1.1, roll: 0, pitch: 0, yaw: 0 }] }), /<note>servoWizardVtolApplyTuning fixedWingKind_\w+ servoWizardVtolApplyAirmode<\/note>/);
    assert.match(of({ settings: { [TRANSITION_RAMP]: 2000 } }), /servoWizardVtolApplyFullPower/);
    assert.doesNotMatch(of({ settings: { [TRANSITION_RAMP]: 2000 } }, false), /servoWizardVtolApplyFullPower/);
    assert.match(of({ settings: { tailsitter_orientation_offset: 1 } }), /servoWizardVtolApplyAutotransition<\/note>/);
    assert.doesNotMatch(of({ settings: { tailsitter_orientation_offset: 1 } }, false), /servoWizardVtolApplyAutotransition/, 'a board without the controller has no such setting');
    // a switch of ours is written anew with the variant of this build: the controller, also for a timed one
    const kept = (autotransition) => applyPage(NONE, withProfiles(oursOn(9), 1, 3), { autotransition, profiles: [plain, plain] }).html;
    assert.match(kept(true), /servoWizardVtolApplyAutotransitionOn/);
    assert.doesNotMatch(kept(false) + of({}), /servoWizardVtolApplyAutotransitionOn/);
});

test('apply page: hints instead of a channel, and of ticks for centre and profile', () => {
    const none = applyPage(NONE, withProfiles(NONE, 0, 0));
    assert.doesNotMatch(none.html, /data-vtol-channel|<select/);
    assert.doesNotMatch(none.html, /data-accept/, 'nothing to tick on a tilt rotor without warnings');
    assert.match(none.html, /<note>servoWizardVtolCentre<\/note>/);
    assert.match(none.html, /<note>servoWizardVtolProfileHint<\/note>/);
    assert.match(none.html, /<warning>servoWizardVtolSwitchHint<\/warning>/, 'no switch at all: the model cannot reach hover');
    assert.deepEqual([none.keys, none.canApply], [[], true]);
});

test('apply page: what stays and what goes of the switch from before the run, or of one set since', () => {
    const notes = (now, backup) => [...applyPage(now, withProfiles(backup, 1, 3)).html.matchAll(/<(note|warning)>(servoWizardVtolSwitch[^<]*)</g)].map((m) => `${m[1]} ${m[2]}`);
    assert.deepEqual(notes(NONE, oursOn(9)), ['note servoWizardVtolSwitchKept 9']);
    assert.deepEqual(notes(NONE, OWN), ['note servoWizardVtolSwitchOwn CH 7, CH 9']);
    const both = { ...oursOn(9), ranges: [...oursOn(9).ranges, OWN.ranges[0]] };
    assert.deepEqual(notes(NONE, both), ['note servoWizardVtolSwitchKept 9', 'note servoWizardVtolSwitchOwnDropped CH 7'], 'next to ours they go, and the page names them');
    // set since the first write: that one is written, the one before is gone
    assert.deepEqual(notes(OWN, oursOn(9)), ['note servoWizardVtolSwitchOwn CH 7, CH 9']);
    assert.deepEqual(notes(oursOn(10), OWN), ['note servoWizardVtolSwitchKept 10']);
    assert.deepEqual(notes(oursOn(10), NONE), ['note servoWizardVtolSwitchKept 10']);
    // MIXER TRANSITION alone never changes the profile
    const transition = { ...NONE, ranges: [OWN.ranges[1]] };
    assert.deepEqual(notes(NONE, transition), ['warning servoWizardVtolSwitchHint']);
    assert.deepEqual(notes(transition, oursOn(9)), ['note servoWizardVtolSwitchKept 9', 'note servoWizardVtolSwitchOwnDropped CH 9']);
});

test('apply page: a switch from before the run with the profiles the other way round: warned, and no apply without the tick', async () => {
    for (const [name, state, channels] of [['own', OWN, 'CH 7, CH 9'], ['ours', oursOn(9), 'CH 9']]) {
        const backup = withProfiles(state, 0, 1);
        const open = applyPage(NONE, backup);
        assert.ok(open.html.includes(`<warning>servoWizardVtolSwitchSwapped ${channels}</warning>`), name);
        assert.doesNotMatch(open.html, /SwitchOwn|SwitchKept/, 'not "stays as it is"');
        assert.match(open.html, /data-accept="swapped"/);
        assert.match(open.html, /\[apply disabled\]/);
        assert.deepEqual([open.keys, open.canApply], [['swapped'], false]);
        await open.apply(); // returns before anything
        const ticked = applyPage(NONE, backup, { accepted: { swapped: true } });
        assert.match(ticked.html, /\[apply\]/);
        await assert.rejects(ticked.apply(), /goes on/);
    }
    for (const [now, backup] of [[NONE, withProfiles(OWN, 1, 0)], [NONE, withProfiles(NONE, 0, 1)], [OWN, withProfiles(OWN, 0, 1)]]) {
        assert.deepEqual(applyPage(now, backup).keys, [], 'the usual order, no switch, or set after the profiles were written');
    }
});

test('ticks for the experimental tail sitter and for warnings of the plan', () => {
    const keys = (preset, problems) => applyPage(NONE, withProfiles(NONE, 0, 0), { preset, problems }).keys;
    assert.deepEqual(keys(44), ['experimental']);
    assert.deepEqual(keys(38, [{ code: 'SPIN_NO_YAW', severity: 'warning' }, { code: 'OTHER' }]), ['SPIN_NO_YAW-']);
});

test('continued or restored: the page says what becomes of the modes and logic conditions', () => {
    const reboot = (backup) => cut(page, 'const contentReboot = ', { W: { backup, gen: { servoCount: 1, vtol: { motors: [] } } }, t,
        warningP: (x) => `${x} `, rebootHtml: () => 'reboot', profileLines: () => [], provisionalProfiles: () => [], forThisFc: (p) => p }, ';\n')();
    assert.equal(reboot(null), 'reboot', 'a new run: the backup is taken now, nothing is lost');
    assert.equal(reboot(NONE), 'servoWizardVtolContinued reboot');
    const interrupted = (vtol) => cut(wizard, 'function contentInterrupted() {', { t, W: { stopped: false }, abortFrees: () => null, isVtol: () => vtol, noteP: (x) => x, button: () => '', abortButton: () => '',
        motorProblems: () => [], restoresOldMotors: () => false })();
    assert.match(interrupted(true), /servoWizardVtolRestoreModes/);
    assert.doesNotMatch(interrupted(false), /servoWizardVtolRestoreModes/);
});

test('apply page: an own switch of a tail sitter that will change the profile at once', () => {
    const ALWAYS = { vtol_autotransition_always: 1 };
    const atOnce = (state, settings, manual, preset = 40) => applyPage(NONE, { ...state, settings,
        profiles: [0, manual].map((on) => ({ settings: { platform_type: 1, mixer_vtol_manualswitch_autotransition_controller: on } })) }, { preset })
        .html.match(/<warning>servoWizardVtolSwitchAtOnce ?([^<]*)/)?.[1];
    assert.equal(atOnce(OWN, ALWAYS, 0), 'CH 7, CH 9');
    assert.equal(atOnce(OWN, {}, 1), 'CH 7, CH 9');
    assert.equal(atOnce(OWN, {}, 0), undefined, 'it did so before the run too');
    assert.equal(atOnce(OWN, ALWAYS, 1, 38), undefined, 'a tilt rotor keeps the settings');
    assert.equal(atOnce(oursOn(9), ALWAYS, 1), undefined, 'ours runs the transition itself');
});

test('apply page: a tilt rotor on a board without the transition controller has to be confirmed, nobody else', async () => {
    const TIMED = planVtolSwitch({ channel: 9, helper: 14, controller: false, toFixedWing: 9000 }, { conditions: noLogic, ranges: [], current: null, maxRanges: 40 });
    const timed = { logicConditions: noLogic.map((c, i) => TIMED.conditions.find((x) => x.index === i) ?? c), ranges: TIMED.ranges };
    const text = (preset, more = {}, state = NONE, timer = 0) => {
        const backup = { ...state, profiles: [30, timer].map((mixer_switch_trans_timer) => ({ settings: { platform_type: 0, mixer_switch_trans_timer } })) };
        return applyPage(NONE, backup, { preset, autotransition: false, ...more }).html.match(/data-accept="noController">([^<]*)</)?.[1];
    };
    // one motor or several; how long it goes on after switching back: 5 s, the timer in hover, or the switch's own
    assert.equal(text(38), 'servoWizardVtolAccept_noController rear 5');
    assert.equal(text(39), 'servoWizardVtolAccept_noControllerMotors rearL, rearR 5');
    assert.equal(text(38, {}, NONE, 25), 'servoWizardVtolAccept_noController rear 2.5');
    assert.equal(text(38, { language: 'de' }, NONE, 25), 'servoWizardVtolAccept_noController rear 2,5', 'German with a comma');
    // every language the Configurator offers, also those named like zh_CN
    const languages = JSON.parse(read('js/localization.js').match(/availableLanguages = (\[[^\]]*\])/)[1].replaceAll("'", '"'));
    assert.ok(languages.includes('zh_CN'));
    for (const language of languages) assert.match(text(38, { language }, NONE, 25), /^servoWizardVtolAccept_noController rear 2[.,]5$/, language);
    assert.equal(text(38, {}, timed, 25), 'servoWizardVtolAccept_noController rear 9');
    // the pusher of a quadplane does not lift
    assert.equal(text(45, { tilt: { frontL: 'forward', frontR: 'forward' } }), 'servoWizardVtolAccept_noControllerMotors rearL, rearR 5');
    assert.deepEqual([text(38, { autotransition: true }), text(45), text(40), text(38, { tilt: { rear: 'forward' } })], [undefined, undefined, undefined, undefined]);

    const open = applyPage(NONE, withProfiles(NONE, 0, 0), { autotransition: false });
    assert.deepEqual([open.keys, open.canApply], [['noController'], false]);
    assert.match(open.html, /\[apply disabled\]/);
    await open.apply(); // returns before anything
    assert.equal(applyPage(NONE, withProfiles(NONE, 0, 0), { autotransition: false, accepted: { noController: true } }).canApply, true);
    assert.match(page, /autotransition: await hasAutotransition\(vtolSwitchIo\)/);
    for (const locale of ['en', 'de']) {
        const texts = JSON.parse(read(`locale/${locale}/messages.json`));
        for (const key of ['noController', 'noControllerMotors']) assert.match(texts[`servoWizardVtolAccept_${key}`].message, /\$1.*\$2/, `${locale} ${key}`);
    }
});

test('apply page: notes on a timer lowered later, and on waiting for an airspeed without a timeout', () => {
    const TIMEOUT = 'mixer_vtol_transition_airspeed_timeout_ms';
    const notes = ({ timeouts = [0, 0], ...more } = {}) => {
        const backup = { ...NONE, profiles: timeouts.map((ms) => ({ settings: { platform_type: 0, ...(ms === undefined ? {} : { [TIMEOUT]: ms }) } })) };
        const profiles = [2000, 600].map((ramp) => ({ settings: { platform_type: 0, [TRANSITION_RAMP]: more.preset ? 0 : ramp }, motorRules: [], servoRules: [] }));
        const found = [...applyPage(NONE, backup, { profiles, ...more }).html.matchAll(/<(note|warning)>servoWizardVtol(TimerLater|AirspeedTimeout)\b/g)];
        found.forEach(([, kind, name]) => assert.equal(kind, name === 'TimerLater' ? 'note' : 'warning', name));
        return found.map((m) => m[2]);
    };
    assert.deepEqual(notes(), ['TimerLater']);
    // the timeout of the profile the transition starts in: airplane to hover, hover to airplane
    assert.deepEqual(notes({ airspeeds: [1000, 0], timeouts: [0, 8000] }), ['TimerLater', 'AirspeedTimeout']);
    assert.deepEqual(notes({ airspeeds: [1000, 0], timeouts: [8000, 0] }), ['TimerLater']);
    assert.deepEqual(notes({ airspeeds: [0, 1200], timeouts: [8000, 0] }), ['TimerLater', 'AirspeedTimeout']);
    assert.deepEqual(notes({ airspeeds: [1000, 1200], timeouts: [undefined, undefined] }), ['TimerLater'], 'not in the backup of an older version: not known');
    assert.deepEqual(notes({ airspeeds: [undefined, undefined], autotransition: false }), []);
    assert.deepEqual(notes({ airspeeds: [1000, 1200], preset: 45 }), ['AirspeedTimeout'], 'nothing tilts, but the controller waits');
    assert.deepEqual(notes({ airspeeds: [1000, 1200], preset: 40 }), [], 'a tail sitter has the controller off');
    assert.match(page, /const airspeeds = \[await vtolSwitchIo\.getSetting\('vtol_transition_to_mc_max_airspeed_cm_s'\), await vtolSwitchIo\.getSetting\('vtol_transition_to_fw_min_airspeed_cm_s'\)\];/);
});

test('apply page: the note on the timer names the smallest one for the ramp that is written, and the one that applies', () => {
    // ramp planned, timer of the airplane profile -> [smallest timer in 0.1 s, the same in s, ramp written in s, timer that applies in 0.1 s, in s]; the ramp may take 80 % of the timer
    const args = (ramp, timer, timers) => {
        const profiles = [ramp, 600].map((ms) => ({ settings: { platform_type: 1, [TRANSITION_RAMP]: ms }, motorRules: [], servoRules: [] }));
        const backup = { ...NONE, profiles: [timer, 70].map((mixer_switch_trans_timer) => ({ settings: { platform_type: 1, mixer_switch_trans_timer } })) };
        return applyPage(NONE, backup, { profiles, timers }).html.match(/<note>servoWizardVtolTimerLater ([^<]*)</)?.[1];
    };
    assert.equal(args(2000, 50), '25 2.5 2 50 5', 'of an earlier setup: stays');
    assert.equal(args(2000, 0), '25 2.5 2 30 3', 'the wizard sets the timer to 30');
    assert.equal(args(4000, 60), '50 5 4 60 6');
    assert.equal(args(4000, 30), '30 3 2.4 30 3', 'cut to 80 % of the timer: already the smallest');
    assert.equal(args(2000, 24), '24 2.4 1.92 24 2.4');
    assert.equal(args(2010, 50), '26 2.6 2.01 50 5', 'rounded up');
    assert.equal(args(4000, 0), '50 5 4 50 5', '3 s would cut this ramp: 5 s');
    // what the FC holds now counts, as for the write: set by the user or by an older version since the run began
    assert.equal(args(2000, 0, { 0: 50 }), '25 2.5 2 50 5');
    assert.equal(args(2000, 50, { 0: 20 }), '20 2 1.6 20 2');
    assert.equal(args(2000, 50, { 0: 0 }), '25 2.5 2 30 3');
    assert.equal(args(2000, 50, { 1: 20 }), '25 2.5 2 50 5', 'the hover profile was active: nothing newer known of the airplane');
    // German with a comma, the timer in 0.1 s without a separator
    const profiles = [2000, 600].map((ms) => ({ settings: { platform_type: 1, [TRANSITION_RAMP]: ms }, motorRules: [], servoRules: [] }));
    const backup = { ...NONE, profiles: [24, 70].map((mixer_switch_trans_timer) => ({ settings: { platform_type: 1, mixer_switch_trans_timer } })) };
    assert.equal(applyPage(NONE, backup, { profiles, language: 'de' }).html.match(/<note>servoWizardVtolTimerLater ([^<]*)</)?.[1], '24 2,4 1,92 24 2,4');
});

test('texts of the transition: numbers only from the page, what the motors really do, and both sources of the airspeed', () => {
    for (const [locale, lift, power, virtual] of [['en', 'full lift at the current throttle', /full power/, 'virtual pitot'], ['de', 'vollem Hub beim aktuellen Gas', /volle[rn]? Leistung/, 'virtuellen Pitot']]) {
        const texts = JSON.parse(read(`locale/${locale}/messages.json`));
        const text = (key) => texts[`servoWizardVtol${key}`].message;
        for (const part of ['mixer_switch_trans_timer', '$1 ($2 s)', '$3 s', '$4 ($5 s)']) assert.ok(text('TimerLater').includes(part), `${locale} ${part}`);
        assert.doesNotMatch(text('TimerLater').replace(/\$\d|(mixer profile|Mixer-Profil) 1/g, ''), /\d/, `${locale}: no fixed number`);
        for (const key of ['Accept_noController', 'Accept_noControllerMotors']) {
            assert.equal(text(key).split(lift).length - 1, 2, `${locale} ${key}: at once, and after switching back`);
            assert.doesNotMatch(text(key), power);
        }
        for (const part of ['pitot_hardware = VIRTUAL', virtual, 'GPS']) assert.ok(text('AirspeedTimeout').includes(part), `${locale} ${part}`);
    }
});

test('the CLI lines show the transition as it will be written, and before the backup no timer and ramp', () => {
    const settings = (ramp) => ({ platform_type: 1, mixer_vtol_transition_dynamic_mixer: 1, mixer_vtol_transition_scale_ramp_time_ms: ramp });
    const profiles = [2000, 600].map((ramp) => ({ settings: settings(ramp), motorRules: [], servoRules: [] }));
    const timed = { ...NONE, profiles: [20, 0].map((mixer_switch_trans_timer) => ({ settings: { platform_type: 1, mixer_switch_trans_timer } })) };
    const lines = (autotransition, backup = timed, more = {}) => applyPage(NONE, backup, { profiles, autotransition, ...more }).html.split('\n').map((l) => l.trim()).filter((l) => /^set (mixer|vtol)_/.test(l));
    const MINIMUMS = ['set vtol_transition_lift_min_percent = 100', 'set vtol_transition_mc_authority_min_percent = 100', 'set vtol_transition_fw_authority_min_percent = 100'];
    const ON = 'set mixer_vtol_transition_dynamic_mixer = ON';
    assert.deepEqual(lines(true), [ON, 'set mixer_vtol_transition_scale_ramp_time_ms = 1600', 'set mixer_switch_trans_timer = 20',
        ON, 'set mixer_vtol_transition_scale_ramp_time_ms = 600', 'set mixer_switch_trans_timer = 50', ...MINIMUMS]);
    const setTimers = (...timers) => lines(true, { ...NONE, profiles: timers.map((mixer_switch_trans_timer) => ({ settings: { platform_type: 1, mixer_switch_trans_timer } })) })
        .filter((l) => l.includes('_timer')).map((l) => Number(l.split(' = ')[1]));
    assert.deepEqual([setTimers(0, 0), setTimers(50, 50)], [[30, 50], [50, 50]], 'a new FC, one of an earlier setup');
    assert.deepEqual(lines(false), []);
    assert.deepEqual(lines(true, timed, { preset: 45 }).filter((l) => /_percent/.test(l)), [], 'nothing tilts');

    const reboot = (backup, list = profiles) => {
        const env = { W: { backup, vtol: { fc: { autotransition: true, timers: {} } } }, fitTransition, TRANSITION_RAMP, TRANSITION_TIMER_SETTING };
        for (const name of ['settingBefore', 'timerOf']) env[name] = cut(page, `const ${name} = `, env, ';\n');
        return cut(page, 'const forThisFc = ', env, '\n});\n')(list).map((p) => p.settings);
    };
    const known = { platform_type: 1, mixer_vtol_transition_dynamic_mixer: 1 };
    assert.deepEqual([reboot(null), reboot(NONE)], [[known, known], [known, known]]);
    // nothing tilts: the timers as they stay, or as the VTOL switch sets them (js/vtolSwitch.js); a tail sitter has none
    const still = [0, 0].map(() => ({ settings: { ...settings(0), mixer_vtol_transition_dynamic_mixer: 0 }, motorRules: [], servoRules: [] }));
    const shown = (state, timers, more) => {
        const backup = { ...state, settings: {}, profiles: timers.map((mixer_switch_trans_timer) => ({ settings: { platform_type: 1, mixer_switch_trans_timer } })) };
        const { html } = applyPage(NONE, backup, { profiles: still, preset: 45, ...more });
        assert.doesNotMatch(html, /TimerLater/);
        return html.split('mixer_profile 2').map((part) => part.match(/mixer_switch_trans_timer = (\d+)/)?.[1]);
    };
    assert.deepEqual(shown(oursOn(9), [0, 0]), ['50', '50'], 'a new FC, the switch written back');
    assert.deepEqual(shown(oursOn(9), [30, 50]), ['30', '50'], 'after a tilt rotor');
    assert.deepEqual(shown(NONE, [30, 50]), ['30', '50'], 'after a tilt rotor, no switch');
    assert.deepEqual(shown(oursOn(9), [0, 50], { timers: { 0: 30 } }), ['30', '50'], 'set since the run began');
    for (const state of [NONE, OWN]) assert.deepEqual(shown(state, [0, 0]), [undefined, undefined], 'no switch of ours: nobody sets them');
    for (const more of [{ preset: 40 }, { autotransition: false }]) assert.deepEqual(shown(oursOn(9), [30, 50], more), [undefined, undefined]);
    assert.equal(still[0].settings.mixer_switch_trans_timer, undefined, 'what is written stays');
    assert.match(page, /const timers = \{ \[\(await vtolSwitchIo\.readProfiles\(\)\)\.mixer\]: await vtolSwitchIo\.getSetting\(TRANSITION_TIMER_SETTING\) \};/);
    assert.equal(profiles[0].settings.mixer_vtol_transition_scale_ramp_time_ms, 2000, 'what is written stays');
    assert.deepEqual(reboot(null, [{ settings: settings(0) }]), [settings(0)], 'nothing tilts: no ramp, whatever the timer');
});

test('apply: refused before anything is sent if there is no room for a switch set since', async () => {
    const W = { provisionalBoot: { uptime: 5 }, backup: NONE };
    const env = { W, canApply: () => true, refusePlanErrors: () => {}, problemTexts: (list) => list.map((p) => p.code),
        switchProblems: () => [{ code: 'NO_FREE_CHANNEL' }], releasePose: () => assert.fail('goes on') };
    await assert.rejects(cutLoose(page, 'async function apply() {', env)(), /NO_FREE_CHANNEL/);
    assert.deepEqual(W.provisionalBoot, { uptime: 5 });
});

test('apply: until the first write the run continues from the provisional mixer on the FC, then before it', async () => {
    const boot = { uptime: 5 };
    const W = { provisionalBoot: boot, backup: NONE, gen: {}, build: {}, vtol: { fc: {} } };
    const saved = [];
    const env = { W, canApply: () => true, refusePlanErrors: () => {}, problemTexts: () => [], switchProblems: () => [], releasePose: async () => {}, endSession: async () => {},
        saveRun: (phase) => saved.push([phase, W.provisionalBoot, W.backup]), vtolTask: (fn) => fn({}), finalProfiles: () => [], runServoConfigs: () => [], fixedWingKind: () => '',
        writeFailed: async () => {}, writeFinalVtol: async ({ keep }) => {
            assert.deepEqual([W.provisionalBoot, saved], [boot, []], 'still reading');
            keep(OWN);
            throw new Error('cut off');
        } };
    await cutLoose(page, 'async function apply() {', env)();
    assert.deepEqual(saved, [['control', null, OWN]]);

    // written: what was turned off is told, and the hover rules are stored for the next run
    const log = [];
    Object.assign(W.vtol, { tilt: {}, hover: { rules: [{ target: 1, input: 29, rate: 80, speed: 0, condition: -1 }] } });
    let stored;
    await cutLoose(page, 'async function apply() {', { ...env, t, GUI: { log: (m) => log.push(m) }, runApplied: (more) => { stored = more; }, rebootFc: () => {},
        writeFinalVtol: async () => ({ tuning: [], airmode: false, autotransition: true, fullPower: true, tpaOnYaw: true }) })();
    assert.deepEqual(log, ['servoWizardVtolTpaOnYaw', 'servoWizardVtolAutotransition', 'servoWizardVtolFullPower']);
    assert.deepEqual(stored, { tilt: {}, hoverRules: [[1, 29, 80]] });
});

test('the room for the switch is only checked when one of ours is written back; its channel may have other modes', () => {
    const problems = (now, { channelCount = 18, modesAnd = false } = {}) => cut(page, 'function switchProblems() {', {
        W: { vtol: { fc: { ...now, ranges: [...now.ranges, range(0, 0, 900, 900)], modesAnd, radio: { channelCount, adjustments: [], rssi: 0 } } }, gen: { vtol: { profiles: [] } } },
        switchAfter: () => latestSwitch(now, null), planLogicConditions: () => ({ conditions: [], clears: [] }), runGen: () => ({ lcBuild: [] }), lastLogic: () => null,
        helperChannel, vtolSwitchProblems: () => [{ code: 'NO_FREE_LC' }] })().map((p) => p.code);
    assert.deepEqual(problems(OWN, { channelCount: 5, modesAnd: true }), [], 'nothing is written without our switch: nothing to refuse');
    const ours = oursOn(9);
    assert.deepEqual(problems(ours), ['NO_FREE_LC']);
    assert.deepEqual(problems(ours, { modesAnd: true }), ['MODES_AND', 'NO_FREE_LC']);
    const with_ = (...auxes) => ({ ...ours, ranges: [...ours.ranges, ...auxes.map((aux) => range(0, aux, 1700, 2100))] });
    assert.deepEqual(problems(with_(4)), ['NO_FREE_LC'], 'another mode on CH 9');
    // CH 5..9, the switch on CH 9, CH 5..8 taken: no helper
    assert.deepEqual(problems(with_(0, 1, 2, 3), { channelCount: 9 }), ['NO_FREE_CHANNEL', 'NO_FREE_LC']);
    assert.deepEqual(problems(with_(0, 1, 2), { channelCount: 9 }), ['NO_FREE_LC'], 'CH 8 is free');
});

test('armed: Next writes nothing and leaves the running session alone', async () => {
    const log = [];
    const fc = { armed: true };
    const W = { page: 'review', gen: { servoCount: 4 } };
    const actions = cutLoose(page, 'const VTOL_ACTIONS = {', { W, t, fcIo: { isArmed: async () => fc.armed }, hasTilt: () => true, hasMotorStep: () => true,
        toTilt: async () => log.push('tilt'), toMotors: async () => log.push('motors'), toControl: async () => log.push('control'),
        motorsToApply: () => log.push('apply'), refusePlanErrors: () => {}, writeProvisional: null, apply: null, abort: null }, '\n};');
    for (const from of ['review', 'tilt', 'motors']) {
        W.page = from;
        await assert.rejects(actions['to-control'](), /servoWizardArmed/);
    }
    assert.deepEqual(log, []);
    fc.armed = false;
    await actions['to-control']();
    assert.deepEqual(log, ['control']);
});

test('a save of both profiles the FC would refuse while armed is an error, not done', async () => {
    const fc = { armed: true, saves: 0 };
    const vtolSwitchIo = { isArmed: async () => fc.armed, readProfiles: async () => {}, setSetting: async (name) => { sent.push(name); } };
    let released = 0;
    const sent = [];
    const vtolTask = cutLoose(page, 'function vtolTask(fn) {', { t, vtolSwitchIo, fcIo: {}, manualMode: { without: (fn) => fn() }, MSPCodes, holdSaves: () => { sent.push('hold'); }, releaseSaves: () => { released++; },
        mspCall: async (code, data, ownSave) => { sent.push([code, ownSave]); fc.saves += code === MSPCodes.MSP_EEPROM_WRITE; return {}; }, withPollPaused: (fn) => fn(), mixerIo, writeMotorRule: null });
    await assert.rejects(vtolTask((io) => io.save()), /servoWizardArmed/);
    assert.equal(fc.saves, 0);
    fc.armed = false;
    assert.equal(released, 0);
    await vtolTask((io) => io.save());
    assert.deepEqual([fc.saves, released], [1, 1]);
    // its own profile changes save too: they pass while all other saves are held back (js/serial_queue.js)
    sent.length = 0;
    await vtolTask(async (io) => { await io.selectProfile(1); await io.selectControlProfile(1); });
    assert.deepEqual(sent, [[MSPCodes.MSP2_INAV_SELECT_MIXER_PROFILE, true], [MSPCodes.MSP_SELECT_SETTING, true]]);
    // the new platform type with the old motor rules must not be saved either
    sent.length = 0;
    await vtolTask((io) => io.setSetting('platform_type', 1));
    assert.deepEqual(sent, ['hold', 'platform_type']);
    // given back to the others only once everything is written or as before
    released = 0;
    for (const [e, times] of [[{ restoreFailed: true }, 0], [{}, 0], [{ restored: true }, 1]]) {
        await assert.rejects(vtolTask(async () => { throw Object.assign(new Error('x'), e); }));
        assert.equal(released, times, JSON.stringify(e));
    }
});

// The test above hands releaseSaves() in, so it does not see a missing import
test('whoever uses js/heldSaves.js imports what it uses', () => {
    const files = ['js', 'tabs'].flatMap((dir) => readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((name) => name.endsWith('.js') && name !== 'heldSaves.js').map((name) => `${dir}/${name}`));
    let uses = 0;
    for (const file of files) {
        const source = read(file).replace(/\/\/.*$/gm, '');
        const imported = /^import \{([^}]*)\} from '[^']*\/heldSaves';$/m.exec(source)?.[1] ?? '';
        for (const [name] of source.matchAll(/\b(holdSaves|releaseSaves|mustWaitForSaves|checkHeldSaves)(?=\()/g)) {
            uses++;
            assert.match(imported, new RegExp(`\\b${name}\\b`), `${file} imports ${name}`);
        }
    }
    assert.ok(uses > 5);
});

test('"Identify again" while armed: refused before a servo is written, the page and its pose stay', async () => {
    const log = [];
    const fc = { armed: true };
    const actions = cutLoose(page, 'const VTOL_ACTIONS = ', { t, fcIo: { isArmed: async () => fc.armed },
        restoreServos: async () => log.push('restore'), identifyAgain: async () => log.push('identify') }, '\n};');
    await assert.rejects(actions.redo(), /servoWizardArmed/);
    assert.deepEqual(log, []);
    fc.armed = false;
    await actions.redo();
    assert.deepEqual(log, ['restore', 'identify']);
});

test('a task that switches profiles: no status poll from its start to its last read, with its own status reads and inside a longer pause', async () => {
    const POLL = 'global_data_refresh';
    const paused = () => interval.list().find((i) => i.name === POLL).paused;
    const seen = [];
    const see = (what) => async () => { seen.push([what, paused()]); };
    const W = { pollHolds: 0, pollPaused: false };
    const withPollPaused = cut(wizard, 'async function withPollPaused(fn) {', { W, interval, pollRun: { fired: -1, at: 0 } });
    // the status read as the page does it (fcIo.isArmed)
    const status = (what) => () => withPollPaused(see(what));
    const vtolTask = cutLoose(page, 'function vtolTask(fn) {', { t, withPollPaused, fcIo: {}, manualMode: { without: (fn) => fn() }, mixerIo: () => ({}), writeMotorRule: null, MSPCodes, releaseSaves: () => {},
        mspCall: (code) => see(code === MSPCodes.MSP_EEPROM_WRITE ? 'save' : 'select')(), vtolSwitchIo: { isArmed: status('armed'), readProfiles: status('profiles') } });
    const task = async (io) => {
        await io.isArmed();
        await io.selectProfile(1);
        await io.save();
    };
    const all = ['armed', 'select', 'armed', 'save', 'profiles'].map((what) => [what, true]);
    interval.add(POLL, () => {}, 1e6);
    try {
        await vtolTask(task);
        assert.deepEqual(seen, all);
        assert.equal(paused(), false);
        await assert.rejects(vtolTask(async () => { throw new Error('No answer'); }), /No answer/);
        assert.equal(paused(), false);
        seen.length = 0;
        await withPollPaused(async () => {
            await vtolTask(task);
            await see('after')();
        });
        assert.deepEqual(seen, [...all, ['after', true]]);
        assert.equal(paused(), false);
    } finally {
        interval.remove(POLL);
    }
});

test('the next run plans from the servo rules of the airplane profile: positions of the Throws Wizard are kept', () => {
    const wizard = read('tabs/servoWizard.js');
    const seen = [];
    const run = (backup, vtol) => cutLoose(wizard, 'function planFinal() {', { W: { backup: { servoConfig: [], logicConditions: [], ...backup }, assignment: [], gen: { servoCount: 0 }, lcTouched: [], vtol: {} },
        savedEntry: () => null, FC: { SERVO_RULES: { getServoRulesCount: () => 72 } }, runGen: () => ({ surfaces: [] }), endStopServos: () => [], FIRST_SERVO: 1, logicBeforeRun: () => [], readLogicConditionsPlain: () => [], logicRestoreWrites: () => [],
        planLogic: () => ({ conditions: [], clears: [], all: [], ruleConditions: {} }), isVtol: () => vtol,
        vtolMixers: (rg, a, opts) => { seen.push(opts.rules); return [{}, {}]; }, buildMixer: (rg, a, opts) => { seen.push(opts.rules); return {}; } })();
    run({ profiles: [{ servoRules: ['airplane'] }, { servoRules: ['hover'] }] }, true);
    run({ servoRules: ['plain'] }, false);
    assert.deepEqual(seen, [['airplane'], ['plain']]);
});

test('help texts of the VTOL and motor pages: in English and German, and used where they belong', () => {
    const texts = Object.fromEntries(['en', 'de'].map((l) => [l, JSON.parse(read(`locale/${l}/messages.json`))]));
    const used = { servoWizardVtolTailHelp: 'tabs/servoWizardVtol.js', servoWizardVtolSafetyTiltHelp: 'tabs/servoWizardVtol.js',
        servoWizardMotorsKeepHelp: 'tabs/servoWizardMotors.js', servoWizardMotorsCancelHelp: 'tabs/servoWizardMotors.js' };
    for (const [key, file] of Object.entries(used)) {
        for (const l of ['en', 'de']) assert.ok(texts[l][key]?.message, `${l} ${key}`);
        assert.ok(read(file).includes(`t('${key}')`), `${file} ${key}`);
    }
});

test('"Continue" after a stop: a VTOL gets its servo configs back, its backup has no servo rules of its own', async () => {
    const log = [];
    const restoreRunRam = cutLoose(wizard, 'async function restoreRunRam() {', { isVtol: () => true, restoreServos: async () => log.push('servos'),
        W: { backup: { servoConfig: [], profiles: [{ servoRules: [] }, { servoRules: [] }] }, lcTouched: [] } });
    await restoreRunRam();
    assert.deepEqual(log, ['servos']);
});

test('armed: "Abort and restore" and leaving let the servos go and write nothing else', async () => {
    const config = (middle) => ({ min: 1000, max: 2000, middle, rate: 100 });
    // before the run; the wizard changed servo 0 since, servo 1 is held, servo 2 posed
    const before = [config(1500), config(1510), config(1520)];
    for (const way of ['abort']) { // LEAVE-AFTER-2862
        const fc = { servo: [config(1600), ...structuredClone(before.slice(1))], armed: false, written: [] };
        const log = [];
        const fcIo = { isArmed: async () => fc.armed, readServoConfig: async () => structuredClone(fc.servo), readOutputs: async () => [1500, 1510, 1520],
            writeServoConfig: async (i, { index, ...c }) => { fc.written.push(i); fc.servo[i] = c; } };
        const sleep = async () => {};
        const holder = new ServoHolder(fcIo, { sleep });
        const pose = new ControlPose(fcIo, [{ index: 2, ...before[2] }], { sleep });
        const W = { page: 'control', ramDirty: true, session: null, pose, provisionalSaved: true, safety: {}, backup: { servoConfig: before }, vtol: { holder } };
        const env = { W, t, plain: t, fcIo, sameConfig, leavePlan, isVtol: () => true, stopWatchdog: () => {}, startWatchdog: () => log.push('watchdog'), saveRun: () => log.push('run kept'), clearRun: () => log.push('run gone'), logError: () => {},
            abortAsks: () => null, GUI: { log: () => {} }, endRun: () => log.push('run gone'), hideView: () => {}, rebootFc: () => log.push('reboot'), restoreVtol: () => {}, vtolTask: async () => log.push('mixer back') };
        for (const name of ['writeServoConfigs', 'endSession', 'releasePose', 'freeServosDisarmed', 'restoreBackupToFc']) env[name] = cutLoose(wizard, `async function ${name}(`, env);
        env.leaveState = cutLoose(wizard, 'function leaveState(', env);
        env.restoreServos = cutLoose(page, 'async function restoreServos(', env);
        env.undoRun = cutLoose(wizard, 'async function undoRun(', env);
        // the button "Back to the mixer", and what it runs
        const leave = way === 'abort' ? cutLoose(page, 'async function abort(', env) : cutLoose(wizard.replace('leave: async', 'const leave = async'), 'const leave = async', env, '\n    }');

        assert.equal(await holder.hold([{ index: 1, us: 1530 }], before), 'held');
        await pose.show({ rules: [], servos: [] }, {});
        assert.deepEqual([holder.held, pose.posed, fc.servo[1].rate, fc.servo[2].rate], [true, true, 0, 0]);
        Object.assign(fc, { armed: true, written: [] });
        await assert.rejects(leave(), { message: 'servoWizardArmed' }, way);
        assert.deepEqual([holder.held, pose.posed, fc.servo.slice(1)], [false, false, before.slice(1)], 'they follow the sticks again');
        assert.deepEqual([fc.written.includes(0), fc.servo[0].middle, W.ramDirty], [false, 1600, true], 'nothing else is written');
        assert.deepEqual([W.page, log], way === 'abort' ? ['interrupted', ['run kept']] : ['control', ['watchdog']], 'a page that stays has its watchdog again');

        fc.armed = false;
        await leave();
        assert.deepEqual([fc.servo, W.ramDirty], [before, false], 'disarmed it goes on');
    }
});

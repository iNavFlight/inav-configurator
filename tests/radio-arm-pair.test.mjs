/**
 * ARM on the push buttons SA + SG of the GX12 presets (js/radioSetup/edgetxBasics.js "ARM on a pair
 * of push buttons", presets.js ARM_PAIRS). Expected values by hand:
 *   - the timing from the simulation of tests/helpers/basics.mjs (written from EdgeTX v2.12.6 switches.cpp, not from the
 *     generator): 10 ms passes, STICKY memories change only in the 100 ms tick, power on with every memory 0;
 *   - CH5 = 1024 armed, -1024 disarmed (MAX -100 %, MAX REPL +100 % on "armed");
 *   - the logical switches of the lock written from the design in edgetxBasics.js, numbers counted by hand.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, BOX, PRESETS, generatePresetModel, ARM_PAIRS, applyPresetChanges, PROFILES, PRESET_DEFS, PRESET_STAGE } from '../js/radioSetup/index.js';
import { createEvaluator } from '../js/radioSetup/edgetxEval.js';
import { parseEdgetxYaml } from '../js/radioSetup/edgetxRead.js';
import { presetModel, assignmentModel } from '../js/radioWizardKnobs.js';
import { normalizeWizardSetup, isEditableCell } from '../js/radioWizardPanel.js';
import { presetShownOverrides } from '../js/radioWizardPreset.js';
import { loadRadioModel } from '../js/radioWizardLoad.js';
import { buildAvatarModel } from '../js/radioAvatar.js';
import { renderAvatarSvg } from '../js/radioAvatarSvg.js';
import { chainLines } from '../js/radioWizardPreset.js';
import { simulate } from './helpers/basics.mjs';

const ARMING = { airplane: true, motorStop: true, autoArm: false };
const gen = (preset, extra = {}) => generatePresetModel({ template: TEMPLATES.gx12, preset, arming: ARMING, ...extra });
const ARMED = 1024;
const OFF = -1024;

// --- the toggle in time ----------------------------------------------------------------------------------------------
// env: throttle down, the 3-position switches at Mid (no tuning mode on SC in Maiden & Tuning), the buttons released
const REST = { switches: { SB: 'mid', SC: 'mid', SE: 'mid', SF: 'mid' }, Thr: -100 };
const press = (env, ...buttons) => ({ ...env, switches: { ...env.switches, ...Object.fromEntries(buttons.map((b) => [b, 'down'])) } });
const BOTH = (env) => press(env, 'SA', 'SG');
const UP = { ...REST, Thr: 0 };

// Runs [env, passes] steps; returns the CH5 value of every pass
function run(sim, steps) {
    const ch5 = [];
    for (const [env, n] of steps) for (let i = 0; i < n; i++) ch5.push(sim.step(env).ch5);
    return ch5;
}
const last = (list) => list[list.length - 1];
const everArmed = (list) => list.includes(ARMED);
// The number of times CH5 changes between disarmed and armed
const flips = (list) => list.filter((v, i) => i > 0 && v !== list[i - 1]).length;

// The checks of the ARM pair, each a function of a model text; returns the names of the failed ones (the mutation probes
// below need them as a list)
const CHECKS = {
    'starts disarmed': (yaml) => !everArmed(run(simulate(yaml), [[REST, 100]])),
    'held at power on: no ARM, then a new press arms': (yaml) => {
        const sim = simulate(yaml);
        const held = run(sim, [[BOTH(REST), 200]]);
        return !everArmed(held) && last(run(sim, [[REST, 20], [BOTH(REST), 20]])) === ARMED;
    },
    'both together arm, SA first': (yaml) => {
        const sim = simulate(yaml);
        return last(run(sim, [[REST, 20], [press(REST, 'SA'), 20], [BOTH(REST), 20]])) === ARMED;
    },
    'both together arm, SG first; the next press disarms, SA first': (yaml) => {
        const sim = simulate(yaml);
        const on = last(run(sim, [[REST, 20], [press(REST, 'SG'), 20], [BOTH(REST), 20], [REST, 20]]));
        const off = last(run(sim, [[press(REST, 'SA'), 20], [BOTH(REST), 20], [REST, 20]]));
        return on === ARMED && off === OFF;
    },
    'a single button does nothing': (yaml) => {
        const sim = simulate(yaml);
        const alone = run(sim, [[REST, 20], [press(REST, 'SA'), 50], [REST, 20], [press(REST, 'SG'), 50], [REST, 20],
            [press(REST, 'SA'), 20], [press(REST, 'SG'), 20], [REST, 20]]);   // one after the other, never together
        return !everArmed(alone);
    },
    'held: one toggle only, armed and disarmed': (yaml) => {
        const sim = simulate(yaml);
        const arming = run(sim, [[REST, 20], [BOTH(REST), 500], [REST, 30]]);
        const disarming = run(sim, [[BOTH(REST), 500], [REST, 30]]);
        return flips(arming) === 1 && last(arming) === ARMED && flips(disarming) === 1 && last(disarming) === OFF;
    },
    'a toggle with the throttle up does not wait for the throttle': (yaml) => {
        const sim = simulate(yaml);
        const up = run(sim, [[REST, 20], [UP, 20], [BOTH(UP), 30], [UP, 30], [REST, 300]]);
        // the same with the pair held while the throttle comes down
        const sim2 = simulate(yaml);
        const held = run(sim2, [[REST, 20], [UP, 20], [BOTH(UP), 30], [BOTH(REST), 200], [REST, 100]]);
        // positive control: a press now arms
        return !everArmed(up) && !everArmed(held) && last(run(sim, [[BOTH(REST), 20]])) === ARMED;
    },
    'arms within one tick of the press': (yaml) => {
        const sim = simulate(yaml);
        run(sim, [[REST, 20]]);
        const ch5 = run(sim, [[BOTH(REST), 12]]);
        return ch5.indexOf(ARMED) >= 0 && ch5.indexOf(ARMED) <= 10;
    },
    'disarm in flight with the pair, the throttle up': (yaml) => {
        const sim = simulate(yaml);
        const flight = run(sim, [[REST, 20], [BOTH(REST), 20], [REST, 10], [UP, 300]]);
        const disarm = run(sim, [[BOTH(UP), 12]]);
        return last(flight) === ARMED && disarm.indexOf(OFF) >= 0 && disarm.indexOf(OFF) <= 10 && last(run(sim, [[UP, 100]])) === OFF;
    },
    're-arm window: a new press within 5 s arms with the throttle up, after it not': (yaml) => {
        const flown = () => {
            const sim = simulate(yaml);
            run(sim, [[REST, 20], [BOTH(REST), 20], [REST, 10], [UP, 300], [BOTH(UP), 20]]);
            return sim;
        };
        const within = last(run(flown(), [[UP, 200], [BOTH(UP), 20], [UP, 10]]));
        const after = run(flown(), [[UP, 600], [BOTH(UP), 20], [UP, 100]]);
        return within === ARMED && !everArmed(after);
    },
};
const failed = (yaml) => Object.entries(CHECKS).filter(([, check]) => !check(yaml)).map(([name]) => name);

describe('GX12 presets: ARM on SA + SG pressed together', () => {
    for (const preset of PRESETS) {
        test(`${preset}: every check of the simulation`, () => assert.deepEqual(failed(gen(preset).yaml), []));
    }

    test('Maiden & Tuning: no arming while a tuning mode is on (SC Down AUTO TUNE, SF Down AUTO LEVEL TRIM)', () => {
        const yaml = gen('maidenTuning').yaml;
        for (const sc of ['SC', 'SF']) {
            const tune = { ...REST, switches: { ...REST.switches, [sc]: 'down' } };
            const sim = simulate(yaml);
            assert.equal(everArmed(run(sim, [[tune, 30], [BOTH(tune), 30], [tune, 30]])), false, sc);
            // released, back to Mid: the next press arms
            assert.equal(last(run(sim, [[REST, 30], [BOTH(REST), 20]])), ARMED, sc);
        }
    });

    test('an unexpected shutdown in flight: the restored memory keeps it armed (as with the switch)', () => {
        // armed = L14 (flightNav, counted below); flying = L17
        const sim = simulate(gen('flightNav').yaml, { restore: [14, 17] });
        assert.equal(last(run(sim, [[UP, 50]])), ARMED);
        assert.equal(last(run(sim, [[BOTH(UP), 20], [UP, 10]])), OFF);
    });

    // Mutation probes: the generated file changed in one place; the checks above must find each change
    const MUTANTS = {
        // the toggle reset by releasing the pair instead of the next press: holding works, but it disarms on release
        'armed reset on release': ['"L13,L9"', '"L13,!L9"', ['held: one toggle only, armed and disarmed']],
        // primed without "pair released": a press held at power on, or held while the throttle comes down, arms
        'ready without !both': ['def: "!L9,L8"\r\n   10:', 'def: "L8,L8"\r\n   10:', ['held at power on: no ARM, then a new press arms', 'a toggle with the throttle up does not wait for the throttle']],
        // the start state 1: set by "pair released" at the first tick
        'armed at power on': ['"L13,L9"', '"!L9,L9"', ['starts disarmed']],
        // the sources swapped: set by any press, the lock bypassed
        'toggle sources swapped': ['"L13,L9"', '"L9,L13"', ['a toggle with the throttle up does not wait for the throttle']],
        // one button for the pair
        'one button': ['"SA2,SG2"', '"SA2,SA2"', ['a single button does nothing']],
        // CH5 without the lock: the pair itself on CH5
        'CH5 on the pair, not the toggle': ['   swtch: "L14"\r\n', '   swtch: "L9"\r\n', ['held: one toggle only, armed and disarmed']],
    };
    for (const [name, [from, to, want]] of Object.entries(MUTANTS)) {
        test(`mutation probe: ${name}`, () => {
            const yaml = gen('flightNav').yaml;
            assert.equal(yaml.split(from).length, 2, `${from} stands exactly once`);
            const mutant = yaml.replace(from, to);
            const found = failed(mutant);
            want.forEach((check) => assert.ok(found.includes(check), `${name}: ${check} must fail, failed: ${JSON.stringify(found)}`));
        });
    }
});

// --- the files by hand -----------------------------------------------------------------------------------------------
const block = (yaml, key) => yaml.split(`${key}:\r\n`)[1].split(/\r\n(?=\S)/)[0];
const lsOf = (yaml, from, to) => {
    const lines = block(yaml, 'logicalSw').split('\r\n');
    const start = lines.indexOf(`   ${from}:`);
    const end = lines.indexOf(`   ${to + 1}:`);
    return lines.slice(start, end < 0 ? undefined : end);
};
const ls = (i, func, def, duration) => [`   ${i}:`, `      func: ${func}`, `      def: "${def}"`, ...(duration ? [`      duration: ${duration}`] : [])];

describe('GX12 preset files: the lock by hand', () => {
    test('Flight & Navigation: L8-L23 (7 logical switches before: MULTI FUNCTION 3, the slider S1 4)', () => {
        const yaml = gen('flightNav').yaml;
        assert.deepEqual(lsOf(yaml, 7, 22), [
            ...ls(7, 'FUNC_VNEG', 'Thr,-98'),          // L8  throttle down
            ...ls(8, 'FUNC_AND', 'SA2,SG2'),           // L9  both pressed
            ...ls(9, 'FUNC_AND', '!L9,L8'),            // L10 ready: released, throttle down (no tuning modes here)
            ...ls(10, 'FUNC_STICKY', 'L10,!L8'),       // L11 primed, reset by throttle up
            ...ls(11, 'FUNC_OR', 'L11,L20'),           // L12 primed or the re-arm window
            ...ls(12, 'FUNC_AND', 'L9,L12'),           // L13 go
            ...ls(13, 'FUNC_STICKY', 'L13,L9'),        // L14 armed: set by go, reset by the next press
            ...ls(14, 'FUNC_VPOS', 'Thr,-80'),         // L15 throttle above 10 %
            ...ls(15, 'FUNC_AND', 'L14,L15'),          // L16
            ...ls(16, 'FUNC_STICKY', 'L16,!L14'),      // L17 flying -> timer
            ...ls(17, 'FUNC_AND', 'L17,!L14', 50),     // L18 fell, held 5 s
            ...ls(18, 'FUNC_AND', '!L9,L18'),          // L19 quick: pair released inside the window
            ...ls(19, 'FUNC_STICKY', 'L19,!L18'),      // L20 rescue
            // MANUAL window CH6 900-1150 us: (1150 - 1500) / 5.12 = -68.4 -> -68; RTH 1875: 73.2 -> 73
            ...ls(20, 'FUNC_VNEG', 'ch(5),-68'),
            ...ls(21, 'FUNC_VPOS', 'ch(5),73'),
            ...ls(22, 'FUNC_OR', '!L21,L22'),
        ]);
        // CH5: disarm value, ARM only on "armed"; no switch source, no block line
        const ch5 = block(yaml, 'mixData').split(/\r\n(?= -)/).filter((m) => / {3}destCh: 4$/m.test(m));
        assert.deepEqual(ch5, [
            ' -\r\n   destCh: 4\r\n   srcRaw: "MAX"\r\n   weight: -100',
            ' -\r\n   destCh: 4\r\n   srcRaw: "MAX"\r\n   mltpx: REPL\r\n   weight: 100\r\n   swtch: "L14"',
        ]);
        assert.equal(block(yaml, 'timers'), '   0:\r\n      swtch: "L17"\r\n      mode: ON\r\n      name: "Flt"');
        // the warnings: RTH Mid only; SF is free, SA / SG are buttons
        assert.equal(block(yaml, 'switchWarning'), '   SE:\r\n      pos: mid');
        // MULTI FUNCTION while armed: SH pressed AND L14; MISSION CHANGE on SD
        assert.deepEqual(lsOf(yaml, 0, 2), [...ls(0, 'FUNC_AND', 'SH2,L14'), ...ls(1, 'FUNC_AND', 'L1,SD2'), ...ls(2, 'FUNC_AND', 'L1,SC0')]);
        assert.doesNotMatch(yaml, /"!?SF[0-2]"|srcRaw: "SF"/);
    });

    test('Maiden & Tuning: L12-L31 (11 before: the slider 4, the tuning parameter 5, Adj V 2), the tuning window in it', () => {
        const yaml = gen('maidenTuning').yaml;
        assert.deepEqual(lsOf(yaml, 11, 30), [
            ...ls(11, 'FUNC_VNEG', 'Thr,-98'),         // L12 throttle down
            // TUNE CH7: AUTO LEVEL TRIM 900-1250 -> (1250 - 1500) / 5.12 = -48.8 -> -49; AUTO TUNE from 1750 -> 49
            ...ls(12, 'FUNC_VNEG', 'ch(6),-49'),       // L13
            ...ls(13, 'FUNC_VPOS', 'ch(6),49'),        // L14
            ...ls(14, 'FUNC_OR', 'L13,L14'),           // L15 tune
            ...ls(15, 'FUNC_AND', 'L12,!L15'),         // L16 ok
            ...ls(16, 'FUNC_AND', 'SA2,SG2'),          // L17 both
            ...ls(17, 'FUNC_AND', '!L17,L16'),         // L18 ready
            ...ls(18, 'FUNC_STICKY', 'L18,!L16'),      // L19 primed
            ...ls(19, 'FUNC_OR', 'L19,L28'),           // L20
            ...ls(20, 'FUNC_AND', 'L17,L20'),          // L21 go
            ...ls(21, 'FUNC_STICKY', 'L21,L17'),       // L22 armed
            ...ls(22, 'FUNC_VPOS', 'Thr,-80'),         // L23
            ...ls(23, 'FUNC_AND', 'L22,L23'),          // L24
            ...ls(24, 'FUNC_STICKY', 'L24,!L22'),      // L25 flying
            ...ls(25, 'FUNC_AND', 'L25,!L22', 50),     // L26 fell
            ...ls(26, 'FUNC_AND', '!L17,L26'),         // L27 quick
            ...ls(27, 'FUNC_STICKY', 'L27,!L26'),      // L28 rescue
            ...ls(28, 'FUNC_VNEG', 'ch(5),-68'),       // L29 MANUAL window
            ...ls(29, 'FUNC_VPOS', 'ch(5),73'),        // L30 RTH window
            ...ls(30, 'FUNC_OR', '!L29,L30'),          // L31
        ]);
        const ch5 = block(yaml, 'mixData').split(/\r\n(?= -)/).filter((m) => / {3}destCh: 4$/m.test(m));
        assert.deepEqual(ch5, [
            ' -\r\n   destCh: 4\r\n   srcRaw: "MAX"\r\n   weight: -100',
            ' -\r\n   destCh: 4\r\n   srcRaw: "MAX"\r\n   mltpx: REPL\r\n   weight: 100\r\n   swtch: "L22"',
        ]);
        assert.equal(block(yaml, 'timers'), '   0:\r\n      swtch: "L25"\r\n      mode: ON\r\n      name: "Flt"');
        assert.equal(block(yaml, 'switchWarning'), '   SC:\r\n      pos: mid\r\n   SE:\r\n      pos: mid\r\n   SF:\r\n      pos: mid');
        // SF only in the line of AUTO LEVEL TRIM (Down) on CH7
        assert.deepEqual(yaml.match(/"!?SF[0-2]"|srcRaw: "SF"/g), ['"SF2"']);
    });

    test('only the GX12: TX15 and T15 keep their ARM switch', () => {
        assert.deepEqual(ARM_PAIRS, { gx12: ['SA', 'SG'] });
        // channel count unchanged: Maiden & Tuning 6, Flight & Navigation 4 (as IFWG Pro / Std)
        assert.deepEqual(PRESETS.map((p) => gen(p).channels.length), [6, 4]);
        assert.deepEqual(gen('flightNav').channels[0], { channel: 5, name: 'ARM', role: 'ARM', ...gen('flightNav').channels[0], pair: ['SA', 'SG'] });
    });
});

// --- the core rule: ARM on a single button stays forbidden ------------------------------------------------------------
describe('ARM only on the pair', () => {
    test('a mode on a released position of SA or SG of a GX12 preset does not fit (ARM_PAIR); ARM left on one button is on its way (ARM_COUNT), nothing goes out', () => {
        for (const preset of PRESETS) {
            // released positions: the pair stays, the mode would follow the lock (ARM_PAIR, the pilot may go on as Custom)
            for (const [sw, mode] of [['SA', BOX.BEEPER], ['SG', BOX.ARM]]) {
                const r = gen(preset, { changes: { [sw]: { 0: mode } } });
                assert.deepEqual(r.findings.filter((f) => f.level === 'error').map((f) => [f.code, f.text]),
                    [['PRESET_EDIT', `${sw} Released: SA + SG arm and disarm together and carry no other mode`]], `${preset} ${sw}0`);
                assert.equal(r.yaml, null, `${preset} ${sw}0`);
            }
            // a pressed position without ARM (the core is no lock): ARM is left on ONE push button of the pair, as while the
            // pilot moves it elsewhere cell by cell: the error stands and there is no model
            for (const sw of ['SA', 'SG']) {
                const r = gen(preset, { changes: { [sw]: { 1: BOX.BEEPER } } });
                assert.ok(r.findings.some((f) => f.level === 'error' && f.code === 'ARM_COUNT'), `${preset} ${sw}1`);
                assert.equal(r.yaml, null, `${preset} ${sw}1`);
            }
        }
        const { findings } = applyPresetChanges({ template: TEMPLATES.gx12, profile: PROFILES.gx12, stage: PRESET_STAGE.flightNav, channelDefs: PRESET_DEFS.gx12.flightNav, changes: { SG: { 0: BOX.BEEPER } } });
        assert.deepEqual(findings.map((f) => [f.code, f.i18n && f.i18n.key, f.i18n && f.i18n.params]), [['PRESET_EDIT', 'auxiliaryRadioWizardPresetEdit_ARM_PAIR', ['SG Released', 'SA + SG']]]);
    });

    test('the pair needs two different push buttons: a pair with a switch or twice the same is an error', () => {
        const defs = (pair) => ({ ...PRESET_DEFS, gx12: { ...PRESET_DEFS.gx12, flightNav: PRESET_DEFS.gx12.flightNav.map((c) => (c.role === 'ARM' ? { ...c, pair } : c)) } });
        for (const pair of [['SA', 'SA'], ['SA', 'SB'], ['SA']]) {
            const r = gen('flightNav', { definitions: defs(pair) });
            assert.ok(r.findings.some((f) => f.level === 'error' && f.code === 'ARM_PAIR'), JSON.stringify(pair));
        }
    });
});

// --- evaluation, compare, load ------------------------------------------------------------------------------------------
const TYPES = { '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' };
const radioYml = () => 'board: gx12\nswitchConfig: \n' + TEMPLATES.gx12.inventory.filter((e) => TYPES[e.type]).map((e) => `   ${e.name}:\n      type: ${TYPES[e.type]}\n`).join('');
const COMMON = { servoChannels: [], conditionChannels: [], linkChannels: 12 };
const wizard = (preset) => (transmitter) => {
    const { edgetx } = presetModel({ ...COMMON, transmitter, preset });
    return { transmitter, yaml: edgetx.yaml, ranges: edgetx.fcRanges, hasErrors: edgetx.hasErrors, channels: edgetx.channels, chain: edgetx.chain };
};
const load = (modelText, ranges) => loadRadioModel({
    modelText, radioText: radioYml(), linkChannels: 12, servoChannels: [], presets: PRESETS.map((preset) => ({ preset, wizard: wizard(preset) })),
    fc: { ranges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
});

describe('the pair in the evaluator and the loader', () => {
    test('evaluator: CH5 is fed by one control "SA+SG", Off -1024 / On 1024 at the output', () => {
        const { yaml } = gen('flightNav');
        const evaluator = createEvaluator({ model: parseEdgetxYaml(yaml), radio: parseEdgetxYaml(radioYml()), board: 'gx12' });
        const ch5 = evaluator.channel(5);
        assert.deepEqual(ch5.controls.map((c) => [c.id, c.type, c.members, c.positions.map((p) => p.label)]), [['SA+SG', 'pair', ['SA', 'SG'], ['Off', 'On']]]);
        assert.deepEqual([0, 1].map((pos) => ch5.output({ 'SA+SG': pos })), [-1024, 1024]);
    });

    test('evaluator: with SA set as a 2-position switch on the radio the pair is not read as such', () => {
        const { yaml } = gen('flightNav');
        const radio = parseEdgetxYaml(radioYml().replace('   SA:\n      type: TOGGLE', '   SA:\n      type: 2POS'));
        const evaluator = createEvaluator({ model: parseEdgetxYaml(yaml), radio, board: 'gx12' });
        assert.throws(() => evaluator.channel(5));
    });

    for (const preset of PRESETS) {
        test(`load: the ${preset} file is the preset, the view shows ARM on SA and SG with each other`, () => {
            const now = wizard(preset)('gx12');
            const result = load(now.yaml, now.ranges);
            assert.deepEqual([result.state, result.model, result.skipped], ['done', preset, []]);
            const arm = result.taken.filter((t) => t.ids.includes(BOX.ARM)).map((t) => `${t.sw} ${t.label}`).sort();
            assert.deepEqual(arm, ['SA Pressed', 'SG Pressed']);
            assert.deepEqual(result.taken.filter((t) => t.sw === 'SF' && t.ids.length).map((t) => [t.pos, t.ids]), preset === 'maidenTuning' ? [[2, [BOX.AUTO_LEVEL_TRIM]]] : []);
        });
    }
});

// --- the cards: ARM (with SG) / (with SA), the chain button ----------------------------------------------------------------
describe('the avatar of a GX12 preset', () => {
    const TEXTS = { notMixed: 'no channel', chainHint: 'on the radio', withPair: (sw) => `with ${sw}`, chainLine: (l) => `${l.key} ${l.from}-${l.to}` };
    test('SA and SG: ARM with the other one, on CH5; SH: the chain by hold time', () => {
        const { view } = presetModel({ ...COMMON, transmitter: 'gx12', preset: 'flightNav', arming: ARMING });
        const sa = view.rows.find((r) => r.sw === 'SA');
        const sg = view.rows.find((r) => r.sw === 'SG');
        // (no lock)
        assert.deepEqual([sa.channel, sa.cells[1].pair, sa.cells[1].locked, sa.cells[0].locked], [5, 'SG', false, false]);
        assert.deepEqual([sg.channel, sg.cells[1].pair], [5, 'SA']);
        const sh = view.rows.find((r) => r.sw === 'SH');
        assert.ok(sh.chain);
        // SA on the front, SG and SH on the top (drawings): both faces
        const avatar = buildAvatarModel(view, { readOnly: true });
        const svg = avatar.faces.map((face) => renderAvatarSvg(avatar, face, TEXTS)).join('');
        assert.ok(svg.includes('>ARM</tspan> (with SG)<'), 'SA card');
        assert.ok(svg.includes('>ARM</tspan> (with SA)<'), 'SG card');
        assert.ok(svg.includes('<title>SA Pressed: ARM (with SG)'), 'SA tooltip');
        chainLines(sh.chain.commands).forEach((l) => assert.ok(svg.includes(`>${l.key} ${l.from}-${l.to}</text>`), l.key));
        // Flight & Navigation: SH carries MULTI FUNCTION on CH7. Maiden & Tuning: no channel, the chain hint instead of
        // "no channel" on its card
        assert.equal(sh.channel, 7);
        const tuning = presetModel({ ...COMMON, transmitter: 'gx12', preset: 'maidenTuning', arming: ARMING }).view;
        assert.equal(tuning.rows.find((r) => r.sw === 'SH').channel, null);
        const top = buildAvatarModel(tuning, { readOnly: true });
        const live = top.faces.map((face) => renderAvatarSvg(top, face, TEXTS)).join('').match(/<text class="radio-avatar-live" data-sw="SH"[^>]*>([^<]*)</);
        assert.equal(live[1], 'on the radio');
        // a free switch without a chain keeps "no channel" (SD in Maiden & Tuning)
        const sd = top.faces.map((face) => renderAvatarSvg(top, face, TEXTS)).join('').match(/<text class="radio-avatar-live" data-sw="SD"[^>]*>([^<]*)</);
        assert.equal(sd[1], 'no channel');
    });

    test('chain lines by hand: reset < 1.5 s, OSD menu 1.5-3, save 3-4.5, mission 4.5-6, then a tone', () => {
        assert.deepEqual(chainLines(true), [
            { key: 'reset', from: 0, to: 1.5 }, { key: 'osdMenu', from: 1.5, to: 3 }, { key: 'save', from: 3, to: 4.5 },
            { key: 'loadMission', from: 4.5, to: 6 }, { key: 'end', from: 6, to: null },
        ]);
        assert.deepEqual(chainLines(false), [{ key: 'reset', from: 0, to: 1.5 }]);
    });
});

// --- the GX12 core: Custom, "continue as Custom" and a new Custom model arm with the pair as well ------------
describe('the GX12 Custom model: ARM on SA + SG, SF free', () => {
    const custom = (stage, overrides = {}) => assignmentModel({ ...COMMON, transmitter: 'gx12', stage, overrides });

    for (const stage of ['none', 'proving', 'mission']) {
        test(`stage ${stage}: every check of the simulation, as with the presets`, () => {
            const { view, edgetx } = custom(stage);
            assert.deepEqual([view.hasErrors, edgetx.ok], [false, true]);
            assert.deepEqual(failed(edgetx.yaml), []);
            // CH5 = the lock alone, SF in no logical switch; it feeds a channel only in the stage with AUTO LEVEL TRIM on it
            assert.doesNotMatch(edgetx.yaml, /"!?SF[0-2]"/);
            assert.equal(edgetx.yaml.includes('srcRaw: "SF"'), stage === 'proving');
            assert.deepEqual(view.fcRanges.filter((r) => r.id === BOX.ARM), [{ id: BOX.ARM, auxChannelIndex: 0, range: { start: 1500, end: 2100 } }]);
        });
    }

    test('a new Custom model (no store) and an empty one arm with the pair', () => {
        const fresh = normalizeWizardSetup(undefined).overrides.gx12;
        assert.deepEqual(fresh, {});
        const { view } = custom(undefined, fresh);
        // (locked false: the core is only filled in)
        assert.deepEqual(['SA', 'SG'].map((sw) => view.rows.find((r) => r.sw === sw)).map((r) => [r.channel, r.cells[1].value, r.cells[1].locked, r.cells[1].pair]),
            [[5, String(BOX.ARM), false, 'SG'], [5, String(BOX.ARM), false, 'SA']]);
    });

    test('SF: all three positions editable; SA and SG too (no lock, checks instead)', () => {
        assert.deepEqual([0, 1, 2].map((pos) => isEditableCell(TEMPLATES.gx12, PROFILES.gx12, 'SF', pos)), [true, true, true]);
        ['SA', 'SG'].forEach((sw) => assert.deepEqual([0, 1].map((pos) => isEditableCell(TEMPLATES.gx12, PROFILES.gx12, sw, pos)), [true, true], sw));
        // three modes on SF: three ranges on its own channel (CH8, behind the core), no error
        const { view } = custom('none', { SF: { 0: BOX.BEEPER, 1: BOX.NAV_ALTHOLD, 2: BOX.TURN_ASSIST } });
        assert.equal(view.hasErrors, false);
        assert.deepEqual(view.fcRanges.filter((r) => r.auxChannelIndex === 3).map((r) => [r.id, r.range.start, r.range.end]),
            [[BOX.BEEPER, 900, 1250], [BOX.NAV_ALTHOLD, 1250, 1750], [BOX.TURN_ASSIST, 1750, 2100]]);
    });

    test('an old store with modes on SF and on SA (the free button before): kept, the checks flag the pair', () => {
        const stored = { overrides: { gx12: { SF: { 0: BOX.BEEPER, 2: BOX.NAV_ALTHOLD }, SA: { 1: BOX.BEEPER }, SG: { 0: BOX.BEEPER } } } };
        const overrides = normalizeWizardSetup(stored).overrides.gx12;
        assert.deepEqual(overrides, { SF: { 0: BOX.BEEPER, 2: BOX.NAV_ALTHOLD }, SA: { 1: BOX.BEEPER }, SG: { 0: BOX.BEEPER } });
        // SA Pressed BEEPER: ARM is left on SG alone, a push button: an error, nothing goes out
        const { view, edgetx } = custom(undefined, overrides);
        assert.ok(view.findings.some((f) => f.level === 'error' && f.code === 'ARM_NOT_LATCHING'));
        assert.equal(edgetx.ok, false);
        // without the SA / SG cells: as before, no error
        assert.equal(custom(undefined, { SF: overrides.SF }).view.hasErrors, false);
    });

    test('a pair cell changed by any other caller is an error (ARM_PAIR), not a mode on the lock\'s channel', () => {
        // released: a mode next to the pair (ARM_PAIR); pressed: ARM left on one push button (ARM_NOT_LATCHING)
        for (const [sw, pos, code] of [['SA', 0, 'ARM_PAIR'], ['SG', 0, 'ARM_PAIR'], ['SA', 1, 'ARM_NOT_LATCHING'], ['SG', 1, 'ARM_NOT_LATCHING']]) {
            const { view, edgetx } = custom('none', { [sw]: { [pos]: BOX.BEEPER } });
            assert.ok(view.findings.some((f) => f.level === 'error' && f.code === code), `${sw}${pos}`);
            assert.equal(edgetx.ok, false, `${sw}${pos}`);
        }
    });

    test('continue as Custom takes the cells the preset shows, by hand from presets.js buttonsStyle(gx12, SC, SH, SD)', () => {
        // Flight & Navigation: SC Up / Mid / Down CRUISE / POSHOLD / WP, SE Up NAV LAUNCH, SD Pressed MISSION CHANGE, SH
        // Pressed MULTI FUNCTION (the chain button); not the OSD of stage mission on GR1 (the OSD runs on S1 there)
        assert.deepEqual(presetShownOverrides('gx12', 'flightNav'), {
            SC: { 0: BOX.NAV_CRUISE, 1: BOX.NAV_POSHOLD, 2: BOX.NAV_WP }, SE: { 0: BOX.NAV_LAUNCH }, SD: { 1: BOX.MISSION_CHANGE }, SH: { 1: BOX.MULTI_FUNCTION },
        });
        // Maiden & Tuning: SE Up NAV LAUNCH, SC Up AUTO LEVEL TRIM, Down AUTO TUNE
        assert.deepEqual(presetShownOverrides('gx12', 'maidenTuning'), { SE: { 0: BOX.NAV_LAUNCH }, SC: { 0: BOX.NAV_POSHOLD, 2: BOX.AUTO_TUNE }, SF: { 2: BOX.AUTO_LEVEL_TRIM } });
        // the pilot's change on top, a cleared cell stays out; a change on the pair comes along (no lock),
        // the Custom model then flags it (ARM_PAIR)
        assert.deepEqual(presetShownOverrides('gx12', 'maidenTuning', { SF: { 1: BOX.BEEPER }, SC: { 2: null }, SA: { 0: BOX.BEEPER } }),
            { SE: { 0: BOX.NAV_LAUNCH }, SC: { 0: BOX.NAV_POSHOLD }, SF: { 1: BOX.BEEPER, 2: BOX.AUTO_LEVEL_TRIM }, SA: { 0: BOX.BEEPER } });
        assert.ok(custom(undefined, presetShownOverrides('gx12', 'maidenTuning', { SA: { 0: BOX.BEEPER } })).view.findings.some((f) => f.code === 'ARM_PAIR'));
        // the Custom model of it arms with the pair, like the preset
        const { view, edgetx } = custom(undefined, presetShownOverrides('gx12', 'flightNav'));
        assert.deepEqual([view.hasErrors, failed(edgetx.yaml)], [false, []]);
    });
});

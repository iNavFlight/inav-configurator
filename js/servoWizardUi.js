'use strict';

/*
 * Servo wizard page (tabs/servoWizard.js): pure helpers without DOM or FC
 * access, so the page logic can be tested on its own.
 *
 * CLI lines use the formats the INAV CLI prints and parses
 * (inav maintenance-10.x, src/main/fc/cli.c):
 *   smix <rule> <servo> <input> <rate> <speed> <condition>   printServoMix, cliServoMix
 *   smix reset                                                rules of the current mixer profile
 *   servo <servo> <min> <max> <middle> <rate>                 printServo, cliServo
 *   logic <i> <enabled> <activator> <op> <aType> <aValue> <bType> <bValue> <flags>
 *   set <name> = <value>                                      cliSet
 */

import { closePlan, usedRules } from './servoWizardSession.js';
import { normalizeBuild, buildSurfaces, PLATFORM, SW_INPUT } from './servoWizardGenerator.js';

const TAIL_ROLES = ['elevator', 'vtail'];

// The numbered boxes of the page, in order; tilt: positions of the tilt servos, only with such;
// motors: order and spin of the motors (tabs/servoWizardMotors.js), only with motors.
// Without any servo (tail sitter flown by its motors) there is nothing to identify or to check.
const STEPS = ['build', 'safety', 'identify', 'review', 'tilt', 'motors', 'control', 'apply'];

// Page -> box. The reboot page prepares the servo outputs for the safety step;
// 'interrupted' belongs to no box (all locked until the user resumes or restores).
const PAGE_STEP = {
    build: 'build',
    reboot: 'safety',
    safety: 'safety',
    identify: 'identify',
    review: 'review',
    tilt: 'tilt',
    motors: 'motors',
    control: 'control',
    apply: 'apply',
};

/*
 * State of every box for a page: 'done' (before the active box), 'active',
 * 'locked' (after it, or all boxes on an unknown / interrupted page).
 */
function stepStates(page, { tilt = false, servos = true, motors = false } = {}) {
    const steps = STEPS.filter((id) => (servos ? (tilt || id !== 'tilt') && (motors || id !== 'motors')
        : ['build', PAGE_STEP[page], ...(motors ? ['motors'] : []), 'apply'].includes(id)));
    const active = steps.indexOf(PAGE_STEP[page]);
    return steps.map((id, i) => {
        let state = 'locked';
        if (active >= 0 && i < active) state = 'done';
        if (i === active) state = 'active';
        return { id, number: i + 1, state };
    });
}

/* ---------------- CLI lines ---------------- */

// The wizard replaces the whole servo mixer of the current profile: reset, then every used
// rule (cli.c printServoMix)
function smixLines(rules) {
    return ['smix reset', ...usedRules(rules).map((r, i) =>
        `smix ${i} ${r.target} ${r.input} ${r.rate} ${r.speed || 0} ${r.condition ?? -1}`)];
}

// servos: [{ index, min, max, middle, rate }]
function servoLines(servos) {
    return (servos || []).map((s) => `servo ${s.index} ${s.min} ${s.max} ${s.middle} ${s.rate}`);
}

// conditions: [{ index, enabled, activatorId, operation, operandAType, operandAValue, operandBType, operandBValue, flags }]
function logicLines(conditions) {
    return (conditions || []).map((c) => `logic ${c.index} ${c.enabled ? 1 : 0} ${c.activatorId} ${c.operation} `
        + `${c.operandAType} ${c.operandAValue} ${c.operandBType} ${c.operandBValue} ${c.flags || 0}`);
}

/*
 * Motor rules the wizard writes (cli.c printMotorMix: "mmix <i> <throttle> <roll> <pitch> <yaw>",
 * ftoa with 3 decimals). rules: [{ index?, throttle, roll, pitch, yaw }]; a slot with throttle 0
 * is unused (the motor list ends there, mixer.c computeMotorCount).
 */
function mmixLines(rules) {
    const f = (v) => (+v || 0).toFixed(3);
    return (rules || []).map((r, i) => `mmix ${r.index ?? i} ${f(r.throttle)} ${f(r.roll)} ${f(r.pitch)} ${f(r.yaw)}`);
}

/*
 * Answers to "which way did it move" per surface: [value, i18n key], value in the generator's
 * convention. One servo for both ailerons (side null): +1 = right trailing edge up, left down.
 */
const DIRECTIONS = {
    flap: [[1, 'servoWizardDirUp'], [-1, 'servoWizardDirDown']],
    flapPair: [[1, 'servoWizardDirRightUp'], [-1, 'servoWizardDirRightDown']],
    side: [[1, 'servoWizardDirRight'], [-1, 'servoWizardDirLeft']],
    ext: [[1, 'servoWizardDirOut'], [-1, 'servoWizardDirIn']],
    tilt: [[1, 'servoWizardDirUp'], [-1, 'servoWizardDirDown']],
    pan: [[1, 'servoWizardDirRight'], [-1, 'servoWizardDirLeft']],
    roll: [[1, 'servoWizardDirRight'], [-1, 'servoWizardDirLeft']],
    motorTilt: [[1, 'servoWizardDirThrustForward'], [-1, 'servoWizardDirThrustUp']],
    free: [[1, 'servoWizardDirFollows'], [-1, 'servoWizardDirReversed']],
};

function directionsFor(s) {
    if (s.kind === 'flap' && s.both) return DIRECTIONS.flapPair;
    return DIRECTIONS[s.kind] || DIRECTIONS.free;
}

// Mixer config the wizard writes with MSP2_INAV_SET_MIXER (settings.yaml: model_preview_type, has_flaps)
function mixerSetLines(preset, hasFlaps) {
    return [`set model_preview_type = ${preset}`, `set has_flaps = ${hasFlaps ? 'ON' : 'OFF'}`];
}

// Both mixer profiles of a VTOL as js/vtolBuild.js vtolProfiles() gives them
function profileLines(profiles) {
    const value = (name, v) => {
        if (name === 'platform_type') return Object.keys(PLATFORM).find((key) => PLATFORM[key] === v);
        return /^(model_preview|transition_pid)_|_(ms|timer)$/.test(name) ? v : (v ? 'ON' : 'OFF');
    };
    return profiles.flatMap(({ settings, motorRules, servoRules }, i) => [`mixer_profile ${i + 1}`,
        ...Object.entries(settings).map(([name, v]) => `set ${name} = ${value(name, v)}`),
        'mmix reset', ...mmixLines(motorRules), ...smixLines(servoRules)]);
}

/*
 * Servo config while a run drives the servos (servoWizardSession): every servo
 * of the build at rate 0, the driven one with its middle moved to the drive target.
 * config: servo config by servo number [{ min, max, middle, rate }]
 * indexes: servo numbers of the build; driven: { index, us } or null
 */
function drivingServos(config, indexes, driven) {
    return indexes.filter((i) => config[i]).map((i) => ({
        index: i,
        min: config[i].min,
        max: config[i].max,
        middle: driven && driven.index === i ? driven.us : config[i].middle,
        rate: 0,
    }));
}

/* ---------------- 3D model state ---------------- */

/*
 * Servo number on every surface the user has identified, null on the others.
 * assignment: by servo position (0 = firstServo) { surface, ... } or null.
 */
function surfaceLabels(surfaces, assignment, firstServo = 1) {
    const out = {};
    surfaces.forEach((s) => { out[s.id] = null; });
    (assignment || []).forEach((a, p) => {
        if (a && a.surface in out) out[a.surface] = String(firstServo + p);
    });
    return out;
}

/*
 * Labels of the 3D model: a free channel shows the name the pilot typed, after its servo number
 * once that is known ("3: tow release"). The other surfaces are told apart by their place.
 * labels: { surfaceId: servo number text|null }; returns a copy.
 */
function withFreeNames(surfaces, labels) {
    const out = { ...labels };
    surfaces.filter((s) => s.role === 'free' && s.name).forEach((s) => {
        out[s.id] = labels[s.id] ? `${labels[s.id]}: ${s.name}` : s.name;
    });
    return out;
}

// Deflection of every surface for a control check (expected: { id: +1|-1 }), scaled for the model
function checkDeflections(surfaces, expected, amount = 0.7) {
    const out = {};
    surfaces.forEach((s) => { out[s.id] = (expected && expected[s.id] ? expected[s.id] : 0) * amount; });
    return out;
}

// Surfaces named by identification problems (checkAssignment), to highlight them
function problemSurfaces(problems) {
    return [...new Set((problems || []).map((p) => p.surface).filter(Boolean))];
}

/* ---------------- leaving the page ---------------- */

/*
 * What leaving the wizard (back to the mixer, tab change, disconnect, reboot by
 * someone else) has to do first.
 *   busy:          an action or the watchdog still talks to the FC; wait for it first
 *   applied:       the run was saved, nothing to undo
 *   sessionActive: the servos are in the driving state (rate 0, moved middle)
 *   ramDirty:      mixer, servo config or logic conditions written since the backup
 * Returns { hold, restoreSession, restoreBackup }. hold: the connection must stay
 * up until the undo has been sent and read back (disconnect waits for the cleanup).
 */
function leavePlan({ busy, applied, sessionActive, ramDirty }) {
    const { restoreSession, restoreBackup } = closePlan({ applied, sessionActive, ramDirty });
    return { hold: !!busy || restoreSession || restoreBackup, restoreSession, restoreBackup };
}

// A servo rule of the FC (js/servoMixRule.js) or a plain one as { target, input, rate }
const plainRule = (r) => (typeof r.getTarget === 'function'
    ? { target: r.getTarget(), input: r.getInput(), rate: r.getRate() }
    : { target: r.target, input: r.input, rate: r.rate });

/*
 * The servo wizard build while it is still what the FC has (mixer tab preview, Throws Wizard,
 * radio plan): a saved result, the FC's mixer preset is the one the wizard records for the
 * build, and the FC's used servo rules are the rules the wizard wrote, by servo and input.
 * Their weights do not count: they are set on the Mixer tab.
 *   entry:        stored { build, result: { build?, rules: [[target, input, rate]], servos?, labels? } }
 *   appliedPreset: FC.MIXER_CONFIG.appliedMixerPreset (follows the preset dropdown)
 *   rules:        the FC's servo rules (FC.SERVO_RULES.get() or plain)
 *   presetFor:    build -> preset id the wizard records
 * Returns { build, labels: { surfaceId: text|null } for every surface } or null.
 * Labels: "S<servo>" from result.servos; results saved before that field hold pad labels.
 * Free channels with their name (withFreeNames).
 */
function wizardPreview({ entry, appliedPreset, rules, presetFor }) {
    if (!entry || !entry.result || !entry.build || !Array.isArray(entry.result.rules)) return null;
    const build = normalizeBuild(entry.result.build ?? entry.build);
    if (Number(appliedPreset) !== Number(presetFor(build))) return null;
    const { surfaces } = buildSurfaces(build);
    // the pilot may add a compensation to the tail on the Mixer tab, as the wizard writes none:
    // MAX rules on elevator and V-tail servos do not count, with or without a condition
    const tail = new Set(surfaces.filter((s) => TAIL_ROLES.includes(s.role)).map((s) => entry.result.servos?.[s.id]));
    const counts = ([target, input]) => !(input === SW_INPUT.MAX && tail.has(target));
    const onFc = usedRules((rules || []).map(plainRule)).map((r) => [r.target, r.input]).filter(counts);
    const written = entry.result.rules.map(([target, input]) => [target, input]).filter(counts);
    if (JSON.stringify(onFc) !== JSON.stringify(written)) return null;
    const labels = {};
    surfaces.forEach((s) => {
        const servo = entry.result.servos && entry.result.servos[s.id];
        labels[s.id] = servo !== undefined ? `S${servo}` : ((entry.result.labels || {})[s.id] || null);
    });
    // without a servo: left out of the run, no name either
    return { build, labels: withFreeNames(surfaces.filter((s) => labels[s.id]), labels) };
}

/*
 * Order of a cleanup that leaves the page (tab change, disconnect, reboot):
 *   no connection or nothing held -> done() at once (synchronously)
 *   else begin() (lock tab change and connect button), waitIdle(), undo(),
 *   then end() (unlock) and only then done() (the tab change / disconnect goes on).
 * done() also follows a failed or timed-out undo: the connection may be gone, the
 * run record stays for the next connection. onError(e) reports the failure.
 * Returns 'none' | 'restored' | 'failed'.
 */
async function leaveSequence({ connected, hold, begin, waitIdle, undo, end, done, onError, timeoutMs }) {
    if (!connected || !hold) {
        done();
        return 'none';
    }
    begin();
    let timer;
    let result = 'restored';
    try {
        const work = (async () => {
            await waitIdle();
            await undo();
        })();
        work.catch(() => {}); // a late failure after the timeout is not reported twice
        const limit = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('TIMEOUT')), timeoutMs);
        });
        await Promise.race([work, limit]);
    } catch (e) {
        result = 'failed';
        onError(e);
    } finally {
        clearTimeout(timer);
        end();
        done();
    }
    return result;
}

export {
    stepStates, smixLines, servoLines, logicLines, mixerSetLines, drivingServos,
    surfaceLabels, withFreeNames, checkDeflections, problemSurfaces, leavePlan, leaveSequence, wizardPreview,
    mmixLines, profileLines, DIRECTIONS, directionsFor,
};

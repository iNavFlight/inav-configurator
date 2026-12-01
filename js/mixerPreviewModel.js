'use strict';

/*
 * Mixer tab 3D preview (js/mixerPreview3d.js): what to show, without DOM or three.js.
 *
 * Numbers on the model come from the FC's mixer rules while the preset in the
 * dropdown is the one the rules were loaded for, the same test the tab uses for
 * its motor numbers (tabs/mixer.js labelMotorNumbers: currentMixerPreset.id ==
 * loadedMixerPresetID). Browsing another preset shows that preset with its own
 * rules, as "Load mixer" would write them.
 */

const value = (r, getter, field) => Number(typeof r[getter] === 'function' ? r[getter]() : r[field]) || 0;

// Servo rules as the firmware uses them: the list ends at the first rate 0 (servos.c:170)
function usedServoRules(rules) {
    const out = [];
    for (const r of rules || []) {
        const rule = { target: value(r, 'getTarget', 'target'), input: value(r, 'getInput', 'input'), rate: value(r, 'getRate', 'rate') };
        if (!rule.rate) break;
        out.push(rule);
    }
    return out;
}

// Motor rules as the firmware counts motors: up to the first throttle 0 (mixer.c:132-143)
function usedMotorRules(rules) {
    const out = [];
    for (const r of rules || []) {
        const rule = { throttle: value(r, 'getThrottle', 'throttle'), roll: value(r, 'getRoll', 'roll'),
            pitch: value(r, 'getPitch', 'pitch'), yaw: value(r, 'getYaw', 'yaw') };
        if (!rule.throttle) break;
        out.push(rule);
    }
    return out;
}

/*
 * input: { preset (js/model.js), loadedPresetId, servoRules, motorRules (FC.*_RULES.get()),
 *          wizard: { build, labels } | null (js/servoWizardUi.js wizardPreview), reversed }
 * Returns null (nothing to show), { kind: 'build', build, labels, key } or
 * { kind: 'preset', preset, servoMixer, motorMixer, reversed, source: { servos, motors }, key }
 * with source 'fc' | 'preset' | 'none' per kind.
 */
function previewSource({ preset, loadedPresetId, servoRules, motorRules, wizard, reversed }) {
    if (wizard && wizard.build) {
        return { kind: 'build', build: wizard.build, labels: wizard.labels, key: JSON.stringify(['build', wizard.build, wizard.labels]) };
    }
    if (!preset) return null;
    const fromFc = Number(preset.id) === Number(loadedPresetId); // the tab compares with ==
    const fcServos = fromFc ? usedServoRules(servoRules) : [];
    const fcMotors = fromFc ? usedMotorRules(motorRules) : [];
    const presetServos = usedServoRules(preset.servoMixer);
    const presetMotors = usedMotorRules(preset.motorMixer);
    const pick = (fc, own) => {
        if (fc.length) return { rules: fc, source: 'fc' };
        return { rules: own, source: own.length ? 'preset' : 'none' };
    };
    const servos = pick(fcServos, presetServos);
    const motors = pick(fcMotors, presetMotors);
    return {
        kind: 'preset',
        preset,
        servoMixer: servos.rules,
        motorMixer: motors.rules,
        reversed: !!reversed,
        source: { servos: servos.source, motors: motors.source },
        key: JSON.stringify(['preset', preset.id, servos.rules, motors.rules, !!reversed]),
    };
}

// Caption key for a source: numbers from the FC, partly from the preset, or the wizard build
function captionKey(src) {
    if (!src) return null;
    if (src.kind === 'build') return 'mixerPreview3dWizard';
    return Object.values(src.source).includes('preset') ? 'mixerPreview3dPreset' : 'mixerPreview3dFc';
}

export { usedServoRules, usedMotorRules, previewSource, captionKey };

'use strict';

/*
 * Mixer tab 3D preview (js/mixerPreview3d.js): what to show, without DOM or three.js.
 *
 * Numbers on the model come from the FC's mixer rules while the preset in the
 * dropdown is the one the rules were loaded for, the same test the tab uses for
 * its motor numbers (tabs/mixer.js labelMotorNumbers: currentMixerPreset.id ==
 * loadedMixerPresetID). Browsing another preset shows that preset with its own
 * rules, as "Load and apply" would write them.
 */

import { describePreset, describeBuild, motorRule, servoRule } from './vehicle3dModel.js';

// Rules as plain objects, up to the first one whose `key` is 0
function usedRules(rules, read, key) {
    const out = [];
    for (const r of rules || []) {
        const rule = read(r);
        if (!rule[key]) break;
        out.push(rule);
    }
    return out;
}

// Servo rules as the firmware uses them: the list ends at the first rate 0 (servos.c:170)
const usedServoRules = (rules) => usedRules(rules, servoRule, 'rate');

// Motor rules as the firmware counts motors: up to the first throttle 0 (mixer.c:132-143)
const usedMotorRules = (rules) => usedRules(rules, motorRule, 'throttle');

/*
 * input: { preset (js/model.js), loadedPresetId, servoRules, motorRules (FC.*_RULES.get()),
 *          wizard: { build, labels } | null (js/servoWizardUi.js wizardPreview), reversed }
 * Returns null (nothing to show), { kind: 'build', build, labels, key } or
 * { kind: 'preset', preset, servoMixer, motorMixer, reversed, key }.
 */
function previewSource({ preset, loadedPresetId, servoRules, motorRules, wizard, reversed }) {
    if (wizard && wizard.build) {
        return { kind: 'build', build: wizard.build, labels: wizard.labels, key: JSON.stringify(['build', wizard.build, wizard.labels]) };
    }
    if (!preset) return null;
    const fromFc = Number(preset.id) === Number(loadedPresetId); // the tab compares with ==
    // the FC's rules if it has any for this preset, else the preset's own
    const fcServos = fromFc ? usedServoRules(servoRules) : [];
    const fcMotors = fromFc ? usedMotorRules(motorRules) : [];
    const servoMixer = fcServos.length ? fcServos : usedServoRules(preset.servoMixer);
    const motorMixer = fcMotors.length ? fcMotors : usedMotorRules(preset.motorMixer);
    return {
        kind: 'preset',
        preset,
        servoMixer,
        motorMixer,
        reversed: !!reversed,
        key: JSON.stringify(['preset', preset.id, servoMixer, motorMixer, !!reversed]),
    };
}

// The model (js/vehicle3dModel.js description) of a previewSource() result
function previewDescription(src) {
    if (src.kind === 'build') return describeBuild(src.build, { labels: src.labels });
    return describePreset(src.preset, { servoMixer: src.servoMixer, motorMixer: src.motorMixer, reversed: src.reversed });
}

export { usedServoRules, usedMotorRules, previewSource, previewDescription };

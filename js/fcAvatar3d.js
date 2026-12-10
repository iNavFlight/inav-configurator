'use strict';

/*
 * The mixer tab's 3D avatar for the aircraft on the connected FC, for the tabs that
 * used the fixed glTF model: status tab (tabs/setup.js) and alignment tool
 * (tabs/magnetometer.js). js/statusAvatar3d.js builds the model; this module only
 * reads what it needs from the FC.
 *
 *   loadChain.push(...fcAvatarLoadChain);       // servo and motor rules, motor direction
 *   const avatar = createFcAvatar(48);           // null: keep the glTF model
 *   modelWrapper.add(avatar.object); ... avatar.dispose();
 */

import FC from './fc';
import mspHelper from './msp/MSPHelper';
import { mixer, PLATFORM } from './model';
import { createStatusAvatar } from './statusAvatar3d';
import servoWizard from './../tabs/servoWizard';

let motorDirectionInverted = false;

// motor_direction_inverted for the spin arrows, as the mixer tab shows them
function loadMotorDirection(callback) {
    const done = (inverted) => {
        motorDirectionInverted = inverted;
        callback();
    };
    mspHelper.getSetting('motor_direction_inverted').then((s) => done(!!s?.value), () => done(false));
}

// MSP chain steps (after mspHelper.loadMixerConfig)
const fcAvatarLoadChain = [
    mspHelper.loadServoMixRules,
    mspHelper.loadMotorMixRules,
    loadMotorDirection,
];

// Avatar of the preset applied on the FC (the servo wizard build on an airplane), or null
function createFcAvatar(size) {
    const preset = FC.MIXER_CONFIG.appliedMixerPreset === -1 ? null : mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset);
    if (!preset) return null;
    try {
        return createStatusAvatar({
            preset,
            servoRules: FC.SERVO_RULES.get(),
            motorRules: FC.MOTOR_RULES.get(),
            wizard: FC.MIXER_CONFIG.platformType == PLATFORM.AIRPLANE ? servoWizard.previewBuild() : null,
            reversed: motorDirectionInverted,
        }, size);
    } catch (e) {
        console.error('[3D] avatar', e);
        return null;
    }
}

export { fcAvatarLoadChain, createFcAvatar };

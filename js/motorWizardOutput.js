'use strict';

import BitHelper from './bitHelper';

const FEATURE_BIT_REVERSIBLE_MOTORS = 12;
const PWM_RANGE_MIDDLE = 1500;
const WIZARD_SPIN_FRACTION = 0.15;

/**
 * Motor outputs (us) the Mixer Wizard sends with MSP_SET_MOTOR.
 *
 * With reversible motors, mincommand can mean full reverse, so stop has to be a value inside the
 * 3D deadband. The firmware does not force 3d_neutral to lie there; use the middle if it doesn't.
 * Forward starts at deadband_high or at the end of the throttle deadband, depending on firmware
 * version and motor protocol, so the spin value has to clear both.
 *
 * stop is null if the deadband limits leave no value between them: nothing would stop the motors.
 */
export function getWizardMotorOutputs(FC) {
    let stop = FC.MISC.mincommand;
    let spinBase = FC.MISC.mincommand;

    if (BitHelper.bit_check(FC.FEATURES, FEATURE_BIT_REVERSIBLE_MOTORS)) {
        const { deadband_low: low, deadband_high: high, neutral, deadband_throttle } = FC.REVERSIBLE_MOTORS;
        if (high - low < 2) {
            stop = null;
        } else {
            stop = (neutral > low && neutral < high) ? neutral : Math.round((low + high) / 2);
        }
        spinBase = Math.max(high, PWM_RANGE_MIDDLE + deadband_throttle);
    }

    const spin = Math.round(spinBase + WIZARD_SPIN_FRACTION * (FC.MISC.maxthrottle - spinBase));
    return { stop, spin };
}

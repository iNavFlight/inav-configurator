/*
 * A motor rule as the firmware answers it, against MSP2_COMMON_MOTOR_MIXER. It keeps float32
 * (fc_msp.c:2843-2846: U16 / 1000 - 2) and cuts instead of rounding on the way back (fc_msp.c:448-454:
 * (value + 2) * 1000 into an U16), so some values come back one thousandth lower, 0.047 as 0.046.
 * Every simulated FC that answers motor rules goes through this.
 */
const f32 = Math.fround;

// value: as it was sent, or set on the FC. Returns the U16 of the answer
export function motorWord(value) {
    const kept = f32(f32(Math.round((value + 2) * 1000) / 1000) - 2);
    return Math.trunc(f32(f32(kept + 2) * 1000));
}

// { throttle, roll, pitch, yaw } as the configurator has it after the read
export function answeredMotorRule(rule) {
    const back = { ...rule };
    for (const key of ['throttle', 'roll', 'pitch', 'yaw']) back[key] = (motorWord(rule[key]) - 2000) / 1000;
    return back;
}

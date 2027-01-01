'use strict';

// EdgeTX switch position -> output microseconds -> INAV mode range

// INAV maintenance-10.x, src/main/fc/rc_modes.h:98-103. A range is active for start <= value < end (rc_modes.c:249-250); a
// value below 900 or from 2100 on matches none.
export const CHANNEL_RANGE_MIN = 900;
export const CHANNEL_RANGE_MAX = 2100;
export const CHANNEL_RANGE_STEP_WIDTH = 25;
export const MAX_MODE_ACTIVATION_CONDITION_COUNT = 40;
export const NON_AUX_CHANNEL_COUNT = 4;
// As many as EdgeTX and ExpressLRS send; the firmware takes up to 34 (rx.h:88)
export const RC_CHANNEL_COUNT = 16;
export const FIRST_AUX_CHANNEL = NON_AUX_CHANNEL_COUNT + 1;

// EdgeTX v2.12.5: switch values mixer.cpp:335-344, 452-454; us = 1500 + value / 2 (pulses/ppm.cpp:45-53), 988..2012 at
// 100 %, which INAV's CRSF decoder gives back (src/main/rx/crsf.c:281-284)
const EDGETX_PPM_CENTER_US = 1500;
export const EDGETX_RESX = 1024;

// A calibrated knob with detents sends one value per step (apply_multipos(), hal/adc_driver.cpp:387-403), six steps:
// -1024, -615, -205, 205, 615, 1024
export function edgetxMultiposValues(count) {
    const scale = 32;
    const max = 2 * EDGETX_RESX * scale;
    return Object.freeze(Array.from({ length: count }, (_, i) => {
        const filtered = i < count - 1 ? Math.trunc((i * (max + scale)) / (count - 1)) : max;
        return Math.trunc(filtered / scale) - EDGETX_RESX;
    }));
}

// A group of function switches ("GR1") as mix source, integer arithmetic of mixer.cpp:460-481. Six switches, always on:
// -1024, -615, -206, 203, 612, 1021
export function edgetxFunctionGroupValues(count, alwaysOn = true) {
    const steps = alwaysOn ? count - 1 : count;
    const stepsize = Math.trunc((2 * EDGETX_RESX) / steps);
    const first = alwaysOn ? -EDGETX_RESX : -EDGETX_RESX + stepsize;
    return Object.freeze(Array.from({ length: count }, (_, i) => first + i * stepsize));
}

const EDGETX_SWITCH_VALUES = Object.freeze({
    '2pos': Object.freeze([-1024, 1024]),
    momentary: Object.freeze([-1024, 1024]),
    '3pos': Object.freeze([-1024, 0, 1024]),
});

// Minimum distance between a position's output value and the edge of its range.
export const MIN_MARGIN_US = 50;

export function edgetxValueToMicros(value) {
    return Math.round(EDGETX_PPM_CENTER_US + value / 2);
}

// 6-position elements carry their own values
export const switchValues = (element) => element.edgetxValues || EDGETX_SWITCH_VALUES[element.type];

export function positionMicros(element) {
    const values = switchValues(element);
    if (!values || values.length !== element.positions.length) {
        throw new Error(`No EdgeTX output values for ${element.name} (${element.type})`);
    }
    return values.map(edgetxValueToMicros);
}

function snapToStep(us) {
    const step = Math.round((us - CHANNEL_RANGE_MIN) / CHANNEL_RANGE_STEP_WIDTH);
    return CHANNEL_RANGE_MIN + step * CHANNEL_RANGE_STEP_WIDTH;
}

// Position p owns [edges[p], edges[p + 1])
export function positionEdges(element) {
    if (element.edges) return element.edges.slice();
    const us = positionMicros(element);
    const edges = [CHANNEL_RANGE_MIN];
    for (let p = 1; p < us.length; p++) {
        edges.push(snapToStep((us[p - 1] + us[p]) / 2));
    }
    edges.push(CHANNEL_RANGE_MAX);
    return edges;
}

export function positionRanges(element) {
    const edges = positionEdges(element);
    return edges.slice(0, -1).map((start, p) => ({ start, end: edges[p + 1] }));
}

// Mirrors rc_modes.c:240-250 (IS_RANGE_USABLE + half-open test).
export function isRangeActive(range, us) {
    return range.start < range.end && us >= range.start && us < range.end;
}

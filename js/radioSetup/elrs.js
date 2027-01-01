'use strict';

// Exact integer arithmetic from a mix line "MAX x weight %" to the microseconds INAV sees, for every ELRS switch mode, so
// each level of a channel can be placed in the middle of its mode range.
//
// Sources:
//   EdgeTX v2.12.5, radio/src: mixer.cpp:65-81, 267-335, 1006-1057 and pulses/crossfire.cpp:36-41, 116
//   ExpressLRS 4.1.0, OTA.cpp: CH5 is one bit in every mode; Hybrid sends CH6-11 in 3 bit and CH12 in 16 positions, Wide
//     CH6-12 in 64 positions, both only CH1-12; Full Res 10 bit
//   INAV maintenance-10.x, src/main/rx/crsf.c:284; AUX channels go unfiltered into the mode ranges (rx.c:475-509)

import { EDGETX_RESX as RESX } from './ranges.js';

export const ELRS_MODES = Object.freeze(['hybrid', 'wide', 'fullRes']);

// CH13-16: Full Res 16ch only
export const ELRS_SWITCH_LAST_CHANNEL = 12;

const CRSF_CENTER = 992;          // EdgeTX CROSSFIRE_CENTER 0x3E0
const CRSF_1000 = 191;            // ELRS CRSF_CHANNEL_VALUE_1000
const CRSF_MID = 992;             // ELRS CRSF_CHANNEL_VALUE_MID
const CRSF_2000 = 1792;           // ELRS CRSF_CHANNEL_VALUE_2000
const CRSF_STD_MIN = 172;
const CRSF_STD_MAX = 1811;

// C integer division
export function cdiv(n, d) {
    return Math.trunc(n / d);
}

// Halves away from zero, never -0
export function roundedQuotient(n, d) {
    return Math.sign(n) * Math.round(Math.abs(n) / d) + 0;
}

// 256-fold, as EdgeTX keeps it in chans[]
function edgetxMixDv(v, weight) {
    const weight256 = roundedQuotient(weight * 10 * 256, 100);
    return roundedQuotient(v * weight256, 10);
}

function applyDefaultLimits(value) {
    const v = Math.max(-RESX * 256, Math.min(RESX * 256, value));
    return roundedQuotient(v * RESX, 2 ** 18);
}

// Channel output -1024..1024 of a mix line MAX x weight %
export function edgetxOutput(weight) {
    return applyDefaultLimits(edgetxMixDv(RESX, weight));
}

// Logical switch threshold: a value in % is compared as calc100toRESX(v) (switches.cpp:556-560).
export function calc100toRESX(percent) {
    return roundedQuotient(percent * RESX, 100);
}

export function edgetxToCrsf(output) {
    return Math.max(0, Math.min(2 * CRSF_CENTER, CRSF_CENTER + cdiv(output * 4, 5)));
}

// crsfToN() to elrsReceivedCrsf() are ported to JavaScript from ExpressLRS 4.1.0, src/include/crsf_protocol.h and
// src/lib/OTA/OTA.cpp (https://github.com/ExpressLRS/ExpressLRS, GPL-3.0), December 2026.
function crsfToN(val, cnt) {
    if (val <= CRSF_1000) return 0;
    if (val >= CRSF_2000) return cnt - 1;
    return cdiv((val - CRSF_1000) * cnt, CRSF_2000 - CRSF_1000 + 1);
}

function nToCrsf(val, max) {
    return cdiv(val * (CRSF_2000 - CRSF_1000), max) + CRSF_1000;
}

function crsfToSwitch3b(ch) {
    const binSize = cdiv(CRSF_STD_MAX - CRSF_STD_MIN, 6);
    if (ch < CRSF_MID - cdiv(binSize, 4) || ch > CRSF_MID + cdiv(binSize, 4)) {
        return crsfToN(ch, 6);
    }
    return 7;
}

function switch3bToCrsf(val) {
    if (val === 0) return CRSF_1000;
    if (val === 5) return CRSF_2000;
    if (val === 6 || val === 7) return CRSF_MID;
    return val * 240 + 391;
}

// null when the mode does not carry that channel
export function elrsReceivedCrsf(crsf, channel, mode) {
    if (channel === 5) {
        return crsf > CRSF_MID ? CRSF_2000 : CRSF_1000;
    }
    if (mode === 'fullRes') {
        return (crsf >> 1) << 1;
    }
    if (channel > ELRS_SWITCH_LAST_CHANNEL || channel < 5) {
        return null;
    }
    if (mode === 'hybrid') {
        return channel === ELRS_SWITCH_LAST_CHANNEL ? nToCrsf(crsfToN(crsf, 16), 15) : switch3bToCrsf(crsfToSwitch3b(crsf));
    }
    if (mode === 'wide') {
        return nToCrsf(crsfToN(crsf, 64), 63);
    }
    throw new Error(`Unknown ELRS mode "${mode}"`);
}

export function crsfToInavMicros(crsf) {
    return cdiv(crsf * 1024, 1639) + 881;
}

export function levelMicros(weight, channel, mode) {
    const received = elrsReceivedCrsf(edgetxToCrsf(edgetxOutput(weight)), channel, mode);
    return received === null ? null : crsfToInavMicros(received);
}

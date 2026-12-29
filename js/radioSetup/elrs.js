'use strict';

// Signal chain of a preset mode channel, integer-exact: EdgeTX mix line "MAX x weight %" ->
// EdgeTX output value -> CRSF channel value -> ExpressLRS over-the-air coding -> INAV microseconds.
// Pure, no DOM/FC dependencies. Used to place every level of a preset channel in the middle of
// its INAV range for every ELRS switch mode, and to prove that in the tests.
//
// Sources (read at the given tags):
//   EdgeTX v2.12.5 radio/src/...
//     MAX source = RESX 1024 (mixer.cpp:408-410); weight w % -> w * 10 (getSourceNumFieldValue,
//     mixer.cpp:65-81) -> calc100to256 (mixer.cpp:1006-1007, edgetx.h:361-364) -> dv = v * weight,
//     divRoundClosest(dv, 10) (mixer.cpp:1056-1057); default limits (min/max/offset 0):
//     applyLimits rounds dv * 1024 >> 18 away from zero (mixer.cpp:267-335);
//     divRoundClosest: edgetx_helpers.h:52-58. The value of a channel as source (logical switches)
//     is ex_chans = chans / 256 (mixer.cpp:1262-1264, getValue mixer.cpp:494-495).
//     CRSF: 992 + (ppmCenter offset * 4) / 5 + (value * 4) / 5, limited to 0..1984
//     (pulses/crossfire.cpp:36-41, 116); ppmCenter 0 -> offset (0 * 2 + 1) * 4 / 5 = 0.
//   ExpressLRS 4.1.0 src/...
//     CH5 (AUX1) is one bit: CRSF_to_BIT / BIT_to_CRSF (include/crsf_protocol.h:486-497, OTA.cpp:131,
//     352; Full Res "all channel data is 10 bit apart from AUX1 which is 1 bit", OTA.cpp:227).
//     Hybrid ("Hybrid switches 8"): CH6..CH11 3 bit, "7pos" = 6 bins + centre
//     (CRSF_to_SWITCH3b / SWITCH3b_to_CRSF, include/crsf_protocol.h:456-484; OTA.cpp:165-169, 384-388),
//     CH12 16 positions (CRSF_to_N(ch, 16) / N_to_CRSF(v, 15), OTA.cpp:165-167, 380-384).
//     Wide ("Wide hybrid"): CH6..CH12 6 bit, 64 positions (CRSF_to_N(ch, 64) / N_to_CRSF(v, 63),
//     OTA.cpp:183-191, 210-219, 406-424).
//     Hybrid and Wide carry only CH1..CH12 (OTA.cpp:369-391, 406-424).
//     Full Res: 10 bit, the transmitter drops the lowest bit, the receiver shifts it back
//     (Decimate11to10_Div2 OTA.cpp:81-85, PackUInt11ToChannels4x10 :94-116, UnpackChannels4x10ToUInt11
//     :306-331); 8ch / 12ch / 16ch variants select which AUX block is sent (OTA.cpp:243-269).
//     Helpers: CRSF_to_N / N_to_CRSF include/crsf_protocol.h:439-454, values 191 / 992 / 1792 :20-24.
//   INAV maintenance-10.x src/main/rx/crsf.c:284: us = crsf * 1024 / 1639 + 881.
//   INAV feeds AUX channels unfiltered into the mode ranges (rx.c:475-509, rc_modes.c:240-251).

import { EDGETX_RESX as RESX } from './ranges.js';

export const ELRS_MODES = Object.freeze(['hybrid', 'wide', 'fullRes']);

// Highest channel ELRS sends in Hybrid / Wide (and Full Res 8ch / 12ch). CH13..CH16: Full Res 16ch only.
export const ELRS_SWITCH_LAST_CHANNEL = 12;

const CRSF_CENTER = 992;          // EdgeTX CROSSFIRE_CENTER 0x3E0
const CRSF_1000 = 191;            // ELRS CRSF_CHANNEL_VALUE_1000
const CRSF_MID = 992;             // ELRS CRSF_CHANNEL_VALUE_MID
const CRSF_2000 = 1792;           // ELRS CRSF_CHANNEL_VALUE_2000
const CRSF_STD_MIN = 172;
const CRSF_STD_MAX = 1811;

// C integer division (truncates toward zero).
function cdiv(n, d) {
    return Math.trunc(n / d);
}

// n / d for d > 0, rounded to the nearest whole number, halves away from zero (+ 0: never -0).
export function roundedQuotient(n, d) {
    return Math.sign(n) * Math.round(Math.abs(n) / d) + 0;
}

// chans[] value (256-fold) of one mix line "source value v x weight %" (no curve, no offset).
export function edgetxMixDv(v, weight) {
    const weight256 = roundedQuotient(weight * 10 * 256, 100);
    return roundedQuotient(v * weight256, 10);
}

// applyLimits with default limits: clamp to +-100 %, scale by 1024, round away from zero.
function applyDefaultLimits(value) {
    const v = Math.max(-RESX * 256, Math.min(RESX * 256, value));
    return roundedQuotient(v * RESX, 2 ** 18);
}

// EdgeTX channel output (-1024..1024) of a channel whose winning mix line is MAX x weight %.
// The same holds for a switch source at weight 100 (switch values are exactly -1024/0/+1024).
export function edgetxOutput(weight) {
    return applyDefaultLimits(edgetxMixDv(RESX, weight));
}

// Value of that channel as a logical-switch source (ex_chans, before limits).
export function edgetxChannelSourceValue(weight) {
    return cdiv(edgetxMixDv(RESX, weight), 256);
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

// CRSF value the receiver hands to the FC for a CRSF value sent on `channel` (1-based) in `mode`;
// null when the mode does not carry that channel.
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

// INAV microseconds for a channel level (weight %) on `channel` in ELRS `mode`, null if not sent.
export function levelMicros(weight, channel, mode) {
    const received = elrsReceivedCrsf(edgetxToCrsf(edgetxOutput(weight)), channel, mode);
    return received === null ? null : crsfToInavMicros(received);
}

'use strict';

// The radio links: which RC channels reach the FC, and what INAV receives for the output of a channel.
// id is stored per FC and in model files. channels: the link carries CH1 up to this one. switchModes: ExpressLRS Hybrid and
// Wide may run on it, which code CH6-12 in steps. rssi: channel on which the receiver puts its RSSI.
// FrSky: SBUS, F.Port and F.Port2/FBUS carry 16 proportional channels (INAV sbus.c:213, fport.c:257, fport2.c:363);
// R9 MX/SX/MM-OTA/Mini-OTA put their RSSI on CH16.
export const RADIO_LINKS = Object.freeze([
    { id: 8, system: 'elrs', channels: 8, switchModes: false, rssi: null },
    { id: 12, system: 'elrs', channels: 12, switchModes: true, rssi: null },
    { id: 16, system: 'elrs', channels: 16, switchModes: false, rssi: null },
    { id: 'frsky8', system: 'frsky', channels: 8, switchModes: false, rssi: null },
    { id: 'frsky16', system: 'frsky', channels: 16, switchModes: false, rssi: null },
    { id: 'frskyR9', system: 'frsky', channels: 15, switchModes: false, rssi: 16 },
].map((link) => Object.freeze(link)));

export const LINK_IDS = Object.freeze(RADIO_LINKS.map((link) => link.id));

export const ELRS_LINK_IDS = Object.freeze(RADIO_LINKS.filter((link) => link.system === 'elrs').map((link) => link.id));

const DEFAULT_LINK = 12;

// value: an id, also as text (the dropdown's value); anything else counts as the default
export function normalizeLink(value) {
    const text = typeof value === 'number' || typeof value === 'string' ? String(value) : null;
    const id = LINK_IDS.find((link) => String(link) === text);
    return id === undefined ? DEFAULT_LINK : id;
}

export function linkOf(value) {
    const id = normalizeLink(value);
    return RADIO_LINKS.find((link) => link.id === id);
}

// SBUS value of a FrSky receiver: 993 + output * 4 / 5 for the -1024..1024 of EdgeTX, after INAV's measurement of an X4R
// (sbus_channels.c:136-137). How the receiver rounds is not known, so both neighbours count. INAV turns the value into
// us = 5 * value / 8 + 880 (sbus_channels.c:134-145).
const SBUS_CENTER = 993;
const SBUS_MAX = 2047;

export function frskyReceivedMicros(output) {
    const exact = (output * 4) / 5;
    return [Math.floor(exact), Math.ceil(exact)].map((step) => {
        const sbus = Math.max(0, Math.min(SBUS_MAX, SBUS_CENTER + step));
        return Math.trunc((5 * sbus) / 8) + 880;
    });
}

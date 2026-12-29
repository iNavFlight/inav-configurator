'use strict';

// The radio links of the Modes & Radio Wizard ("Radio link channels"): which RC channels reach the FC, and what INAV
// receives for the output of a channel. Pure: no DOM, no FC, no MSP.
//
// id: what the store (per FC, js/radioWizardKnobs.js RADIO_WIZARD_LINK_STORE_KEY) and the model file
// (js/radioWizardFile.js) keep. An ExpressLRS link is named by its channel count, the only value there was before the
// other links, so a stored 8, 12 or 16 still means the same link; the others have a name.
//   system       'elrs': ExpressLRS over CRSF (js/radioSetup/elrs.js); 'frsky': FrSky over SBUS, F.Port or F.Port2 / FBUS
//   channels     the link carries CH1 up to this channel to the FC
//   switchModes  ExpressLRS Hybrid and Wide may run on it, which code CH6-12 in steps (elrs.js)
//   rssi         channel on which the receiver puts its RSSI, null = none
//
// FrSky: SBUS, F.Port and F.Port2/FBUS carry 16 proportional channels (sbus_channels.c sbusChannelsDecode(); sbus.c:213,
// fport.c:257, fport2.c:363). R9 MX/SX/MM-OTA/Mini-OTA put their RSSI on CH16.
export const RADIO_LINKS = Object.freeze([
    { id: 8, system: 'elrs', channels: 8, switchModes: false, rssi: null },
    { id: 12, system: 'elrs', channels: 12, switchModes: true, rssi: null },
    { id: 16, system: 'elrs', channels: 16, switchModes: false, rssi: null },
    { id: 'frsky8', system: 'frsky', channels: 8, switchModes: false, rssi: null },
    { id: 'frsky16', system: 'frsky', channels: 16, switchModes: false, rssi: null },
    { id: 'frskyR9', system: 'frsky', channels: 15, switchModes: false, rssi: 16 },
].map((link) => Object.freeze(link)));

// In the order of the dropdown
export const LINK_IDS = Object.freeze(RADIO_LINKS.map((link) => link.id));

// The ExpressLRS links: their ids are their channel counts
export const ELRS_LINK_IDS = Object.freeze(RADIO_LINKS.filter((link) => link.system === 'elrs').map((link) => link.id));

// Without a choice: ExpressLRS with 12 channels
export const DEFAULT_LINK = 12;

// The id of a link, also given as text (the dropdown's value); anything else counts as the default
export function normalizeLink(value) {
    const text = typeof value === 'number' || typeof value === 'string' ? String(value) : null;
    const id = LINK_IDS.find((link) => String(link) === text);
    return id === undefined ? DEFAULT_LINK : id;
}

// The link of an id (RADIO_LINKS entry); anything else counts as the default
export function linkOf(value) {
    const id = normalizeLink(value);
    return RADIO_LINKS.find((link) => link.id === id);
}

// SBUS value of a FrSky receiver for an EdgeTX channel output: INAV's linear fit of what an X4R gives
// (sbus_channels.c:136-137: 173 = 988 us, 993 = 1500 us, 1812 = 2012 us), 993 + output * 4 / 5 for the -1024..1024 of
// EdgeTX (988..2012 us). How the receiver rounds is not known: both neighbours count. INAV reads the full 11 bit,
// us = 5 * value / 8 + 880 (sbus_channels.c:134-145, 153-156).
const SBUS_CENTER = 993;
const SBUS_MAX = 2047;

export function frskyReceivedMicros(output) {
    const exact = (output * 4) / 5;
    return [Math.floor(exact), Math.ceil(exact)].map((step) => {
        const sbus = Math.max(0, Math.min(SBUS_MAX, SBUS_CENTER + step));
        return Math.trunc((5 * sbus) / 8) + 880;
    });
}

'use strict';

// What a u-blox receiver reports about itself, passed on at the end of MSP_GPSSTATISTICS.
// MON-GNSS carries the four major constellations; SBAS, QZSS and NavIC come from MON-VER

// In the tab's order, not the bit order
const GNSS_CONSTELLATIONS = [
    { key: 'gps',     bit: 0x01, name: 'GPS',     short: 'GPS', row: '#gps_have_gps' },
    { key: 'galileo', bit: 0x08, name: 'Galileo', short: 'GAL', box: '#gps_use_galileo' },
    { key: 'beidou',  bit: 0x04, name: 'BeiDou',  short: 'BDS', box: '#gps_use_beidou' },
    { key: 'glonass', bit: 0x02, name: 'GLONASS', short: 'GLO', box: '#gps_use_glonass' }
];

const GNSS_EXTENDED = [
    // A service choice, not a switch: its control is the tab's existing one
    { key: 'sbas',  bit: 0x01, name: 'SBAS',  row: '#gps_ubx_sbas' },
    { key: 'qzss',  bit: 0x02, name: 'QZSS',  row: '#gps_have_qzss' },
    // Offered only once the receiver names NavIC: the firmware sends its keys to no other
    { key: 'navic', bit: 0x04, name: 'NavIC', box: '#gps_use_navic' }
];

// An empty mask means the firmware could not tell (older build, not u-blox, no answer), not
// a receiver without constellations: nothing is hidden then
function gnssMasksKnown(mask) {
    return (mask & 0xFF) !== 0;
}

// The short forms are the receiver's own in MON-VER (GPS;GAL;BDS)
function gnssNames(mask, short) {
    return GNSS_CONSTELLATIONS.filter(c => (mask & c.bit) !== 0).map(c => short ? c.short : c.name);
}

// Withdrawn only when the receiver is known not to have it: a guess could hide one it has
function gnssIsOffered(supported, constellation) {
    return !gnssMasksKnown(supported) || (supported & constellation.bit) !== 0;
}

// GPS is always on, and a constellation the receiver lacks cannot be asked for
function gnssWanted(selected, supported) {
    return (selected | 0x01) & supported;
}

// INAV sets the constellations of an M8 or newer, and without a count MON-GNSS has not answered
function gnssCanTry(hwVersion, maxConcurrent) {
    return hwVersion >= 0x48 && maxConcurrent > 0;
}

const GNSS_TRY_TIMEOUT_MS = 8000;
const GNSS_TRY_POLL_MS = 250;

// Has the receiver try a selection that the FC holds unsaved. write(mask) resolves to false when the FC did
// not take it; read() resolves to the enabled mask, 0 until the receiver has answered for the new selection.
//   accepted  the receiver runs exactly what was asked
//   refused   it does not, and the previous selection is written back
//   silent    no answer in time, and the previous selection is written back
//   untested  a mask at once: a firmware that configures the receiver only when it starts
async function gnssTry({ selected, previous, supported, write, read, wait, now = Date.now }) {
    const deadline = now() + GNSS_TRY_TIMEOUT_MS;
    let enabled = 0;

    if (await write(selected)) {
        enabled = await read();
        if (gnssMasksKnown(enabled)) {
            return { outcome: 'untested', enabled };
        }

        while (!gnssMasksKnown(enabled) && now() < deadline) {
            await wait(GNSS_TRY_POLL_MS);
            enabled = await read();
        }

        if ((enabled & supported) === gnssWanted(selected, supported)) {
            return { outcome: 'accepted', enabled };
        }
    }

    // Again if the FC did not confirm it: the write before may still be under way
    if (!await write(previous)) {
        await write(previous);
    }
    return { outcome: gnssMasksKnown(enabled) ? 'refused' : 'silent', enabled };
}

// The other way round: an indicator is shown only when the receiver is known to have it
function gnssIsConfirmed(mask, constellation) {
    return (mask & constellation.bit) !== 0;
}

export {
    GNSS_CONSTELLATIONS,
    GNSS_EXTENDED,
    gnssMasksKnown,
    gnssNames,
    gnssIsOffered,
    gnssIsConfirmed,
    gnssWanted,
    gnssCanTry,
    gnssTry
};

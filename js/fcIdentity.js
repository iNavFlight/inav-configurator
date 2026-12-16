'use strict';

/*
 * The physical flight controller, not only its type: the board identifier with the MCU's
 * unique ID (96 bit, MSP_UID, fc_msp.c:1191-1194, read on every connection in
 * js/serial_backend.js). Whatever the configurator keeps per aircraft (servo wizard builds,
 * an interrupted run with its backup, recovery records) is keyed by it, so two airplanes
 * with the same FC type never share an entry and a backup of one is never written to the
 * other.
 *
 * null while the unique ID is not known (before MSP_UID, or all zero): nothing per FC may be
 * read or written then.
 */

// The unique ID as three 32-bit words, or null
function fcUid(FC) {
    const uid = FC && FC.CONFIG && FC.CONFIG.uid;
    if (!Array.isArray(uid) || uid.length !== 3) return null;
    if (!uid.every((w) => Number.isInteger(w) && w >= 0)) return null;
    if (uid.every((w) => w === 0)) return null;
    return uid.slice();
}

// Store key of the connected FC ('<board>-<uid words>', as stored since the first servo
// wizard runs), or null without a unique ID
function fcKey(FC) {
    const uid = fcUid(FC);
    if (!uid) return null;
    return `${(FC.CONFIG && FC.CONFIG.boardIdentifier) || 'fc'}-${uid.join('-')}`;
}

/*
 * One entry per FC in a store value that maps FC keys to entries.
 * store: js/store.js (get(name, default), set(name, value)).
 */
function readPerFc(store, name, FC) {
    const key = fcKey(FC);
    if (!key) return null;
    const all = store.get(name, {}) || {};
    return all[key] ?? null;
}

// value undefined or null removes the entry; returns false (nothing written) without a key
function writePerFc(store, name, FC, value) {
    const key = fcKey(FC);
    if (!key) return false;
    const all = { ...(store.get(name, {}) || {}) };
    if (value === undefined || value === null) delete all[key];
    else all[key] = value;
    store.set(name, all);
    return true;
}

export { fcUid, fcKey, readPerFc, writePerFc };

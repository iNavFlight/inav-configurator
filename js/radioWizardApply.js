'use strict';

// "Apply Settings to Flight Controller" of the Modes & Radio Wizard: the order of its steps and every way
// they can end. Pure: no DOM, no MSP; tabs/auxiliary.js hands in the dialog, the sliders, the tab's own
// save, the writers of the adjustment ranges (writeAdjustmentRanges) and of the OSD layouts ALT 1-3
// (writeOsdLayouts), and the one of the video system (js/radioWizardVideo.js).

import { adjustmentsWritten } from './radioSetup/adjustments.js';
import { osdLayoutsWritten } from './radioSetup/osdScreens.js';

export const APPLY_POLL_MS = 250;
export const APPLY_TIMEOUT_MS = 90000;    // longest save with logic conditions, each of its steps has its own limit

// The save, or { status: 'unconfirmed' } when the connection goes away (MSP callbacks then never come) or
// nothing happens for too long.
function waitForSave(saving, connected, pollMs, timeoutMs) {
    return new Promise((resolve) => {
        const since = Date.now();
        let poll = null;
        const end = (result) => {
            clearInterval(poll);
            resolve(result);
        };
        poll = setInterval(() => {
            if (!connected()) end({ status: 'unconfirmed', reason: 'disconnected' });
            else if (Date.now() - since >= timeoutMs) end({ status: 'unconfirmed', reason: 'timeout' });
        }, pollMs);
        saving.then(end, () => end({ status: 'unconfirmed', reason: 'error' }));
    });
}

// deps:
//   blocker()     null or why nothing may be sent now: 'disconnected', 'armed', 'busy', 'unreadable' (MSP
//                 would refuse the write)
//   confirm()     -> Promise, true = write
//   unchanged()   the model, the flight controller and the video system are still what was confirmed
//   setModes()    puts the wizard's ranges into the sliders, returns a function that puts the old ones back
//   saveModes()   -> Promise of the tab's save: { status: 'saved' | 'nothingSent' | 'notStored', reason, told }
//                 told: the pilot has seen a dialog about it already
//   connected()   the connection is still there
//   writeAdjustments  null, or () -> Promise of writeAdjustmentRanges(); only once the FC confirmed the modes
//   writeOsd      null, or () -> Promise of writeOsdLayouts(); only once the FC confirmed the modes and, if there
//                 are any, the adjustment ranges
//   writeVideo    null, or () -> Promise of createVideoSystemWriter().run(); only once the FC confirmed the modes
//                 and, if there are any, the adjustment ranges and the OSD layouts (the video system reboots the FC)
// Returns { status, reason, told, adjust, osd, video }:
//   'blocked', 'cancelled', 'changed', 'nothingSent'  nothing went out, sliders as before
//   'notStored'     the FC took the ranges in part or whole but did not store them
//   'unconfirmed'   it is not known what the FC stored
//   'saved'         modes stored; adjust (only with writeAdjustments) and osd (only with writeOsd) = result of
//                   that writer, each step runs only after the one before it is 'saved'; video = result of the
//                   writer, null when there was nothing to write or a step before it was not stored
export async function runFcApply({
    blocker, confirm: askUser, unchanged, setModes, saveModes, connected, writeAdjustments = null, writeOsd = null, writeVideo = null,
    pollMs = APPLY_POLL_MS, timeoutMs = APPLY_TIMEOUT_MS,
}) {
    let reason = blocker();
    if (reason) return { status: 'blocked', reason };
    if (!(await askUser())) return { status: 'cancelled' };
    reason = blocker();
    if (reason) return { status: 'blocked', reason };
    if (!unchanged()) return { status: 'changed' };
    const restore = setModes();
    const modes = await waitForSave(saveModes(), connected, pollMs, timeoutMs);
    if (modes.status !== 'saved') {
        if (modes.status === 'nothingSent') restore();
        return { status: modes.status, reason: modes.reason, told: Boolean(modes.told) };
    }
    const done = { status: 'saved' };
    // Adjustment ranges, then the OSD layouts: each only after the step before it is stored
    for (const [key, write] of [['adjust', writeAdjustments], ['osd', writeOsd]]) {
        if (!write) continue;
        done[key] = await waitForSave(write(), connected, pollMs, timeoutMs);
        if (done[key].status !== 'saved') return { ...done, video: null };
    }
    return { ...done, video: writeVideo ? await writeVideo() : null };
}

// The adjustment ranges of the in-flight tuning (js/radioSetup/adjustments.js planAdjustments()), after the modes:
// read again, planned again, only when that gives the very writes the pilot confirmed: each with
// MSP_SET_ADJUSTMENT_RANGE, read back, then the EEPROM write. Ranges of anything else are never in the writes.
//   read()           -> Promise of the FC's adjustment ranges now (FC.ADJUSTMENT_RANGES), null = not readable
//   replan(current)  -> planAdjustments() for that list
//   planned          the writes of the confirmation
//   send(write)      -> Promise of one MSP_SET_ADJUSTMENT_RANGE;  save() -> Promise, true = EEPROM write accepted
// Returns { status, reason }:
//   'saved'         written, read back and stored (or nothing to write)
//   'nothingSent'   reason 'changed': the FC or the plan is no longer what was confirmed; 'error': not readable
//   'notStored'     reason 'readBack': the FC does not hold what was sent; 'eeprom': not stored
//   'unconfirmed'   a write went wrong on the way: not known what the FC holds
export function writeAdjustmentRanges({ read, replan, planned, send, save }) {
    return writeChecked({ read, readable: Array.isArray, replan, planned, send, written: adjustmentsWritten, save });
}

// The OSD layouts ALT 1-3 (js/radioSetup/osdScreens.js planOsdLayouts()), after the adjustment ranges, the same way:
// read again, planned again, only when that gives the very writes the pilot confirmed: each with
// MSP2_INAV_OSD_SET_LAYOUT_ITEM, all layouts read back, then the EEPROM write. Layout 0 is never in the writes.
//   read()   -> Promise of { layoutCount, itemCount, layouts } now, null = not readable, OSD_NONE = no OSD
//   replan(current) -> planOsdLayouts() for that answer;  planned, send(write), save() and the result as above
export function writeOsdLayouts({ read, replan, planned, send, save }) {
    return writeChecked({ read, readable: (current) => current !== null && current !== undefined, replan, planned, send, written: osdLayoutsWritten, save });
}

async function writeChecked({ read, readable, replan, planned, send, written, save }) {
    let plan = null;
    try {
        const current = await read();
        plan = readable(current) ? replan(current) : null;
    } catch (err) {
        return { status: 'nothingSent', reason: 'error' };
    }
    if (!plan) return { status: 'nothingSent', reason: 'error' };
    if (plan.ok === false || JSON.stringify(plan.writes) !== JSON.stringify(planned)) return { status: 'nothingSent', reason: 'changed' };
    if (!plan.writes.length) return { status: 'saved', reason: null };
    try {
        for (const write of plan.writes) await send(write);
        if (!written(plan.writes, await read())) return { status: 'notStored', reason: 'readBack' };
        if (!(await save())) return { status: 'notStored', reason: 'eeprom' };
    } catch (err) {
        return { status: 'unconfirmed', reason: 'error' };
    }
    return { status: 'saved', reason: null };
}

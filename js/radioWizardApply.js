'use strict';

// "Apply Settings to Flight Controller": the order of its steps and every way they can end.

import { adjustmentsWritten } from './radioSetup/adjustments.js';
import { osdLayoutsWritten } from './radioSetup/osdScreens.js';

const APPLY_POLL_MS = 250;
const APPLY_TIMEOUT_MS = 90000;    // longest save with logic conditions, each of its steps has its own limit

// MSP callbacks never come once the connection is gone: then, or after timeoutMs, the save counts as 'unconfirmed'.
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

// blocker(): null, or why nothing may be sent now ('disconnected', 'armed', 'busy', 'unreadable').
// setModes() returns a function that puts the old sliders back. told: a dialog about the result was shown already.
// Each step runs only after the FC stored the one before it; the video system comes last because it reboots the FC.
// status: 'blocked', 'cancelled', 'changed' and 'nothingSent' = nothing went out, 'notStored' = the FC took the ranges
// in part or whole but did not store them, 'unconfirmed' = not known what the FC stored.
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
    for (const [key, write] of [['adjust', writeAdjustments], ['osd', writeOsd]]) {
        if (!write) continue;
        done[key] = await waitForSave(write(), connected, pollMs, timeoutMs);
        if (done[key].status !== 'saved') return { ...done, video: null };
    }
    return { ...done, video: writeVideo ? await writeVideo() : null };
}

// Adjustment ranges of the in-flight tuning. read(): null = not readable.
export function writeAdjustmentRanges({ read, replan, planned, send, save }) {
    return writeChecked({ read, readable: Array.isArray, replan, planned, send, written: adjustmentsWritten, save });
}

// OSD layouts ALT 1-3, never layout 0. read(): null = not readable, OSD_NONE = no OSD.
export function writeOsdLayouts({ read, replan, planned, send, save }) {
    return writeChecked({ read, readable: (current) => current !== null && current !== undefined, replan, planned, send, written: osdLayoutsWritten, save });
}

// Reads and plans again and writes only when that gives the very writes the user confirmed (planned); stores them only
// after reading them back.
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

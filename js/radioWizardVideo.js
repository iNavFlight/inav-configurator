'use strict';

// Writing the wizard's video system to the FC as osd_video_system.
// The OSD driver takes the value once at startup (INAV fc_init.c:641-653), so a new value needs a reboot.
// The FC refuses MSP_EEPROM_WRITE and MSP_REBOOT while armed. A refusal is an MSP error frame, which the configurator hands
// to the callback like an answer, so only reading the value back tells whether it landed.

import { ANALOG_VIDEO_SYSTEMS, MSP_DISPLAYPORT_VIDEO_SYSTEMS } from './osdVideoSystems.js';

export const VIDEO_SYSTEM_SETTING = 'osd_video_system';
const VIDEO_WRITE_STEP_TIMEOUT_MS = 10000;

// Bit of FC.CONFIG.armingFlags (INAV runtime_config.h:22)
const ARMED_FLAG = 1 << 2;

const KNOWN_VIDEO_SYSTEMS = ANALOG_VIDEO_SYSTEMS.concat(MSP_DISPLAYPORT_VIDEO_SYSTEMS);

export function isArmed(armingFlags) {
    return (Number(armingFlags) & ARMED_FLAG) !== 0;
}

// fcType: the index the FC reported, null = not read. fcKnown false: a name this configurator does not know (newer firmware).
export function compareVideoSystem(choices, fcType, wizardName) {
    const type = Number.isInteger(fcType) ? fcType : null;
    const fcChoice = type === null ? null : (choices.find(function (c) { return c.type === type; }) || null);
    const wizardChoice = choices.find(function (c) { return c.name === wizardName; }) || null;
    return {
        fcType: type,
        fcName: fcChoice ? fcChoice.name : null,
        fcKnown: fcChoice !== null && KNOWN_VIDEO_SYSTEMS.includes(fcChoice.name),
        wizardName: wizardChoice ? wizardChoice.name : null,
        wizardType: wizardChoice ? wizardChoice.type : null,
        inSync: fcChoice !== null && wizardChoice !== null && fcChoice.type === wizardChoice.type,
    };
}

// null = must not be sent: not in the FC's table, unknown to this configurator, or not allowed by the serial ports.
export function encodeVideoSystem(choices, name) {
    const choice = choices.find(function (c) { return c.name === name; });
    if (!choice || !choice.enabled || !KNOWN_VIDEO_SYSTEMS.includes(choice.name)) {
        return null;
    }
    return choice.type;
}

// Why the video system cannot be written now, in display order
export function videoSystemLocks(ctx) {
    const locks = [];
    if (!ctx.connected) {
        locks.push('disconnected');
    }
    if (!ctx.osdFeature) {
        locks.push('osdFeatureOff');
    }
    if (ctx.armed) {
        locks.push('armed');
    }
    if (!Number.isInteger(ctx.fcType)) {
        locks.push('fcUnread');
    }
    if (encodeVideoSystem(ctx.choices, ctx.wizardName) === null) {
        const choice = ctx.choices.find(function (c) { return c.name === ctx.wizardName; });
        if (choice && !choice.enabled && MSP_DISPLAYPORT_VIDEO_SYSTEMS.includes(choice.name)) {
            locks.push('needsDisplayPort');
        } else if (choice && !choice.enabled && ANALOG_VIDEO_SYSTEMS.includes(choice.name)) {
            locks.push('analogWithDisplayPort');
        } else {
            locks.push('invalidChoice');
        }
    }
    if (ctx.modesDirty) {
        locks.push('unsavedModes');
    }
    if (ctx.busy) {
        locks.push('busy');
    }
    if (ctx.unreadable) {
        locks.push('unreadable');
    }
    return locks;
}

// Sorted, so two lists compare regardless of order.
function rangeKeys(ranges) {
    return ranges.map(function (r) {
        return r.id + ':' + r.auxChannelIndex + ':' + r.range.start + ':' + r.range.end;
    }).sort();
}

// Does the tab have unsaved ranges that a reboot would throw away? Ranges of modes without a row (knownIds) and empty ranges
// do not count, the tab draws no slider for them.
export function modeRangesChanged(sliderRanges, fcRanges, knownIds) {
    const known = new Set(knownIds);
    const used = function (r) { return r.range.start < r.range.end; };
    const fc = fcRanges.filter(function (r) { return known.has(r.id) && used(r); });
    const a = rangeKeys(sliderRanges.filter(used));
    const b = rangeKeys(fc);
    return a.length !== b.length || a.some(function (key, i) { return key !== b[i]; });
}

function stop(stage, reason, value) {
    return { videoWriteStop: true, stage: stage, reason: reason, value: value };
}

function withTimeout(promise, ms, stage) {
    let timer = null;
    const timeout = new Promise(function (resolve, reject) {
        timer = setTimeout(function () { reject(stop(stage, 'timeout')); }, ms);
    });
    return Promise.race([Promise.resolve(promise), timeout]).catch(function (error) {
        // MSP.promise() rejects when the queue refuses the write outright.
        throw (error && error.videoWriteStop) ? error : stop(stage, 'error');
    }).finally(function () {
        clearTimeout(timer);
    });
}

// Write, read back, EEPROM write, read back; one run at a time.
// blocker(): null, or why nothing may be sent now ('disconnected', 'armed'). saveToEeprom() resolves false when refused or
// dropped. timeoutMs: per step, because a dropped connection leaves MSP callbacks unanswered.
// outcome of a 'failed' run: 'nothingSent', 'notStored' (written but not saved; rolledBack = oldType is back) or
// 'storeUnconfirmed' (EEPROM write sent, result not confirmed).
export function createVideoSystemWriter(deps) {
    const timeoutMs = deps.timeoutMs || VIDEO_WRITE_STEP_TIMEOUT_MS;
    let busy = false;

    function checkBlocker(stage) {
        const reason = deps.blocker();
        if (reason) {
            throw stop(stage, reason);
        }
    }

    async function steps(type, progress) {
        if (!Number.isInteger(type)) {
            throw stop('write', 'invalid');
        }
        checkBlocker('write');
        progress.sent = true;
        const landed = await withTimeout(deps.writeValue(type), timeoutMs, 'write');
        if (landed !== true) {
            throw stop('write', 'refused');
        }
        checkBlocker('verify');
        const value = await withTimeout(deps.readValue(), timeoutMs, 'verify');
        if (value !== type) {
            throw stop('verify', 'mismatch', value);
        }
        checkBlocker('save');
        progress.eeprom = true;
        const stored = await withTimeout(deps.saveToEeprom(), timeoutMs, 'save');
        if (stored === false) {
            throw stop('save', 'refused');
        }
        const storedValue = await withTimeout(deps.readValue(), timeoutMs, 'verifyStored');
        if (storedValue !== type) {
            throw stop('verifyStored', 'mismatch', storedValue);
        }
        return storedValue;
    }

    async function rollback(oldType) {
        if (!Number.isInteger(oldType) || deps.blocker()) {
            return false;
        }
        try {
            const landed = await withTimeout(deps.writeValue(oldType), timeoutMs, 'rollback');
            if (landed !== true) {
                return false;
            }
            return (await withTimeout(deps.readValue(), timeoutMs, 'rollback')) === oldType;
        } catch (e) {
            return false;
        }
    }

    async function run(request) {
        const progress = { sent: false, eeprom: false };
        try {
            const value = await steps(request.type, progress);
            return { status: 'saved', value: value };
        } catch (error) {
            const info = error && error.videoWriteStop ? error : stop('unknown', 'error');
            const result = { status: 'failed', stage: info.stage, reason: info.reason, value: info.value, rolledBack: false };
            if (!progress.sent) {
                result.outcome = 'nothingSent';
            } else if (!progress.eeprom) {
                result.outcome = 'notStored';
                result.rolledBack = await rollback(request.oldType);
            } else {
                result.outcome = 'storeUnconfirmed';
            }
            return result;
        }
    }

    return {
        isBusy: function () { return busy; },
        run: function (request) {
            if (busy) {
                return Promise.resolve({ status: 'busy' });
            }
            busy = true;
            return run(request).finally(function () {
                busy = false;
            });
        },
    };
}

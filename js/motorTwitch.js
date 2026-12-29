'use strict';

/*
 * Motor twitch of the motor wizard commands (iNavFlight/inav#12247): MSP2_INAV_MOTOR_WIZARD_START
 * with an output index makes the firmware twitch that output (ramp over 200 ms, cut, rest, every
 * 800 ms) and end the sequence by itself 2.2 to 3 s after the last start, so a lost link or a
 * crashed Configurator cannot leave a motor running. MSP2_INAV_MOTOR_WIZARD_STOP ends it at once.
 * MSP_SET_MOTOR is never used. Shared by the motor reorder dialog (js/motorReorderDialog.js) and
 * the motor step of the servo wizard (tabs/servoWizardMotors.js).
 *
 * Pure module: the caller hands in the MSP access (js/motorTwitchMsp.js), so it can be tested.
 *   io.start(output, reply)  sends the start; reply(resp) with null when the queue gave up,
 *                            { error: true } when the FC refused it
 *   io.stop(reply?)          sends the stop
 *   io.lostAfterMs()         time after which a start without reply counts as lost
 */

// Repeat interval for the start while the user looks for the motor. The firmware ends a sequence
// 2.2 s after the start at the earliest (cycle 800 ms, limit 3000 ms counted from the cycle the
// last start fell into: mixer.h MOTOR_WIZARD_*), so this leaves a full second for MSP latency.
const RESTART_MS = 1000;

// Longest a single start keeps a motor twitching (MOTOR_WIZARD_DURATION_MS).
const TEST_SEQUENCE_MS = 3000;

// No reply to the probe within this time counts as "firmware cannot do it".
const PROBE_TIMEOUT_MS = 3000;

/*
 * Asks the firmware whether it knows the motor wizard commands, done(true|false). A stop is
 * harmless either way: firmware with #12247 answers it normally, older firmware answers
 * with an error; no answer counts as "cannot". Firmware version numbers cannot tell: next-10.1
 * with and without #12247 both report 10.0.0. Returns a function that drops the pending result.
 */
function probeMotorWizard(io, done, timeoutMs = PROBE_TIMEOUT_MS) {
    let settled = false;
    const finish = (supported) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        done(supported);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    io.stop((resp) => finish(Boolean(resp) && !resp.error));
    return () => {
        settled = true;
        clearTimeout(timer);
    };
}

/*
 * Twitch engine for one caller.
 *   wanted()     output that should twitch right now, -1 for none
 *   repeating()  the start is repeated while this is true (default: always)
 *   onRefused()  the FC refused a start while one was wanted (armed, index out of range,
 *                no firmware support)
 */
function createMotorTwitch(io, { wanted, repeating = () => true, onRefused = () => {} }) {
    let startSentAt = 0;   // a start waits for its reply since then, 0 = none
    let timer = null;

    function sendStart(output) {
        // Only one start in flight. The reply handler sends the next one if the wanted
        // motor changed meanwhile, so nothing is lost by waiting.
        if (startSentAt && Date.now() - startSentAt < io.lostAfterMs()) return;
        startSentAt = Date.now();
        io.start(output, (resp) => onReply(output, resp));
    }

    function onReply(output, resp) {
        startSentAt = 0;
        if (!resp) return;     // the queue gave up; the repeat tries again
        const now = wanted();
        if (resp.error) {
            if (now !== -1) onRefused();
            return;
        }
        // The queue can deliver a start after the caller moved on: correct the FC as soon as
        // the reply shows it.
        if (now === -1) io.stop();
        else if (now !== output) sendStart(now);
    }

    function stopRepeating() {
        if (timer) clearInterval(timer);
        timer = null;
    }

    return {
        start: sendStart,
        // Starts the wanted output now and repeats it every RESTART_MS while repeating()
        run() {
            stopRepeating();
            const output = wanted();
            if (output !== -1) sendStart(output);
            timer = setInterval(() => {
                const next = wanted();
                if (repeating() && next !== -1) sendStart(next);
            }, RESTART_MS);
        },
        stopRepeating,
        // Stops everything this engine may have started; safe in any state
        stop() {
            stopRepeating();
            io.stop();
        },
        // A new run: a start of an earlier one no longer blocks
        reset() {
            startSentAt = 0;
        },
        get repeatingNow() {
            return timer !== null;
        },
    };
}

export { RESTART_MS, TEST_SEQUENCE_MS, probeMotorWizard, createMotorTwitch };

'use strict';

/*
 * Throws Wizard (Mixer tab): the endpoints (min / max) and the neutral point (middle) of every
 * servo of a servo wizard build, in us, the same three values as on the Outputs tab, each on
 * its own: changing one never changes another, left and right are separate.
 *
 * The firmware scales the mix on each side of the middle by the endpoint of that side
 * (servos.c:155-156: scaleMax = (max - middle) / 500, scaleMin = (middle - min) / 500, as
 * floats; applied at :855-859) and clamps the output to min / max (:864-871). A mix of +-500
 * (rule weights x servo rate at full input) lands exactly on the endpoint; the rule weights,
 * set on the Mixer tab, decide how much of that throw each function uses. So the Throws Wizard
 * writes no servo rule and no servo rate.
 *
 * Generator convention (js/servoWizardGenerator.js): a surface's positive direction is
 * trailing edge up (ailerons, elevator, elevons, flaps, V-tail panels), trailing edge right
 * (rudder) or extended (spoilers, gear, mast); the sign of the servo rate is the measured
 * direction of an output above the middle. A direction d of the surface therefore lies on
 * the output side sign(servo rate) x d: above the middle its endpoint is max, below it min.
 */

import { SW_INPUT } from './servoWizardGenerator.js';
import { readArmed } from './servoWizardSession.js';

// Servo outputs the firmware allows (SERVO_OUTPUT_MIN / MAX, servos.h:152-153), as on the Outputs tab
const SERVO_US_MIN = 500;
const SERVO_US_MAX = 2500;
// Range of the sliders unless a value lies outside
const PWM_MIN = 1000;
const PWM_MAX = 2000;
const PWM_CENTER = 1500;
// The continuous autotrim cuts the middle to this range in flight (servos.h:176-177)
const AUTOTRIM_MIN = 1300;
const AUTOTRIM_MAX = 1700;

// The two endpoints of a surface by name and surface direction, as its box lists them
const UP_DOWN = [['up', 1], ['down', -1]];
const IN_OUT = [['retracted', -1], ['extended', 1]];
const DIRECTIONS = {
    aileron: UP_DOWN,
    elevator: UP_DOWN,
    elevon: UP_DOWN,
    flap: UP_DOWN,
    vtail: UP_DOWN,
    rudder: [['left', -1], ['right', 1]],
    spoiler: IN_OUT,
    gear: IN_OUT,
    motorMast: IN_OUT,
    edfMast: IN_OUT,
};

const rateSign = (cfg) => Math.sign(cfg.rate) || 1;

/*
 * One box per control surface:
 *   [{ surface, index (its servo), rows: [{ id: 'up' | 'neutral' | ..., field: 'min' | 'middle' | 'max' }] }]
 * surfaces: generate(build).surfaces; servoOf: { surfaceId: servo index };
 * servoConfig: { index: { min, max, middle, rate } }
 * Left and right of a pair side by side, of several aileron (or elevon) segments the outer one
 * first; surfaces without a servo or without directions are left out.
 */
function servoBoxes(surfaces, servoOf, servoConfig) {
    const roleAt = (s) => surfaces.findIndex((x) => x.role === s.role);
    const segmentAt = (s) => (['aileron', 'elevon'].includes(s.role) ? -1 : 1) * (s.segment || 0);
    const inOrder = (a, b) => roleAt(a) - roleAt(b) || segmentAt(a) - segmentAt(b);
    return surfaces.filter((s) => DIRECTIONS[s.role] && servoConfig[servoOf[s.id]]).sort(inOrder).map((surface) => {
        const index = servoOf[surface.id];
        const endpoint = ([id, dir]) => ({ id, field: rateSign(servoConfig[index]) * dir > 0 ? 'max' : 'min' });
        const [first, second] = DIRECTIONS[surface.role].map(endpoint);
        return { surface, index, rows: [first, { id: 'neutral', field: 'middle' }, second] };
    });
}

// A value as it can be set: whole us the firmware allows, the neutral point between the
// endpoints. The other two values limit it, they never move.
function limitValue(cfg, field, us) {
    const low = { min: SERVO_US_MIN, middle: cfg.min, max: cfg.middle }[field];
    const high = { min: cfg.middle, middle: cfg.max, max: SERVO_US_MAX }[field];
    return Math.max(SERVO_US_MIN, Math.min(SERVO_US_MAX, Math.max(low, Math.min(high, Math.round(us)))));
}

// Range of a servo's sliders: 1000..2000 us, wider only as far as its values are
function sliderRange(cfg) {
    const values = [cfg.min, cfg.middle, cfg.max];
    return { min: Math.min(PWM_MIN, ...values), max: Math.max(PWM_MAX, ...values) };
}

// The servos to write: those with a value that differs from the loaded one, [{ index, ...config }]
function changedServos(loaded, edited) {
    return Object.keys(edited).map(Number)
        .filter((i) => ['min', 'middle', 'max'].some((field) => edited[i][field] !== loaded[i][field]))
        .map((index) => ({ index, ...edited[index] }));
}

// Would the continuous autotrim move this neutral point in flight? It trims the servos with a
// stabilized roll or pitch rule (servos.c:1037-1053).
function beyondAutotrim(surface, cfg) {
    return (cfg.middle < AUTOTRIM_MIN || cfg.middle > AUTOTRIM_MAX)
        && surface.rules.some((r) => [SW_INPUT.STABILIZED_ROLL, SW_INPUT.STABILIZED_PITCH].includes(r.input));
}

// The 3D model of the page (SITL has no servos to look at): deflection -1..+1 of the surface for
// a value, an endpoint from the neutral point, the neutral point from 1500 us
function surfaceDeflection(cfg, field) {
    const from = field === 'middle' ? PWM_CENTER : cfg.middle;
    return Math.max(-1, Math.min(1, rateSign(cfg) * (cfg[field] - from) / 500));
}

/*
 * Slow servo movement on the Throws Wizard (the surfaces follow the slider, but slowly, to
 * avoid damage): every RAMP_MS the held output moves at most RAMP_STEP_US
 * towards its goal, 200 us/s, half the travel (500 us) in 2.5 s. Also back to where it
 * stood before (its rest) when a servo is released.
 */
const RAMP_MS = 50;
const RAMP_STEP_US = 10;

function rampToward(pos, goal, step = RAMP_STEP_US) {
    const d = goal - pos;
    return Math.abs(d) <= step ? goal : pos + Math.sign(d) * step;
}

// Held output: rate 0, middle = position, endpoints widened to it (RAM only)
function heldConfig(orig, us) {
    return { ...orig, min: Math.min(orig.min, us), max: Math.max(orig.max, us), middle: us, rate: 0 };
}

// The ramp loop runs in the background: run() reports its own errors (onError) and releases;
// whatever still escapes it (an onError that throws) is logged, not left unhandled
const logError = (e) => console.error('throws wizard', e);

// A servo output the FC reported (MSP_SERVO, fc_msp.c:624-625): SERVO_OUTPUT_MIN..MAX
const isServoUs = (us) => Number.isInteger(us) && us >= SERVO_US_MIN && us <= SERVO_US_MAX;

/*
 * Holding servos on the Throws Wizard. io (every call rejects without an answer):
 *   isArmed()                  -> Promise<boolean>
 *   readOutputs()              -> Promise<[us by servo index]> (MSP_SERVO)
 *   writeServoConfig(i, cfg)   -> Promise (MSP2_INAV_SET_SERVO_CONFIG, RAM only)
 *   noteHold(i, orig), clearHold(i)   the recovery record (optional, synchronous)
 * Per held servo: { orig, rest, pos, goal, release, now, fresh }. rest is where the servo
 * stood when it was first held (read from the FC, never assumed to be the middle: gear,
 * spoilers or a camber switch can have it far off); holding ramps from there and releasing
 * ramps back there before the original config is written, so nothing jumps.
 * A servo counts as held until the write of its original config was answered.
 * hold() is void once cancel(), release() or releaseNow() ran after it started (the lock
 * was closed, the page left), even if its status read was still under way. A hold that does
 * take servos (taken counts them) ends a release() still under way: that release neither
 * waits for them nor writes their original configs at once.
 */
class ServoHolder {
    constructor(io, opts = {}) {
        this.io = io;
        this.servos = {};
        this.gen = 0;
        this.taken = 0;
        this.running = false;
        this.loop = Promise.resolve();
        this.armCheck = null;
        this.sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.onError = opts.onError || (() => {});
    }

    get held() {
        return Object.keys(this.servos).length > 0;
    }

    cancel() {
        this.gen++;
    }

    // The arming status (readArmed), one read for all holds that start while it is under way
    armed() {
        this.armCheck = this.armCheck || readArmed(this.io).finally(() => { this.armCheck = null; });
        return this.armCheck;
    }

    /*
     * targets [{ index, us }]: these servos go slowly to their targets, every other held servo
     * slowly back to its rest and is released there. configs: { index: config as on the FC }.
     * Resolves 'held', 'cancelled' (void meanwhile), 'busy' (a servo still being released at
     * once), 'armed', 'lost' (no status) or 'noOutput' (servo positions not reported).
     */
    async hold(targets, configs) {
        const gen = this.gen;
        // only one slider holds: the others' servos go back at once, also if this hold fails
        this.releaseOthers(targets);
        if (!this.held) {
            const armed = await this.armed();
            if (gen !== this.gen) return 'cancelled';
            if (armed !== false) return armed ? 'armed' : 'lost';
        }
        const fresh = targets.map((x) => x.index).filter((i) => !this.servos[i]);
        let outputs = [];
        if (fresh.length) {
            outputs = await Promise.resolve().then(() => this.io.readOutputs()).catch(() => null);
            if (gen !== this.gen) return 'cancelled';
            if (!outputs || fresh.some((i) => !isServoUs(outputs[i]))) return 'noOutput';
        }
        if (targets.some((x) => this.servos[x.index] && this.servos[x.index].now)) return 'busy';
        this.releaseOthers(targets);
        this.taken++;
        targets.forEach(({ index, us }) => {
            const sv = this.servos[index];
            if (sv) {
                Object.assign(sv, { goal: us, release: false });
                return;
            }
            const orig = { ...configs[index] };
            if (this.io.noteHold) this.io.noteHold(index, orig);
            const rest = outputs[index];
            this.servos[index] = { orig, rest, pos: rest, goal: us, release: false, now: false, fresh: true };
        });
        this.kick().catch(logError);
        return 'held';
    }

    // every held servo that is not among targets slowly back to its rest and released
    releaseOthers(targets) {
        const want = new Set(targets.map((x) => x.index));
        let any = false;
        Object.entries(this.servos).forEach(([i, sv]) => {
            if (want.has(+i) || sv.now || sv.release) return;
            Object.assign(sv, { goal: sv.rest, release: true });
            any = true;
        });
        if (any) this.kick().catch(logError);
    }

    kick() {
        if (this.running) return this.loop;
        this.running = true;
        this.loop = this.run();
        return this.loop;
    }

    // One ramp step of held servo i: towards its goal, or released once it is back at its rest
    async step(i, sv) {
        if (sv.fresh || sv.pos !== sv.goal) {
            const next = rampToward(sv.pos, sv.goal);
            await this.io.writeServoConfig(+i, heldConfig(sv.orig, next));
            sv.pos = next;
            sv.fresh = false;
        } else if (sv.release) {
            await this.io.writeServoConfig(+i, sv.orig);
            if (this.servos[i] === sv && sv.release && !sv.now) this.drop(i);
            else sv.fresh = true; // taken again meanwhile: the FC needs the held config again
        }
    }

    async run() {
        try {
            for (;;) {
                const moving = Object.entries(this.servos).filter(([, sv]) => !sv.now && (sv.fresh || sv.pos !== sv.goal || sv.release));
                if (!moving.length) break;
                for (const [i, sv] of moving) {
                    if (this.servos[i] === sv && !sv.now) await this.step(i, sv);
                }
                await this.sleep(RAMP_MS);
            }
            this.running = false;
        } catch (e) {
            this.running = false;
            this.onError(e);
            await this.releaseNow().catch(() => {});
        }
    }

    drop(i) {
        delete this.servos[i];
        if (this.io.clearHold) this.io.clearHold(+i);
    }

    /*
     * Every servo slowly back to its rest and released (lock closed, page left, before a save).
     * Rejects if a servo could not be released; it then stays held (holdsConnection), and the
     * next release() or the watchdog tries again. Ends quietly when a newer hold took servos
     * meanwhile (a lock opened again during the way back): those stay held, nothing is
     * written at once.
     */
    async release() {
        this.gen++;
        const taken = this.taken;
        Object.values(this.servos).forEach((sv) => { if (!sv.now) Object.assign(sv, { goal: sv.rest, release: true }); });
        while (taken === this.taken && Object.values(this.servos).some((sv) => sv.release && !sv.now)) {
            await this.kick();
        }
        if (taken === this.taken && this.held) await this.releaseNow();
    }

    // At once (armed, no answer, an error): the original configs back without a ramp
    async releaseNow() {
        this.gen++;
        const list = Object.entries(this.servos);
        list.forEach(([, sv]) => { sv.now = true; });
        let failed = null;
        for (const [i, sv] of list) {
            try {
                await this.io.writeServoConfig(+i, sv.orig);
                if (this.servos[i] === sv) this.drop(i);
            } catch (e) {
                failed = failed || e;
            }
        }
        if (failed) throw failed;
    }

    // Timer while held: 'idle', 'ok', 'released' (armed), 'lost' (no status) or 'failed'
    // (no status and the release did not get through either; tried again next time)
    async watchdog() {
        if (!this.held) return 'idle';
        const armed = await readArmed(this.io);
        if (armed === false) return 'ok';
        try {
            await this.releaseNow();
        } catch (e) {
            return 'failed';
        }
        return armed ? 'released' : 'lost';
    }
}

export {
    ServoHolder,
    RAMP_MS,
    RAMP_STEP_US,
    rampToward,
    servoBoxes,
    limitValue,
    sliderRange,
    changedServos,
    beyondAutotrim,
    surfaceDeflection,
};

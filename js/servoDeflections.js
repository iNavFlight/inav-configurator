'use strict';

/*
 * Throws Wizard (Mixer tab): the neutral point (middle) and the endpoints (min / max) of the
 * servos of a servo wizard build, one value per control surface and one per direction of it,
 * in % of 500 us: the neutral point from 1500 us, the endpoints from the neutral point.
 *
 * The firmware scales the mix on each side of the middle by the endpoint of that side
 * (servos.c:155-156: scaleMax = (max - middle) / 500, scaleMin = (middle - min) / 500, as
 * floats; applied at :855-859) and clamps the output to min / max (:864-871). A mix of +-500
 * (rule weights x servo rate at full input) lands exactly on the endpoint; the rule weights,
 * set on the Mixer tab, decide how much of that throw each function uses. So the Throws Wizard
 * writes middle, min and max only: no servo rule, no servo rate. A neutral point that moves
 * takes both endpoints with it, so the throws stay as large as they were.
 *
 * Generator convention (js/servoWizardGenerator.js): a surface's positive direction is
 * trailing edge up (ailerons, elevator, elevons, flaps, V-tail panels), trailing edge right
 * (rudder) or extended (spoilers, gear, mast); the sign of the servo rate is the measured
 * direction of an output above the middle. A direction d of the surface therefore lies on
 * the output side sign(servo rate) x d: above the middle its endpoint is max, below it min.
 */

import { readArmed } from './servoWizardSession.js';

const US_PER_PERCENT = 5;    // 500 us half travel / 100 %
const PWM_MIN = 1000;
const PWM_MAX = 2000;
const PWM_CENTER = 1500;
// Neutral points up to 1300 / 1700 us: the continuous autotrim cuts the middle to that range
// (SERVO_AUTOTRIM_CENTER_MIN / MAX, servos.h:176-177), one beyond it would jump back in flight
const NEUTRAL_RANGE_US = 200;

// Directions of a surface (the slider rows of its box): id and surface direction
const UP_DOWN = [{ id: 'up', dir: 1 }, { id: 'down', dir: -1 }];
const IN_OUT = [{ id: 'retracted', dir: -1 }, { id: 'extended', dir: 1 }];
const DIRECTIONS = {
    aileron: UP_DOWN,
    elevator: UP_DOWN,
    elevon: UP_DOWN,
    flap: UP_DOWN,
    vtail: UP_DOWN,
    rudder: [{ id: 'left', dir: -1 }, { id: 'right', dir: 1 }],
    spoiler: IN_OUT,
    gear: IN_OUT,
    motorMast: IN_OUT,
    edfMast: IN_OUT,
};

// Surfaces that rest between their directions have a neutral point; the others rest retracted
const NEUTRAL = 'neutral';
const hasNeutral = (role) => DIRECTIONS[role] !== IN_OUT;

function surfaceDirections(role) {
    return DIRECTIONS[role] || [];
}

// Surface direction of a slider's positive values
const dirOf = (role, fnId) => (fnId === NEUTRAL ? 1 : surfaceDirections(role).find((d) => d.id === fnId)?.dir ?? 0);

// Output side of a surface direction on a servo: +1 above the middle (endpoint max), -1 below (min)
const outputSide = (cfg, dir) => (Math.sign(cfg.rate) || 1) * dir;
const endpointField = (side) => (side > 0 ? 'max' : 'min');

const middleInRange = (cfg) => cfg.middle >= PWM_MIN && cfg.middle <= PWM_MAX;

// Throw of a direction now: distance of its endpoint from the middle in us (0 on the wrong side)
function throwUs(cfg, dir) {
    const side = outputSide(cfg, dir);
    return Math.max(0, side > 0 ? cfg.max - cfg.middle : cfg.middle - cfg.min);
}

// Endpoint at a distance from the middle, cut at 1000 / 2000 and at the middle
function endpointUs(middle, side, us) {
    const end = Math.round(middle + side * us);
    return side > 0 ? Math.max(middle, Math.min(PWM_MAX, end)) : Math.min(middle, Math.max(PWM_MIN, end));
}

const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

/*
 * Slider of the neutral point, 1 us (0.2 %) per step: the mean of the sides' middles, positive
 * in the surface's positive direction. The sides move together and keep their difference (the
 * trim of each side), as far as both stay within NEUTRAL_RANGE_US.
 */
function neutralFunction(cfgs) {
    const offsets = cfgs.map((cfg) => outputSide(cfg, 1) * (cfg.middle - PWM_CENTER));
    const us = Math.round(mean(offsets));
    const down = Math.max(0, Math.min(...offsets) + NEUTRAL_RANGE_US);
    const up = Math.max(0, NEUTRAL_RANGE_US - Math.max(...offsets));
    return { id: NEUTRAL, value: us / US_PER_PERCENT, min: (us - down) / US_PER_PERCENT, max: (us + up) / US_PER_PERCENT, differs: false };
}

// Slider of a direction: the mean throw of the sides, up to what 1000 / 2000 us leave on every side
function throwFunction(cfgs, { id, dir }) {
    const us = cfgs.map((cfg) => throwUs(cfg, dir));
    const room = cfgs.map((cfg) => (outputSide(cfg, dir) > 0 ? PWM_MAX - cfg.middle : cfg.middle - PWM_MIN));
    const value = Math.round(mean(us) / US_PER_PERCENT);
    return { id, value, min: 0, max: Math.max(value, Math.floor(Math.min(...room) / US_PER_PERCENT)), differs: us.some((v) => v !== us[0]) };
}

/*
 * The page shows one box per control surface, both sides together (set once and mirrored:
 * the throws are the same on both sides, the rest is trim).
 * fc: { surfaces: [{ id, role, side, segment }] (generate(build).surfaces),
 *       servoOf: { surfaceId: servo index }, servoConfig: { index: { min, max, middle, rate } } }
 * Boxes: [{ key, role, segment, surfaces: [id], servos: [index], functions: [{ id, value (%,
 * the mean of the sides), min, max (slider range), differs (the sides are not equal now) }] }]
 * in build order; surfaces without a servo or without directions are left out.
 */
const groupKey = (s) => s.role + (s.segment ? s.segment : '');

function deflectionGroups(fc) {
    const groups = [];
    fc.surfaces.forEach((surface) => {
        const servo = fc.servoOf[surface.id];
        const cfg = servo === undefined ? null : fc.servoConfig[servo];
        if (!cfg || !surfaceDirections(surface.role).length) return;
        const key = groupKey(surface);
        let g = groups.find((x) => x.key === key);
        if (!g) {
            g = { key, role: surface.role, segment: surface.segment, surfaces: [], servos: [] };
            groups.push(g);
        }
        g.surfaces.push(surface.id);
        g.servos.push(servo);
    });
    // several aileron (or elevon) segments: the outer one first
    const outerFirst = (a, b) => (a.role === b.role && ['aileron', 'elevon'].includes(a.role) ? (b.segment || 0) - (a.segment || 0) : 0);
    const ordered = groups.map((g, i) => ({ g, i })).sort((x, y) => outerFirst(x.g, y.g) || x.i - y.i).map((x) => x.g);
    return ordered.map((g) => {
        const cfgs = g.servos.map((index) => fc.servoConfig[index]);
        const throws = surfaceDirections(g.role).map((d) => throwFunction(cfgs, d));
        return { ...g, functions: hasNeutral(g.role) ? [neutralFunction(cfgs), ...throws] : throws };
    });
}

/*
 * Config of the i-th servo of box g for the values in set ({ fnId: % }). A direction without a
 * value, or with the one loaded, keeps its throw to the us (no rounding to 5 us steps), unless
 * the sides differ and the user set it (saving makes them equal). Without a new neutral point
 * a direction without a value keeps its endpoint as loaded, wherever it lies.
 */
function plannedServo(fc, g, i, set) {
    const index = g.servos[i];
    const cfg = fc.servoConfig[index];
    const loaded = Object.fromEntries(g.functions.map((f) => [f.id, f]));
    const shift = set[NEUTRAL] === undefined ? 0 : Math.round(US_PER_PERCENT * (set[NEUTRAL] - loaded[NEUTRAL].value));
    const next = { index, min: cfg.min, max: cfg.max, middle: cfg.middle + outputSide(cfg, 1) * shift, rate: cfg.rate };
    surfaceDirections(g.role).filter((d) => shift || set[d.id] !== undefined).forEach(({ id, dir }) => {
        const pct = set[id];
        const keep = pct === undefined || (pct === loaded[id].value && !loaded[id].differs);
        const side = outputSide(cfg, dir);
        next[endpointField(side)] = endpointUs(next.middle, side, keep ? throwUs(cfg, dir) : US_PER_PERCENT * pct);
    });
    return next;
}

/*
 * The servo configs for the box values the user set, in % (targets: { groupKey: { fnId: % } }),
 * both sides of a box alike, each on its own output side. Boxes without a value are not
 * written at all.
 * Returns { servos: [{ index, min, max, middle, rate }], problems: [{ code, surface, value }] },
 * the servo rate as loaded. A loaded middle outside 1000..2000 us leaves no endpoint on both
 * its sides (problem MIDDLE_RANGE, nothing to save).
 */
function planEndpoints(fc, targets) {
    const servos = [];
    const problems = [];
    deflectionGroups(fc).filter((g) => targets[g.key]).forEach((g) => {
        g.surfaces.forEach((id, i) => {
            const cfg = fc.servoConfig[g.servos[i]];
            if (middleInRange(cfg)) servos.push(plannedServo(fc, g, i, targets[g.key]));
            else problems.push({ code: 'MIDDLE_RANGE', surface: id, value: cfg.middle });
        });
    });
    return { servos, problems };
}

// The boxes as they are after saving targets: what the sliders show. The neutral point keeps
// its range as loaded: from a middle beyond NEUTRAL_RANGE_US it would shrink during the drag.
function plannedGroups(fc, targets) {
    const loaded = deflectionGroups(fc);
    const planned = Object.fromEntries(planEndpoints(fc, targets).servos.map((s) => [s.index, s]));
    return deflectionGroups({ ...fc, servoConfig: { ...fc.servoConfig, ...planned } }).map((g, i) => ({
        ...g, functions: g.functions.map((f, k) => (f.id === NEUTRAL ? { ...loaded[i].functions[k], value: f.value } : f)),
    }));
}

/*
 * Ailerons move the two sides against each other: Up / Down are shown on one side only, the
 * right, outer segment first in the page order (both sides running alike would look like
 * camber and mislead); the value still goes to both sides, mirrored, on saving. The neutral
 * point and every other surface show both sides.
 */
const ONE_SIDE = { aileron: ['up', 'down'] };
function shownSurfaces(fc, g, fnId) {
    if (!(ONE_SIDE[g.role] || []).includes(fnId) || g.surfaces.length < 2) return g.surfaces.map((id, i) => i);
    const right = g.surfaces.findIndex((id) => (fc.surfaces.find((s) => s.id === id) || {}).side === 'R');
    return [right >= 0 ? right : g.surfaces.length - 1];
}

/*
 * Outputs to hold for a box's slider at a value in % (the unlocked slider): the servos shown
 * for it on their middle or endpoint as saving that value, together with the values set for
 * the box before (set), would write it, [{ index, us }].
 */
function holdTargets(fc, groupKeyValue, fnId, pct, set = {}) {
    const g = deflectionGroups(fc).find((x) => x.key === groupKeyValue);
    if (!g) return [];
    return shownSurfaces(fc, g, fnId).map((i) => {
        const next = plannedServo(fc, g, i, { ...set, [fnId]: pct });
        return { index: next.index, us: fnId === NEUTRAL ? next.middle : next[endpointField(outputSide(next, dirOf(g.role, fnId)))] };
    });
}

/*
 * The 3D model of the page (SITL has no servos to look at): each shown surface of the box at
 * the slider's share of its full throw, its own way: { surfaceId: -1..+1 } (generator
 * convention, as js/servoWizardViewer.js deflections).
 */
function surfaceDeflections(fc, groupKeyValue, fnId, pct) {
    const g = deflectionGroups(fc).find((x) => x.key === groupKeyValue);
    if (!g) return {};
    const share = Math.max(-100, Math.min(100, pct)) / 100;
    const dir = dirOf(g.role, fnId);
    return Object.fromEntries(shownSurfaces(fc, g, fnId).map((i) => [g.surfaces[i], dir * share]));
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
const isServoUs = (us) => Number.isInteger(us) && us >= 500 && us <= 2500;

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
    surfaceDirections,
    deflectionGroups,
    plannedGroups,
    planEndpoints,
    holdTargets,
    surfaceDeflections,
};

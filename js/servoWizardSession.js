'use strict';

/*
 * Servo wizard session: drives one servo at a time without any firmware
 * change and restores the previous state afterwards.
 *
 * Method (measured in SITL, INAV maintenance-10.x):
 *   - MSP2_INAV_SET_SERVO_CONFIG writes RAM only and recomputes the scaling
 *     (fc_msp.c:431-438). Nothing reaches the EEPROM unless saved.
 *   - With rate 0 every servo sits exactly at its middle, sticks have no
 *     effect (servos.c:851-874). Shifting middle on one servo drives only
 *     that servo; the firmware clamps to min/max (servos.c:874).
 *   - A power cycle of the FC brings back the saved state.
 *
 * The session talks to the FC through an injected adapter, so it can be
 * tested without hardware. Every call rejects if the FC did not answer:
 *   io.readServoConfig()          -> Promise<[{ min, max, middle, rate }] x 18>
 *   io.writeServoConfig(i, cfg)   -> Promise
 *   io.isArmed()                  -> Promise<boolean>
 */

import { SW_INPUT, ruleActive, inputValue, isPlaceholder, sameLogicCondition as sameLogicConditionFields, sameMotorRule } from './servoWizardGenerator.js';

// The firmware cuts (value + 2) * 1000 to whole numbers: it may answer one less than it was sent
// (sameMotorRule; fc_msp.c:448-454)
const MOTOR_ROUNDING = 1;

// Distance from middle a servo is driven to while identifying, chosen on the safety page.
// Small by default: a servo that is not centred, or a function whose end stop is near 1500 us
// (spoiler closed, gear retracted), must not be driven hard into its stop. Never beyond the
// endpoints min / max of the Outputs tab (the firmware clamps there too, servos.c:874).
const DRIVE_OFFSETS_US = [100, 175, 250];
const DRIVE_OFFSET_US = DRIVE_OFFSETS_US[0];
// Searching a surface (oscillate): the servo swings by DRIVE_OFFSET_US to both sides of its
// middle, one period in OSCILLATE_PERIOD_MS, a new middle written about every OSCILLATE_STEP_MS
// (plus the time the FC takes to answer)
const OSCILLATE_PERIOD_MS = 1200;
const OSCILLATE_STEP_MS = 60;

// Servo output while oscillating, t ms after the start: rest +/- offset as a sine, never
// beyond min or max (servos.c:874)
function oscillateTarget(cfg, t, offset = DRIVE_OFFSET_US) {
    const rest = Math.max(cfg.min, Math.min(cfg.middle, cfg.max));
    const us = Math.round(rest + offset * Math.sin(2 * Math.PI * t / OSCILLATE_PERIOD_MS));
    return Math.max(cfg.min, Math.min(us, cfg.max));
}

// Mixer inputs that carry throttle, src/main/flight/servos.h:30, :34
const THROTTLE_INPUTS = [3, 7];
const PLATFORM_AIRPLANE = 1;   // src/main/flight/mixer.h:39

// One servo config (min, max, middle, rate), and a list of them
const sameServoConfig = (a, b) => !!a && !!b && ['min', 'max', 'middle', 'rate'].every((k) => a[k] === b[k]);
const sameConfig = (a, b) => a.length === b.length && a.every((x, i) => sameServoConfig(x, b[i]));

// Used rules only: the firmware list ends at the first rule with rate 0 (servos.c:170)
function usedRules(rules) {
    const out = [];
    for (const r of rules || []) {
        if (!r.rate) break;
        out.push(r);
    }
    return out;
}

// The arming status for a watchdog: true, false, or null if the FC did not answer (a stale
// status must not count as disarmed)
async function readArmed(io) {
    try {
        return await io.isArmed();
    } catch (e) {
        return null;
    }
}

/*
 * The wizard's driving state left in RAM by an interrupted run (connection lost,
 * FC still powered). Every build has at least two servos and every run drives
 * from servo 1, so servo 1 and 2 at rate 0 is that state, whatever the servo
 * count of the interrupted run was. A single servo at rate 0 is a valid setup.
 */
function isLeftover(config, firstServo = 1) {
    return config.length > firstServo + 1 && config[firstServo].rate === 0 && config[firstServo + 1].rate === 0;
}

/*
 * Where to drive a servo for identification, and in which direction that is.
 * The wizard measures the direction a surface moves for an output above middle.
 * Up by offset if there is room (or at least as much as below), else
 * down, and the clicked direction is inverted (sign -1). Never beyond min or max.
 */
function driveTarget(cfg, offset = DRIVE_OFFSET_US) {
    const rest = Math.max(cfg.min, Math.min(cfg.middle, cfg.max)); // servos.c:874
    const up = cfg.max - rest;
    const down = rest - cfg.min;
    if (up >= offset || up >= down) {
        return { us: rest + Math.min(offset, up), sign: 1 };
    }
    return { us: rest - Math.min(offset, down), sign: -1 };
}

class ServoWizardSession {
    constructor(io, opts = {}) {
        this.io = io;
        this.firstServo = opts.firstServo ?? 1;
        // Only the servos of the build are ever touched; undefined = up to the last servo
        this.count = opts.count;
        this.snapshot = null;
        this.driven = null;
        this.drivenSign = 0;
        this.active = false;
        this.restored = false;
        // while searching: { index, loop: Promise } of the oscillating servo (oscillate)
        this.osc = null;
        // us off middle for oscillate and drive (safety page choice)
        this.offset = DRIVE_OFFSETS_US.includes(opts.offset) ? opts.offset : DRIVE_OFFSET_US;
        this.sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.now = opts.now || (() => Date.now());
    }

    // The FC may still have the driving state: running, or a restore did not get through
    get pending() {
        return !!this.snapshot && !this.restored;
    }

    get oscillating() {
        return !!this.osc;
    }

    // Servo numbers of the build
    indexes() {
        const end = this.count === undefined ? this.snapshot.length : Math.min(this.snapshot.length, this.firstServo + this.count);
        const out = [];
        for (let i = this.firstServo; i < end; i++) out.push(i);
        return out;
    }

    // Read and keep the current servo config, then set the rate of the build's servos to 0.
    // Other servos keep their config: a servo without a rule there would sit at middle
    // instead of following its mix (an ESC on such an output would get half throttle).
    // A write that fails ends the session and puts the servos already at rate 0 back; if that
    // fails too the session stays pending (the next restore tries again), but never active.
    async begin() {
        if (await this.io.isArmed()) {
            throw new Error('ARMED');
        }
        const current = (await this.io.readServoConfig()).map((c) => ({ ...c }));
        // Taking the driving state as the snapshot would make "restore" keep the servos
        // without stick control, and a shifted middle.
        if (isLeftover(current, this.firstServo)) throw new Error('LEFTOVER');
        this.snapshot = current;
        this.restored = false;
        this.active = true;
        try {
            for (const i of this.indexes()) {
                await this.write(i, { ...this.snapshot[i], rate: 0 });
            }
        } catch (e) {
            await this.restore().catch(() => {});
            throw e;
        }
        this.driven = null;
    }

    // Every write of a run checks first that no restore has started since
    async write(index, cfg) {
        this.assertActive();
        await this.io.writeServoConfig(index, cfg);
    }

    // Stop the oscillation and wait until its last write is through, so nothing writes after
    // the caller's next write (hold, centre, restore)
    async stopOscillation() {
        const osc = this.osc;
        this.osc = null;
        if (osc) await osc.loop;
    }

    /*
     * Servo at `position` swings to both sides of its middle (searching the surface; the
     * direction does not matter yet). Returns after the first write; the swing goes on in the
     * background until hold (drive), centre, another position or restore. A write the FC does
     * not answer ends the swing (the watchdog then restores).
     */
    async oscillate(position) {
        this.assertActive();
        const index = this.indexFor(position);
        await this.stopOscillation();
        if (this.driven !== null && this.driven !== index) {
            await this.write(this.driven, { ...this.snapshot[this.driven], rate: 0 });
        }
        this.driven = index;
        this.drivenSign = 0;
        const cfg = this.snapshot[index];
        const start = this.now();
        const osc = { index };
        const step = () => this.write(index, { ...cfg, middle: oscillateTarget(cfg, this.now() - start, this.offset), rate: 0 });
        await step();
        // set before the loop starts: it runs while this.osc is this swing
        this.osc = osc;
        osc.loop = (async () => {
            while (this.osc === osc && this.active) {
                await this.sleep(OSCILLATE_STEP_MS);
                if (this.osc !== osc || !this.active) break;
                try {
                    await step();
                } catch (e) {
                    if (this.osc === osc) this.osc = null;
                    break;
                }
            }
        })();
        return { index };
    }

    indexFor(position) {
        const index = this.firstServo + position;
        if (position < 0 || index >= this.snapshot.length || (this.count !== undefined && position >= this.count)) {
            throw new Error('RANGE');
        }
        return index;
    }

    // Servo at `position` (0 = firstServo) off its middle (driveTarget) and held there, the one
    // before back to middle. After oscillate(): the surface stops in one clear direction.
    async drive(position) {
        this.assertActive();
        const index = this.indexFor(position);
        await this.stopOscillation();
        if (this.driven !== null && this.driven !== index) {
            await this.write(this.driven, { ...this.snapshot[this.driven], rate: 0 });
            this.driven = null;
        }
        const cfg = this.snapshot[index];
        const target = driveTarget(cfg, this.offset);
        await this.write(index, { ...cfg, middle: target.us, rate: 0 });
        this.driven = index;
        this.drivenSign = target.sign;
        return { index, us: target.us, sign: target.sign };
    }

    // Direction for an output above middle, from the direction the user saw (+1/-1)
    measured(seen) {
        if (this.driven === null || !this.drivenSign) throw new Error('NOT_DRIVEN');
        return seen * this.drivenSign;
    }

    // Driven servo back to middle (for "again": center, then drive again).
    async center() {
        this.assertActive();
        await this.stopOscillation();
        if (this.driven !== null) {
            await this.write(this.driven, { ...this.snapshot[this.driven], rate: 0 });
            this.driven = null;
        }
    }

    // Write the saved config back and read it again; true if identical.
    // Ends the run first, so a drive still waiting for the FC writes nothing more.
    async restore() {
        if (!this.snapshot) return true;
        this.active = false;
        await this.stopOscillation();
        this.driven = null;
        for (const i of this.indexes()) {
            await this.io.writeServoConfig(i, this.snapshot[i]);
        }
        const after = await this.io.readServoConfig();
        this.restored = sameConfig(after, this.snapshot);
        return this.restored;
    }

    // Called by the UI on a timer: aborts and restores as soon as the FC is armed,
    // or when the arming status cannot be read (a stale status must not count as disarmed).
    async watchdog() {
        if (!this.active) return 'idle';
        const armed = await readArmed(this.io);
        if (armed === false) return 'ok';
        await this.restore();
        return armed ? 'aborted' : 'lost';
    }

    assertActive() {
        if (!this.active) throw new Error('NOT_ACTIVE');
    }
}

/*
 * Check page without a radio: the servos show a stick or switch position the way the final
 * mixer moves them for it. The direction per servo is the firmware's mix (servos.c:843-874):
 *   sign of (sum over its rules of input * rule rate / 100) * servo rate,
 * with the inputs at +1 / -1 for full stick. The check tests direction and assignment, not
 * throws: every moving servo goes the whole distance of the safety page (100 / 175 / 250 us),
 * whatever its mixer share. Servos in `scaled` (functions with an end stop near the middle:
 * spoilers, gear, mast, free channels) keep their share of that distance. Never beyond min / max.
 * A servo with tilt (it turns a motor, js/vtolBuild.js) goes to its real position instead.
 *   mixer: { rules: [{ target, input, rate }], servos: [{ index, min, max, middle, rate, tilt? }] }
 */
function poseTargets(mixer, inputs, offset = DRIVE_OFFSET_US, scaled = []) {
    return mixer.servos.map((s) => {
        // a rule with a switch condition acts only in its switch position, input MAX is always
        // full (ruleActive, inputValue: as the expected directions of the checks)
        const sum = mixer.rules.filter((r) => r.target === s.index && ruleActive(r, inputs))
            .reduce((v, r) => v + inputValue(r.input, inputs) * r.rate / 100, 0);
        const mix = sum * s.rate / 100;
        const share = Math.max(-1, Math.min(1, mix));
        const u = s.tilt || scaled.includes(s.index) ? share : Math.sign(mix);
        const tilt = u > 0 ? s.max - s.middle : s.middle - s.min;
        const us = Math.round(s.middle + u * (s.tilt ? tilt : offset));
        return { index: s.index, us: Math.max(s.min, Math.min(s.max, us)) };
    });
}

/*
 * Holds a pose on the check page: the servos of the final mixer at fixed outputs (rate 0,
 * middle = target, as on the identification page), until release() writes the final config
 * back. Not while armed: show() refuses, and watchdog() releases as soon as the FC is armed
 * or its status cannot be read (frozen surfaces with a running motor).
 * opts: { offset: distance of the safety page, scaled: servo indexes for poseTargets, sleep }
 */
const POSE_NEUTRAL_MS = 400; // every pose starts from neutral this long

class ControlPose {
    constructor(io, servos, opts = {}) {
        this.io = io;
        this.servos = servos.map((s) => ({ ...s }));
        this.offset = DRIVE_OFFSETS_US.includes(opts.offset) ? opts.offset : DRIVE_OFFSET_US;
        this.scaled = opts.scaled || [];
        this.sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.posed = false;
        this.targets = null;
    }

    async hold(targets) {
        for (const t of targets) {
            const cfg = this.servos.find((s) => s.index === t.index);
            await this.io.writeServoConfig(t.index, { ...cfg, middle: t.us, rate: 0 });
        }
    }

    // Every pose starts from neutral, so each click shows a movement, also the same check again
    async show(mixer, inputs) {
        if (await this.io.isArmed()) throw new Error('ARMED');
        const targets = poseTargets({ rules: mixer.rules, servos: this.servos }, inputs, this.offset, this.scaled);
        this.posed = true;
        this.targets = null;
        const neutral = poseTargets({ rules: [], servos: this.servos }, {});
        // a tilt servo goes straight to its position: never swing a motor through the middle
        await this.hold(neutral.filter((x, k) => !this.servos[k].tilt));
        await this.sleep(POSE_NEUTRAL_MS);
        if (await this.io.isArmed()) {
            await this.release();
            throw new Error('ARMED');
        }
        this.targets = targets;
        // servos that stay at neutral already stand there
        await this.hold(targets.filter((x, k) => this.servos[k].tilt || x.us !== neutral[k].us));
        return targets;
    }

    // Final config back: the sticks of a radio move the surfaces again. Posed until every
    // write was answered: a failed write leaves it posed, so the next release (watchdog,
    // apply, leaving) tries again instead of saving a pose to the EEPROM.
    async release() {
        if (!this.posed) return false;
        for (const s of this.servos) {
            await this.io.writeServoConfig(s.index, { ...s });
        }
        this.posed = false;
        this.targets = null;
        return true;
    }

    async watchdog() {
        if (!this.posed) return 'idle';
        const armed = await readArmed(this.io);
        if (armed === false) return 'ok';
        await this.release();
        return armed ? 'released' : 'lost';
    }
}

/*
 * Leftovers of a lost connection (USB pulled, FC kept powered by its flight battery): the
 * MANUAL mode slot of the wizards and servos held by the Throws Wizard stay in the FC's RAM,
 * and the next EEPROM write anywhere would keep them. Before the slot is set or a servo is
 * first held a record goes to the configurator store, and is removed once undone:
 *   record: { slot: mode slot index | null, slotBefore: [permanentId, aux, startStep,
 *             endStep] | null (MSP_SET_MODE_RANGE fields of the slot before),
 *             servos: { index: original servo config, with unsaved: the config the Throws
 *             Wizard left in RAM after a lock, not saved yet } }
 * On the next connection to that FC the plan undoes what is still on it (RAM only):
 *   - the slot, if it still is exactly the wizards' MANUAL range (permanent id 12 on CH5
 *     over 900..2100 us, fc_msp_box.c:70, rc_modes.c:239-251); an unused slot goes back with
 *     ARM (0), whose box always exists (fc_msp.c:2300)
 *   - every recorded servo whose config still has the hold pattern (heldConfig: rate 0,
 *     endpoints only widened to the held middle) or still exactly its unsaved config gets its
 *     original config
 * modeRanges: FC.MODE_RANGES as read; servoConfig: [{ min, max, middle, rate }] as read.
 * Returns { slotWrite: MSP_SET_MODE_RANGE payload | null, servoWrites: [{ index, cfg }] }.
 */
const RECOVERY_MANUAL_ID = 12;
const RECOVERY_RANGE_US = [900, 2100];

function isHoldPattern(cfg, orig) {
    if (!cfg || !orig || cfg.rate !== 0 || !orig.rate) return false;
    return cfg.min <= orig.min && cfg.max >= orig.max
        && (cfg.min === orig.min || cfg.min === cfg.middle)
        && (cfg.max === orig.max || cfg.max === cfg.middle);
}

function holdRecoveryPlan({ record, modeRanges = [], servoConfig = [] }) {
    const plan = { slotWrite: null, servoWrites: [] };
    if (!record) return plan;
    const m = Number.isInteger(record.slot) ? modeRanges[record.slot] : null;
    const b = record.slotBefore;
    if (m && Array.isArray(b) && m.id === RECOVERY_MANUAL_ID && m.auxChannelIndex === 0
        && m.range && m.range.start === RECOVERY_RANGE_US[0] && m.range.end === RECOVERY_RANGE_US[1]) {
        plan.slotWrite = [record.slot, b[2] < b[3] ? b[0] : 0, b[1], b[2], b[3]];
    }
    Object.entries(record.servos || {}).forEach(([i, orig]) => {
        if (isHoldPattern(servoConfig[i], orig) || sameServoConfig(servoConfig[i], orig.unsaved)) plan.servoWrites.push({ index: +i, cfg: { min: orig.min, max: orig.max, middle: orig.middle, rate: orig.rate } });
    });
    return plan;
}

/*
 * Lowest and highest servo number over several rule lists (one per mixer
 * profile), as the firmware counts them at boot (servos.c:161-183): each list
 * ends at the first rule with rate 0. Returns { lo, hi } or null without rules.
 */
function servoRange(lists) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const rules of lists) {
        for (const r of rules || []) {
            if (!r.rate) break; // servos.c:170
            lo = Math.min(lo, r.target);
            hi = Math.max(hi, r.target);
        }
    }
    return lo === Infinity ? null : { lo, hi };
}

/*
 * Does the FC need the provisional mixer and a reboot before the servos can
 * be driven? Servo outputs are created at boot from the lowest and highest
 * servo number in the saved mixer rules of all mixer profiles (servos.c:161-183,
 * :213-216). The outputs during identification must be the ones the final mixer
 * gets after its reboot, else a servo number ends up on another pad. The final
 * mixer uses firstServo..firstServo+count-1 in this profile and leaves the other
 * profile as it is.
 * rules:      [{ target, input, rate }] of the current profile, as saved on the FC
 * otherRules: rules of the other mixer profile
 */
function needsProvisionalMixer(rules, count, otherRules = [], firstServo = 1) {
    const now = servoRange([rules, otherRules]);
    const after = servoRange([[{ target: firstServo, rate: 1 }, { target: firstServo + count - 1, rate: 1 }], otherRules]);
    return !now || now.lo !== after.lo || now.hi !== after.hi;
}

/*
 * Does "next" on the build page go through the provisional mixer and a reboot? Besides the
 * servo range (needsProvisionalMixer), the FLAPERON flag and the number of motor outputs
 * only take effect at boot (mixer.c:206-209, computeMotorCount runs once). A changed motor
 * count moves every servo output to another pad (pwm_mapping.c: servos after the motors),
 * so identification must run on the boot with the final motor rules.
 *   flapsNow / flapsAfter:   hasFlaps on the FC / of the build
 *   motorsNow / motorsAfter: motor outputs at boot now / with the build's motor rules (motorOutputCount)
 */
function provisionalNeeded({ rules, count, otherRules = [], flapsNow, flapsAfter, motorsNow, motorsAfter }) {
    return needsProvisionalMixer(rules, count, otherRules) || !!flapsNow !== !!flapsAfter
        || (motorsNow ?? 0) !== (motorsAfter ?? motorsNow ?? 0);
}

/*
 * Checks before anything is backed up or written. Returns problems [{ code, severity, ... }]:
 *   NOT_AIRPLANE       the FC is not saved as an airplane; the wizard does not change the
 *                      platform (the motor mixer would stay that of the old platform)
 *   THROTTLE_ON_SERVO  a rule with a throttle input on a servo (ESC on a servo output):
 *                      with rate 0 or the provisional mixer that output would sit at middle,
 *                      about half throttle, instead of minimum (servos.c:801-804)
 *   LEFTOVER           the driving state of an interrupted run, it must not become the backup
 */
/*
 * pwmOutput: feature PWM_OUTPUT_ENABLE (undefined = not known). Without it the firmware drives
 * the servo pins low as GPIO (pwm_output.c:220-227): nothing would move while identifying.
 * sitl: the SITL has no servo pins, the feature does not matter there.
 * motorSlots: every motor slot of the current mixer profile (motorMixerSlots). A gap is refused: the
 * wizard writes and restores the rules without it, which would move a motor to another output.
 */
function preflight({ platformType, rules, otherRules, servoConfig, pwmOutput, sitl, motorSlots }) {
    const problems = [];
    if (Number(platformType) !== PLATFORM_AIRPLANE) {
        problems.push({ code: 'NOT_AIRPLANE', severity: 'error' });
    }
    if (pwmOutput === false && !sitl) {
        problems.push({ code: 'PWM_OUTPUT_DISABLED', severity: 'error' });
    }
    const throttle = [...(rules || []), ...(otherRules || [])]
        .filter((r) => r.rate && THROTTLE_INPUTS.includes(r.input))
        .map((r) => r.target);
    if (throttle.length) {
        problems.push({ code: 'THROTTLE_ON_SERVO', severity: 'error', servos: [...new Set(throttle)].sort((a, b) => a - b) });
    }
    if (isLeftover(servoConfig || [])) {
        problems.push({ code: 'LEFTOVER', severity: 'error' });
    }
    const gap = motorSlotGap(motorSlots);
    if (gap) problems.push({ code: 'MOTOR_SLOT_GAP', severity: 'error', count: gap.empty, limit: gap.used });
    return problems;
}

// Is the saved mixer the wizard's provisional one (wizard interrupted)?
function isProvisionalMixer(rules) {
    const used = usedRules(rules);
    if (used.length === 0) return false;
    return used.every((r, i) => r.input === SW_INPUT.FEATURE_FLAPS && r.rate === 1 && r.target === used[0].target + i);
}

/*
 * What to do when the mixer tab opens and the configurator store may hold an
 * interrupted run. The servo config is never changed by the provisional
 * mixer, so the backup's servo config is the true baseline: if the FC differs
 * from it, the FC still has the wizard's RAM state (rate 0, middle 1750, or the
 * unsaved final config) and gets the backup back before anything else happens.
 *   run:          the stored run or null
 *   fcKey:        key of the connected FC
 *   rules:        saved servo mixer rules [{ target, input, rate }]
 *   servoConfig:  current servo config of the FC [{ min, max, middle, rate }]
 *   provisional:  the FC has the run's provisional mixer (a build without servos has no rule)
 * Returns { page: null | 'safety' | 'interrupted', restoreServoConfig, restoreLogicConditions, motorSlots, warnProvisional }.
 * motorSlots: motor rule slots the run wrote (run.motorSlots); restoring writes the backup's back.
 * restoreLogicConditions: slots the motor lock wrote in RAM (run.lcTouched); written back
 * from the backup in any case, so neither "abort" (which may save) nor "continue" keeps them.
 */
function resumePlan({ run, fcKey, rules, servoConfig, provisional = isProvisionalMixer(rules) }) {
    if (!run || run.fc !== fcKey) {
        return { page: null, restoreServoConfig: false, restoreLogicConditions: [], motorSlots: 0, warnProvisional: isProvisionalMixer(rules) };
    }
    const baseline = run.backup && run.backup.servoConfig;
    const restoreServoConfig = !!baseline && !sameConfig(servoConfig, baseline);
    const page = run.phase === 'safety' && provisional && !restoreServoConfig ? 'safety' : 'interrupted';
    const restoreLogicConditions = Array.isArray(run.lcTouched) ? run.lcTouched.slice() : [];
    // Runs stored before the wizard wrote motor rules have no motorSlots: nothing to restore there
    const motorSlots = Number.isInteger(run.motorSlots) && run.motorSlots > 0 ? run.motorSlots : 0;
    return { page, restoreServoConfig, restoreLogicConditions, motorSlots, warnProvisional: false };
}

function sameRule(a, b) {
    return a.target === b.target && a.input === b.input && a.rate === b.rate
        && (a.speed || 0) === (b.speed || 0) && (a.condition ?? -1) === (b.condition ?? -1);
}

/*
 * The pilot's own servo rules of a mixer profile that the final mixer deletes, to be named before
 * Apply. Not among them: rules written again as they are, rules of the last run, the wizard's
 * placeholders, and `told` (keepCompensation's, the page has notes of its own for them).
 *   before: the FC's rules before the run, after: the final mixer
 *   last:   stored result of the last run { rules: [[target, input, rate]], lc: [{ index }] } or
 *           null. A rule is one of these by servo and input, as in wizardPreview: weights are
 *           tuned on the Mixer tab. Several on one servo and input (camber): the same weight
 *           first, and none with a condition that is not the wizard's. A rule with the wizard's
 *           condition comes before one without.
 * Every rule of `last` and `after` stands for one rule only.
 */
function lostServoRules(before, after, last, told = []) {
    const take = (list, match) => {
        const i = list.findIndex(match);
        if (i >= 0) list.splice(i, 1);
        return i >= 0;
    };
    const slots = last?.lc && new Set(last.lc.map((c) => c.index));
    const lastRules = [...(last?.rules || [])];
    const written = [...after];
    const all = usedRules(before);
    const wizardFirst = [...all.filter((r) => slots?.has(r.condition)), ...all.filter((r) => !slots?.has(r.condition))];
    const replaced = new Set();
    for (const sameRate of [true, false]) {
        wizardFirst.filter((r) => !replaced.has(r) && (!slots || (r.condition ?? -1) === -1 || slots.has(r.condition))).forEach((r) => {
            if (take(lastRules, ([target, input, rate]) => target === r.target && input === r.input && (!sameRate || rate === r.rate))) replaced.add(r);
        });
    }
    replaced.forEach((r) => take(written, (w) => sameRule(w, r)));
    return all.filter((r) => !replaced.has(r) && !take(written, (w) => sameRule(w, r)) && !told.includes(r) && !isPlaceholder(r));
}

// Field by field, flags included
function sameLogicCondition(a, b) {
    return sameLogicConditionFields(a, b) && (a.flags || 0) === (b.flags || 0);
}

/*
 * Compare what was read back from the FC after a restore with the backup.
 * readBack: { mixer, servoRules (used rules), servoConfig, logicConditions, motorRules (used rules) }
 * lcTouched: logic condition slots the wizard wrote; others are not compared.
 * motorsTouched: the wizard wrote motor rules; then they are compared too
 * (backups taken before the wizard wrote motor rules hold none and are never compared).
 * Returns the names of the parts that differ, [] if the restore is complete.
 */
function restoreMismatches(backup, readBack, lcTouched = [], motorsTouched = false) {
    const out = [];
    const m = backup.mixer || {};
    const r = readBack.mixer || {};
    if (Number(m.platformType) !== Number(r.platformType) || Number(m.appliedMixerPreset) !== Number(r.appliedMixerPreset)
        || !!m.hasFlaps !== !!r.hasFlaps) out.push('mixer');
    const want = backup.servoRules.filter((x) => x.rate !== 0);
    const got = readBack.servoRules.filter((x) => x.rate !== 0);
    if (want.length !== got.length || !want.every((x, i) => sameRule(x, got[i]))) out.push('servoRules');
    if (!sameConfig(readBack.servoConfig, backup.servoConfig)) out.push('servoConfig');
    if (!lcTouched.every((i) => sameLogicCondition(readBack.logicConditions[i], backup.logicConditions[i]))) out.push('logicConditions');
    if (motorsTouched) {
        const wantM = backup.motorRules || [];
        const gotM = readBack.motorRules || [];
        if (!Array.isArray(backup.motorRules) || wantM.length !== gotM.length || !wantM.every((x, i) => sameMotorRule(x, gotM[i], MOTOR_ROUNDING))) {
            out.push('motorRules');
        }
    }
    return out;
}

/*
 * Payload of MSP2_COMMON_SET_MOTOR_MIXER for one slot (fc_msp.c:2830-2839): index (U8),
 * then throttle, roll, pitch, yaw each as U16 little endian of (value + 2) * 1000.
 * r: { index, throttle, roll, pitch, yaw }
 */
function motorRulePayload(r) {
    const out = [r.index];
    [r.throttle, r.roll, r.pitch, r.yaw].forEach((v) => {
        const u = Math.round((Math.max(-2, Math.min(2, +v || 0)) + 2) * 1000);
        out.push(u & 0xff, (u >> 8) & 0xff);
    });
    return out;
}

/*
 * Motor rule writes that put the backup's motor rules back: slots 0..n-1 with the
 * backup, the further slots the wizard wrote with throttle 0 (unused).
 * backupRules: used motor rules of the backup; slots: number of slots the wizard wrote.
 */
function motorRestoreWrites(backupRules, slots) {
    const n = Math.max((backupRules || []).length, slots || 0);
    const out = [];
    for (let i = 0; i < n; i++) {
        const r = (backupRules || [])[i];
        out.push({ index: i, throttle: r ? r.throttle : 0, roll: r ? r.roll : 0, pitch: r ? r.pitch : 0, yaw: r ? r.yaw : 0 });
    }
    return out;
}

/*
 * Logic conditions as they were before the run: the slots the run wrote (touched) from its
 * backup, the others as read. A second pass ("identify again") plans from these.
 */
function logicBeforeRun(current, touched, backup) {
    return current.map((c, i) => (touched.includes(i) ? { ...backup[i] } : c));
}

/*
 * Logic condition writes that put the backup back into the slots the run wrote (touched),
 * without those that get a condition of the new plan (planned: [{ index, ... }]).
 */
function logicRestoreWrites(backup, touched, planned = []) {
    const taken = new Set(planned.map((c) => c.index));
    return touched.filter((i) => !taken.has(i)).map((i) => ({ index: i, ...backup[i] }));
}

/*
 * Servo configs of the final mixer for every servo of the build (indexes): the identified
 * ones as planned, the others (nothing moved) as before the run, since an earlier pass may
 * have written them. planned: buildMixer().servos; backup: servo configs by servo number.
 */
function finalServoConfigs(indexes, planned, backup) {
    return indexes.map((index) => {
        const { min, max, middle, rate } = planned.find((s) => s.index === index) || backup[index];
        return { index, min, max, middle, rate };
    });
}

// Identification answers by servo position: undefined = not asked yet, null = nothing moved.
// The next position without an answer after pos, else the first one; undefined when all have one
function nextOpenPosition(assignment, count, pos) {
    const open = Array.from({ length: count }, (_, p) => p).filter((p) => assignment[p] === undefined);
    return open.find((p) => p > pos) ?? open[0];
}

// Every "nothing moved" asked again: a skipped element taken back may be on any of them
const reopenEmpty = (assignment) => assignment.map((a) => a ?? undefined);

/*
 * MSP.promise resolves with false when the request was never sent (queue busy,
 * retries used up, js/msp.js:507-512); the FC state objects then still hold old
 * values. An answer flagged error is the FC refusing it (MSP_RESULT_ERROR, e.g.
 * MSP_EEPROM_WRITE while armed, fc_msp.c:3149). The wizard treats both as errors.
 */
function mspResult(result, name) {
    if (result === false) throw new Error(`No answer to ${name}`);
    if (result?.error) throw new Error(`${name} refused by the FC`);
    return result;
}

/*
 * What closing the wizard window has to undo, independent of the page it is on:
 * the driving state of a running session, and anything written to RAM since the
 * backup (final mixer, servo config, motor lock), also if writing it failed half way.
 */
function closePlan({ applied, sessionActive, ramDirty }) {
    if (applied) return { restoreSession: false, restoreBackup: false };
    return { restoreSession: !!sessionActive, restoreBackup: !!ramDirty };
}

// Note on the safety page: only true without a saved provisional mixer is "nothing saved"
function safetyNote(provisionalSaved) {
    return provisionalSaved ? 'servoWizardSafetyProvisional' : 'servoWizardSafetyRam';
}

/*
 * Backup of everything the wizard may change, to be kept outside the FC
 * (configurator store) until the wizard has finished or restored.
 */
function makeBackup(fc) {
    return {
        version: 2, // 1: before a mixer with an unused motor slot before a used one was refused (hasMotorSlots)
        date: new Date().toISOString(),
        mixer: { ...fc.mixer },
        servoRules: fc.servoRules.map((r) => ({ ...r })),
        servoConfig: fc.servoConfig.map((c) => ({ ...c })),
        logicConditions: (fc.logicConditions || []).map((c) => ({ ...c })),
        // used motor rules of the current mixer profile (the wizard may change the motor count)
        motorRules: (fc.motorRules || []).map((r) => ({ ...r })),
        // every servo and motor slot of the other mixer profile, never written, only compared (profileMismatches)
        ...(fc.other ? { other: structuredClone(fc.other) } : {}),
    };
}

// Whether the backup's motor rules are known to be the slots 0, 1, 2 ... of the mixer. An older one
// can be from a mixer with a gap, which the rules read from the FC do not show (motorSlotGap).
const hasMotorSlots = (backup) => backup.version >= 2;

/*
 * Has the FC booted since the provisional mixer was saved? The servo outputs only
 * follow the saved mixer after a boot (servos.c:161-183), so identifying before that
 * would drive servo numbers on the outputs of the old mixer.
 * The proof is the FC's on time (MSP2_INAV_MISC2, seconds since boot, fc_msp.c:1006):
 * without a boot it has grown by at least the time passed since saving.
 *   saved: { uptime: on time right after saving (s), at: wall clock then (ms) }
 *   now:   { uptime: on time now (s), at: wall clock now (ms) }
 * Unknown values, or a clock running backwards, count as "not booted" (the safe side).
 */
const BOOT_TOLERANCE_S = 3; // whole seconds on the FC plus MSP round trips

function bootedSince(saved, now, toleranceS = BOOT_TOLERANCE_S) {
    const ok = (v) => typeof v === 'number' && Number.isFinite(v);
    if (!saved || !now || !ok(saved.uptime) || !ok(saved.at) || !ok(now.uptime) || !ok(now.at)) return false;
    const passed = (now.at - saved.at) / 1000;
    if (passed < 0) return false;
    return now.uptime + toleranceS < saved.uptime + passed;
}

/*
 * Where "continue" goes after an interruption. Identification needs the servo outputs
 * of the build: with a provisional mixer saved by this run, the FC must hold it and
 * must have booted since; otherwise back to the step that writes it and reboots.
 *   provisionalSaved: the run saved a provisional mixer
 *   provisionalOnFc:  the FC's servo rules are that mixer (isProvisionalMixer)
 *   booted:           bootedSince(...)
 * Returns 'safety' or 'reboot'.
 */
function continuePage({ provisionalSaved, provisionalOnFc, booted }) {
    if (!provisionalSaved) return 'safety';
    return provisionalOnFc && booted ? 'safety' : 'reboot';
}

/*
 * Whether a reboot leaves fewer motor outputs than there are: outputs that drove a motor can then
 * carry a servo signal. before: motor counts the FC may have now (rules, backup, boot); a count
 * that is not known (null) counts as yes.
 */
function freesMotorOutputs(before, after) {
    return ![...before, after].every(Number.isInteger) || Math.max(...before) > after;
}

/*
 * MSP2_COMMON_MOTOR_MIXER as answered: { own, other }, every motor slot of the mixer profile (the
 * first `count`) and of the other one, unused ones too (throttle 0). FC.MOTOR_RULES drops those, so
 * a rule behind an unused slot moves up there. null if the answer cannot be read.
 */
function motorMixerSlots(data, count) {
    if (!data || !data.byteLength || data.byteLength % 8 !== 0) return { own: null, other: null };
    const value = (at) => (data.getUint16(at, true) - 2000) / 1000;
    const slots = Array.from({ length: data.byteLength / 8 }, (_, i) => (
        { throttle: value(i * 8), roll: value(i * 8 + 2), pitch: value(i * 8 + 4), yaw: value(i * 8 + 6) }));
    return { own: slots.slice(0, count), other: slots.slice(count) };
}

/*
 * MSP2_INAV_SERVO_MIXER as answered: { own, other }, every servo rule slot of the active mixer profile
 * (the first `count`) and of the other one (fc_msp.c:652-660: active first, then nextMixerProfileIndex,
 * not profile 1 and 2). null if the answer cannot be read.
 */
function servoMixerSlots(data, count) {
    if (!data || !data.byteLength || data.byteLength % 6 !== 0) return { own: null, other: null };
    const slots = Array.from({ length: data.byteLength / 6 }, (_, i) => ({
        target: data.getUint8(i * 6), input: data.getUint8(i * 6 + 1), rate: data.getInt16(i * 6 + 2, true),
        speed: data.getUint8(i * 6 + 4), condition: data.getInt8(i * 6 + 5) }));
    return { own: slots.slice(0, count), other: slots.slice(count) };
}

// The fields MSP2_INAV_SET_MIXER writes (fc_msp.c:3751-3764), of the active mixer profile
const mixerFields = (m) => ({
    yawMotorDirection: Number(m.yawMotorDirection || 0), motorStopOnLow: Number(m.motorStopOnLow || 0), platformType: Number(m.platformType),
    hasFlaps: Number(m.hasFlaps || 0), appliedMixerPreset: Number(m.appliedMixerPreset) });
const sameFields = (a, b) => Object.keys(a).every((k) => a[k] === b[k]);
const sameMixerFields = (a, b) => sameFields(mixerFields(a), mixerFields(b));

// Slot lists of one mixer profile, unused slots too
const sameSlots = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameFields(x, b[i]));

/*
 * Both mixer profiles as read back against what may be saved. MSP writes go to the active profile,
 * and a switch on the radio changes that at any time while disarmed: a write may have landed in the other one.
 *   now:     { own: { mixer, servoRules, motorRules }, other: { servoRules, motorRules } }, every slot
 *   planned: { mixer, servoRules, motorWrites } of the run's profile: used servo rules in slot order,
 *            motor slots written [{ index, ... }]; the motor slots not written are not compared.
 *            null: only the other profile
 *   other:   the other profile before the run (makeBackup)
 * Returns [{ part, other }], [] if both are right.
 */
function profileMismatches(now, planned, other) {
    const out = [];
    if (planned) {
        if (!sameMixerFields(now.own.mixer, planned.mixer)) out.push({ part: 'mixer', other: false });
        const want = usedRules(planned.servoRules);
        const servos = now.own.servoRules.length >= want.length && now.own.servoRules.every((r, i) => (want[i] ? sameRule(r, want[i]) : !r.rate));
        if (!servos) out.push({ part: 'servoRules', other: false });
        const motors = planned.motorWrites.every((w) => {
            const r = now.own.motorRules[w.index];
            return !!r && (w.throttle ? sameMotorRule(r, w, MOTOR_ROUNDING) : !r.throttle);
        });
        if (!motors) out.push({ part: 'motorRules', other: false });
    }
    ['servoRules', 'motorRules'].forEach((part) => {
        if (!sameSlots(now.other[part], other?.[part])) out.push({ part, other: true });
    });
    return out;
}

// Both mixer profiles as read back against an earlier read, slot by slot (a gap in the rules may stay).
// Returns [{ part, other }] as profileMismatches
function profileChanges(now, before) {
    const own = profileMismatches({ other: now.own }, null, before.own).map(({ part }) => ({ part, other: false }));
    return [...(sameMixerFields(now.own.mixer, before.own.mixer) ? [] : [{ part: 'mixer', other: false }]), ...own, ...profileMismatches(now, null, before.other)];
}

/*
 * As bootedSince, for a power cycle at any later time. Less on time than at the mark is a boot
 * whatever the computer's clock says.
 */
function bootedAfter(mark, now) {
    return bootedSince(mark, now) || (Number.isFinite(mark?.uptime) && Number.isFinite(now?.uptime) && now.uptime < mark.uptime);
}

// The first unused motor slot with a used one behind it: { empty, used } (slot numbers), else null.
// A placeholder (throttle -1) is used.
function motorSlotGap(slots) {
    const empty = slots.findIndex((r) => !r.throttle);
    const used = empty < 0 ? -1 : slots.findIndex((r, i) => i > empty && r.throttle);
    return used < 0 ? null : { empty, used };
}

export {
    MOTOR_ROUNDING, freesMotorOutputs, motorMixerSlots, motorSlotGap, hasMotorSlots,
    servoMixerSlots, mixerFields, sameMixerFields, profileMismatches, profileChanges, bootedAfter, sameRule,
    ServoWizardSession, needsProvisionalMixer, isProvisionalMixer, makeBackup, resumePlan, isLeftover,
    driveTarget, servoRange, preflight, restoreMismatches, mspResult, closePlan, safetyNote, DRIVE_OFFSET_US, DRIVE_OFFSETS_US,
    oscillateTarget, OSCILLATE_PERIOD_MS, poseTargets, ControlPose,
    bootedSince, continuePage, BOOT_TOLERANCE_S, motorRestoreWrites, provisionalNeeded, motorRulePayload,
    holdRecoveryPlan, usedRules, lostServoRules, readArmed, sameServoConfig, sameConfig, sameLogicCondition,
    logicBeforeRun, logicRestoreWrites, finalServoConfigs, nextOpenPosition, reopenEmpty,
};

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

// Distance from middle a servo is driven to: about a quarter of a full throw, clearly visible
const DRIVE_OFFSET_US = 250;

// Mixer inputs that carry throttle, src/main/flight/servos.h:30, :34
const THROTTLE_INPUTS = [3, 7];
const PLATFORM_AIRPLANE = 1;   // src/main/flight/mixer.h:39

function sameConfig(a, b) {
    return a.length === b.length && a.every((x, i) =>
        x.min === b[i].min && x.max === b[i].max && x.middle === b[i].middle && x.rate === b[i].rate);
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
 * Up by DRIVE_OFFSET_US if there is room (or at least as much as below), else
 * down, and the clicked direction is inverted (sign -1). Never beyond min or max.
 */
function driveTarget(cfg) {
    const rest = Math.max(cfg.min, Math.min(cfg.middle, cfg.max)); // servos.c:874
    const up = cfg.max - rest;
    const down = rest - cfg.min;
    if (up >= DRIVE_OFFSET_US || up >= down) {
        return { us: rest + Math.min(DRIVE_OFFSET_US, up), sign: 1 };
    }
    return { us: rest - Math.min(DRIVE_OFFSET_US, down), sign: -1 };
}

class ServoWizardSession {
    constructor(io, opts = {}) {
        this.io = io;
        this.firstServo = opts.firstServo ?? 1;
        // Only the servos of the build are ever touched (S1); undefined = up to the last servo
        this.count = opts.count;
        this.snapshot = null;
        this.driven = null;
        this.drivenSign = 0;
        this.active = false;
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
    async begin() {
        if (await this.io.isArmed()) {
            throw new Error('ARMED');
        }
        const current = (await this.io.readServoConfig()).map((c) => ({ ...c }));
        // Taking the driving state as the snapshot would make "restore" keep the servos
        // without stick control, and a shifted middle (S2).
        if (isLeftover(current, this.firstServo)) throw new Error('LEFTOVER');
        this.snapshot = current;
        this.active = true;
        for (const i of this.indexes()) {
            await this.write(i, { ...this.snapshot[i], rate: 0 });
        }
        this.driven = null;
    }

    // Every write of a run checks first that no restore has started since (B10)
    async write(index, cfg) {
        this.assertActive();
        await this.io.writeServoConfig(index, cfg);
    }

    // Servo at `position` (0 = firstServo) off its middle (driveTarget), the one before back to middle.
    async drive(position) {
        this.assertActive();
        const index = this.firstServo + position;
        if (position < 0 || index >= this.snapshot.length || (this.count !== undefined && position >= this.count)) {
            throw new Error('RANGE');
        }
        if (this.driven !== null && this.driven !== index) {
            await this.write(this.driven, { ...this.snapshot[this.driven], rate: 0 });
            this.driven = null;
        }
        const cfg = this.snapshot[index];
        const target = driveTarget(cfg);
        await this.write(index, { ...cfg, middle: target.us, rate: 0 });
        this.driven = index;
        this.drivenSign = target.sign;
        return { index, us: target.us, sign: target.sign };
    }

    // Direction for an output above middle, from the direction the user saw (+1/-1)
    measured(seen) {
        if (this.driven === null) throw new Error('NOT_DRIVEN');
        return seen * this.drivenSign;
    }

    // Driven servo back to middle (for "again": center, then drive again).
    async center() {
        this.assertActive();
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
        this.driven = null;
        for (const i of this.indexes()) {
            await this.io.writeServoConfig(i, this.snapshot[i]);
        }
        const after = await this.io.readServoConfig();
        return sameConfig(after, this.snapshot);
    }

    // Called by the UI on a timer: aborts and restores as soon as the FC is armed (S5),
    // or when the arming status cannot be read (a stale status must not count as disarmed).
    async watchdog() {
        if (!this.active) return 'idle';
        let armed = null;
        try {
            armed = await this.io.isArmed();
        } catch (e) {
            armed = null;
        }
        if (armed === false) return 'ok';
        await this.restore();
        return armed ? 'aborted' : 'lost';
    }

    assertActive() {
        if (!this.active) throw new Error('NOT_ACTIVE');
    }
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
function preflight({ platformType, rules, otherRules, servoConfig }) {
    const problems = [];
    if (Number(platformType) !== PLATFORM_AIRPLANE) {
        problems.push({ code: 'NOT_AIRPLANE', severity: 'error' });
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
    return problems;
}

// Is the saved mixer the wizard's provisional one (wizard interrupted)?
function isProvisionalMixer(rules) {
    const used = [];
    for (const r of rules) {
        if (!r.rate) break;
        used.push(r);
    }
    if (used.length === 0) return false;
    return used.every((r, i) => r.input === 14 && r.rate === 1 && r.target === used[0].target + i);
}

/*
 * What to do when the mixer tab opens and the configurator store may hold an
 * interrupted run (S2). The servo config is never changed by the provisional
 * mixer, so the backup's servo config is the true baseline: if the FC differs
 * from it, the FC still has the wizard's RAM state (rate 0, middle 1750, or the
 * unsaved final config) and gets the backup back before anything else happens.
 *   run:          the stored run or null
 *   fcKey:        key of the connected FC
 *   rules:        saved servo mixer rules [{ target, input, rate }]
 *   servoConfig:  current servo config of the FC [{ min, max, middle, rate }]
 * Returns { page: null | 'safety' | 'interrupted', restoreServoConfig, restoreLogicConditions, motorSlots, warnProvisional }.
 * motorSlots: motor rule slots the run wrote (run.motorSlots); restoring writes the backup's back.
 * restoreLogicConditions: slots the motor lock wrote in RAM (run.lcTouched); written back
 * from the backup in any case, so neither "abort" (which may save) nor "continue" keeps them.
 */
function resumePlan({ run, fcKey, rules, servoConfig }) {
    if (!run || run.fc !== fcKey) {
        return { page: null, restoreServoConfig: false, restoreLogicConditions: [], motorSlots: 0, warnProvisional: isProvisionalMixer(rules) };
    }
    const baseline = run.backup && run.backup.servoConfig;
    const restoreServoConfig = !!baseline && !sameConfig(servoConfig, baseline);
    const page = run.phase === 'safety' && isProvisionalMixer(rules) && !restoreServoConfig ? 'safety' : 'interrupted';
    const restoreLogicConditions = Array.isArray(run.lcTouched) ? run.lcTouched.slice() : [];
    // Runs stored before the wizard wrote motor rules have no motorSlots: nothing to restore there
    const motorSlots = Number.isInteger(run.motorSlots) && run.motorSlots > 0 ? run.motorSlots : 0;
    return { page, restoreServoConfig, restoreLogicConditions, motorSlots, warnProvisional: false };
}

function sameRule(a, b) {
    return a.target === b.target && a.input === b.input && a.rate === b.rate
        && (a.speed || 0) === (b.speed || 0) && (a.condition ?? -1) === (b.condition ?? -1);
}

function sameLogicCondition(a, b) {
    return !!a && !!b && !!a.enabled === !!b.enabled && a.activatorId === b.activatorId && a.operation === b.operation
        && a.operandAType === b.operandAType && a.operandAValue === b.operandAValue
        && a.operandBType === b.operandBType && a.operandBValue === b.operandBValue && (a.flags || 0) === (b.flags || 0);
}

// Motor rules as the configurator reads them back (MotorMixRule.fromMsp: 3 decimals)
function sameMotorRule(a, b) {
    const eq = (x, y) => Math.round((+x || 0) * 1000) === Math.round((+y || 0) * 1000);
    return eq(a.throttle, b.throttle) && eq(a.roll, b.roll) && eq(a.pitch, b.pitch) && eq(a.yaw, b.yaw);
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
        if (!Array.isArray(backup.motorRules) || wantM.length !== gotM.length || !wantM.every((x, i) => sameMotorRule(x, gotM[i]))) {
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
 * MSP.promise resolves with false when the request was never sent (queue busy,
 * retries used up, js/msp.js:507-512); the FC state objects then still hold old
 * values. The wizard treats that as an error.
 */
function mspResult(result, name) {
    if (result === false) throw new Error(`No answer to ${name}`);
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
        version: 1,
        date: new Date().toISOString(),
        mixer: { ...fc.mixer },
        servoRules: fc.servoRules.map((r) => ({ ...r })),
        servoConfig: fc.servoConfig.map((c) => ({ ...c })),
        logicConditions: (fc.logicConditions || []).map((c) => ({ ...c })),
        // used motor rules of the current mixer profile (the wizard may change the motor count)
        motorRules: (fc.motorRules || []).map((r) => ({ ...r })),
    };
}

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

export {
    ServoWizardSession, needsProvisionalMixer, isProvisionalMixer, makeBackup, resumePlan, isLeftover,
    driveTarget, servoRange, preflight, restoreMismatches, mspResult, closePlan, safetyNote, DRIVE_OFFSET_US,
    bootedSince, continuePage, BOOT_TOLERANCE_S, motorRestoreWrites, sameMotorRule, provisionalNeeded, motorRulePayload,
};

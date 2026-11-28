'use strict';

/*
 * Servo wizard session: drives one servo at a time without any firmware
 * change and restores the previous state afterwards.
 *
 * Method (measured in SITL, INAV maintenance-10.x):
 *   - MSP2_INAV_SET_SERVO_CONFIG writes RAM only and recomputes the scaling
 *     (fc_msp.c:431-438). Nothing reaches the EEPROM unless saved.
 *   - With rate 0 every servo sits exactly at its middle, sticks have no
 *     effect (servos.c:851-874). Setting middle to 1750 on one servo drives
 *     only that servo; the firmware clamps to max (servos.c:874).
 *   - A power cycle of the FC brings back the saved state.
 *
 * The session talks to the FC through an injected adapter, so it can be
 * tested without hardware:
 *   io.readServoConfig()          -> Promise<[{ min, max, middle, rate }] x 18>
 *   io.writeServoConfig(i, cfg)   -> Promise
 *   io.isArmed()                  -> Promise<boolean>
 */

const DRIVE_US = 1750;

function sameConfig(a, b) {
    return a.length === b.length && a.every((x, i) =>
        x.min === b[i].min && x.max === b[i].max && x.middle === b[i].middle && x.rate === b[i].rate);
}

function isLeftover(config) {
    return config.length > 0 && config.every((c) => c.rate === 0);
}

function driveMiddle(cfg) {
    // Never beyond max (S3); never below min either
    return Math.max(cfg.min, Math.min(DRIVE_US, cfg.max));
}

class ServoWizardSession {
    constructor(io, opts = {}) {
        this.io = io;
        this.firstServo = opts.firstServo ?? 1;
        // Only the servos of the build are ever driven (S1); undefined = up to the last servo
        this.count = opts.count;
        this.snapshot = null;
        this.driven = null;
        this.active = false;
    }

    // Read and keep the current servo config, then set every rate to 0.
    async begin() {
        if (await this.io.isArmed()) {
            throw new Error('ARMED');
        }
        const current = (await this.io.readServoConfig()).map((c) => ({ ...c }));
        // Every rate 0 is the wizard's own driving state, left in RAM by an interrupted
        // run (connection lost, FC still powered). Taking it as the snapshot would make
        // "restore" keep the servos without stick control, and a shifted middle (S2).
        if (isLeftover(current)) throw new Error('LEFTOVER');
        this.snapshot = current;
        this.active = true;
        for (let i = 0; i < this.snapshot.length; i++) {
            await this.io.writeServoConfig(i, { ...this.snapshot[i], rate: 0 });
        }
        this.driven = null;
    }

    // Servo at `position` (0 = firstServo) to 1750 us, the one before back to middle.
    async drive(position) {
        this.assertActive();
        const index = this.firstServo + position;
        if (position < 0 || index >= this.snapshot.length || (this.count !== undefined && position >= this.count)) {
            throw new Error('RANGE');
        }
        if (this.driven !== null && this.driven !== index) {
            await this.io.writeServoConfig(this.driven, { ...this.snapshot[this.driven], rate: 0 });
        }
        const cfg = this.snapshot[index];
        await this.io.writeServoConfig(index, { ...cfg, middle: driveMiddle(cfg), rate: 0 });
        this.driven = index;
        return { index, us: driveMiddle(cfg) };
    }

    // Driven servo back to middle (for "again": center, then drive again).
    async center() {
        this.assertActive();
        if (this.driven !== null) {
            await this.io.writeServoConfig(this.driven, { ...this.snapshot[this.driven], rate: 0 });
            this.driven = null;
        }
    }

    // Write the saved config back and read it again; true if identical.
    async restore() {
        if (!this.snapshot) return true;
        for (let i = 0; i < this.snapshot.length; i++) {
            await this.io.writeServoConfig(i, this.snapshot[i]);
        }
        this.active = false;
        this.driven = null;
        const after = await this.io.readServoConfig();
        return sameConfig(after, this.snapshot);
    }

    // Called by the UI on a timer: aborts and restores as soon as the FC is armed (S5).
    async watchdog() {
        if (!this.active) return 'idle';
        if (await this.io.isArmed()) {
            await this.restore();
            return 'aborted';
        }
        return 'ok';
    }

    assertActive() {
        if (!this.active) throw new Error('NOT_ACTIVE');
    }
}

/*
 * Does the FC need the provisional mixer and a reboot before the servos can
 * be driven? Servo outputs are created at boot from the lowest and highest
 * servo number in the saved mixer rules (servos.c:159-183, :213-216). If they
 * already are exactly firstServo..firstServo+count-1, no reboot is needed.
 * rules: [{ target, input, rate }] as saved on the FC (rate 0 = unused, ends the list).
 */
function needsProvisionalMixer(rules, count, firstServo = 1) {
    const used = [];
    for (const r of rules) {
        if (!r.rate) break; // servos.c:170
        used.push(r.target);
    }
    if (used.length === 0) return true;
    return Math.min(...used) !== firstServo || Math.max(...used) !== firstServo + count - 1;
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
 * Returns { page: null | 'safety' | 'interrupted', restoreServoConfig, warnProvisional }.
 */
function resumePlan({ run, fcKey, rules, servoConfig }) {
    if (!run || run.fc !== fcKey) {
        return { page: null, restoreServoConfig: false, warnProvisional: isProvisionalMixer(rules) };
    }
    const baseline = run.backup && run.backup.servoConfig;
    const restoreServoConfig = !!baseline && !sameConfig(servoConfig, baseline);
    const page = run.phase === 'safety' && isProvisionalMixer(rules) && !restoreServoConfig ? 'safety' : 'interrupted';
    return { page, restoreServoConfig, warnProvisional: false };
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
    };
}

export { ServoWizardSession, needsProvisionalMixer, isProvisionalMixer, makeBackup, resumePlan, isLeftover, DRIVE_US };

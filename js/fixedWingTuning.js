'use strict';

/*
 * Flight and navigation values that differ between an airplane with a tail and a flying
 * wing. The first-start dialog has one "Fixed Wing Aircraft" entry; the rest comes from the
 * mixer preset. Values as the two former dialog entries "Airplane with a Tail" and "Airplane
 * without a Tail (Wing, Delta, etc)" set them; every other setting of those two entries was
 * the same.
 *
 * The dialog entry sets the tail values with its tail mixer (preset 14), in all three control
 * profiles. Applying a fixed wing preset in the Mixer tab (Load and apply, Save, the servo
 * wizard's Apply) moves a value to the preset's kind only while it still is the other kind's
 * default: a value the user tuned stays. The rule holds per control profile.
 *
 * hover: control profile of a VTOL that hovers (docs/VTOL.md). The dialog entry has set the
 * airplane values there too.
 */

const FIXED_WING_TUNING = {
    tail: {
        fw_p_yaw: 50,
        fw_d_yaw: 20,
        fw_ff_yaw: 255,
        fw_ff_pitch: 80,
        fw_turn_assist_pitch_gain: 0.4,
        max_angle_inclination_rll: 450,
        nav_fw_bank_angle: 35,
        nav_fw_pos_xy_p: 55,
        nav_fw_pos_z_p: 22,
        nav_fw_pos_z_d: 2,
        nav_wp_radius: 800,
        nav_fw_launch_max_angle: 45,
    },
    wing: {
        fw_p_yaw: 20,
        fw_d_yaw: 0,
        fw_ff_yaw: 100,
        fw_ff_pitch: 70,
        fw_turn_assist_pitch_gain: 0.3,
        max_angle_inclination_rll: 550,
        nav_fw_bank_angle: 45,
        nav_fw_pos_xy_p: 75,
        nav_fw_pos_z_p: 25,
        nav_fw_pos_z_d: 5,
        nav_wp_radius: 1000,
        nav_fw_launch_max_angle: 75,
    },
    airplane: {
        tpa_rate: 80,
        dterm_lpf_hz: 10,
        d_boost_min: 1,
        d_boost_max: 1,
        pitch_rate: 9,
        yaw_rate: 3,
        gyro_main_lpf_hz: 25,
        dynamic_gyro_notch_min_hz: 30,
    },
    hover: {
        tpa_rate: 20,
        dterm_lpf_hz: 60,
        d_boost_min: 0.8,
        d_boost_max: 1.2,
        pitch_rate: 18,
        yaw_rate: 9,
        gyro_main_lpf_hz: 80,
        dynamic_gyro_notch_min_hz: 50,
    },
};
const OTHER_KIND = { wing: 'tail', tail: 'wing', hover: 'airplane' };

// The twelve settings that live in the control profile (firmware settings.yaml: group
// PG_PID_PROFILE, value_type PROFILE_VALUE; also in js/fc.js getControlProfileParameters).
// nav_fw_bank_angle, nav_wp_radius and nav_fw_launch_max_angle are global (PG_NAV_CONFIG).
const PROFILE_SETTINGS = [
    'fw_p_yaw', 'fw_d_yaw', 'fw_ff_yaw', 'fw_ff_pitch', 'fw_turn_assist_pitch_gain',
    'max_angle_inclination_rll', 'nav_fw_pos_xy_p', 'nav_fw_pos_z_p', 'nav_fw_pos_z_d',
];
const PROFILE_COUNT = 3;

// A float setting comes back as float32 (0.4 reads 0.4000000059604645): six significant
// digits are more than any of these settings carries
function settingValue(v) {
    const n = +v;
    return Number.isFinite(n) ? +n.toPrecision(6) : v;
}

const same = (a, b) => Number.isFinite(+a) && Math.abs(settingValue(a) - b) < 1e-6;

// 'wing' for a flying wing (with or without rudder), 'tail' for any other airframe, null
// without one (tail: the airframe's tail from js/servoWizardGenerator.js presetAirframe)
function fixedWingKind(tail) {
    if (!tail) return null;
    return tail === 'none' || tail === 'wingRudder' ? 'wing' : 'tail';
}

/*
 * Settings to change for kind, from the current values { key: value }: those still at the
 * other kind's default. Keys missing in current stay untouched. Returns [{ key, from, to }].
 */
function tuningChanges(kind, current) {
    if (!FIXED_WING_TUNING[kind]) return [];
    const target = FIXED_WING_TUNING[kind];
    const other = FIXED_WING_TUNING[OTHER_KIND[kind]];
    return Object.keys(target)
        .filter((k) => same(current[k], other[k]) && !same(current[k], target[k]))
        .map((k) => ({ key: k, from: settingValue(current[k]), to: target[k] }));
}

/*
 * Read the twelve settings, write the changes (RAM; the caller saves to EEPROM).
 *
 * helper:
 *   getSetting(name)      -> Promise<{ value } | null>
 *   setSetting(name, v)   -> Promise<boolean>; only true counts as written
 *   selectProfile(i)      -> Promise, optional; resolving false or rejecting = not switched
 *   currentProfile        -> 0..2, optional: the active control profile
 *
 * With selectProfile and a valid currentProfile the nine profile settings are checked and
 * set in each of the three control profiles (the active one first, the rule above per
 * profile), the three global ones once, and the active profile is selected again at the
 * end. Otherwise only the active profile is touched, since it could not be restored.
 *
 * Every profile change (MSP_SELECT_SETTING) makes the FC write its EEPROM, reload it and
 * suspend the RC signal meanwhile (fc_msp.c, config.c setConfigProfileAndWriteEEPROM); the
 * firmware refuses it while armed but the refusal arrives as a normal reply. So call it with
 * selectProfile only while disarmed and without a MANUAL slot or servo hold in progress.
 * A status poll that sees the temporary profile reloads the active tab
 * (GUI.updateProfileChange): the caller pauses periodicStatusUpdater meanwhile.
 *
 * Returns the written changes [{ key, from, to, profile? }] (profile 0..2, only when all
 * profiles were handled). Writes or profile switches that did not land are in the
 * non-enumerable property .rejected, same form (without from when the switch failed).
 */
async function applyFixedWingTuning(helper, kind) {
    const applied = [];
    const rejected = [];
    Object.defineProperty(applied, 'rejected', { value: rejected });
    if (!FIXED_WING_TUNING[kind]) return applied;

    const keys = Object.keys(FIXED_WING_TUNING[kind]);
    const profileKeys = keys.filter((k) => PROFILE_SETTINGS.includes(k));
    const globalKeys = keys.filter((k) => !PROFILE_SETTINGS.includes(k));
    const current = helper.currentProfile;
    const allProfiles = typeof helper.selectProfile === 'function' &&
        Number.isInteger(current) && current >= 0 && current < PROFILE_COUNT;

    const tag = (entry, profile) => (profile === undefined ? entry : { ...entry, profile });
    async function readAndWrite(names, profile) {
        const values = {};
        for (const name of names) {
            const s = await helper.getSetting(name);
            values[name] = s ? s.value : undefined;
        }
        for (const c of tuningChanges(kind, values)) {
            const ok = await helper.setSetting(c.key, c.to);
            (ok === true ? applied : rejected).push(tag(c, profile));
        }
    }
    const select = (i) => Promise.resolve()
        .then(() => helper.selectProfile(i))
        .then((r) => r !== false, () => false);

    await readAndWrite(globalKeys);
    if (!allProfiles) {
        await readAndWrite(profileKeys);
        return applied;
    }

    const order = [current, ...[0, 1, 2].filter((i) => i !== current)];
    let switched = false;
    try {
        for (const p of order) {
            if (p !== current) {
                switched = true;
                if (!(await select(p))) {
                    profileKeys.forEach((key) => rejected.push({ key, to: FIXED_WING_TUNING[kind][key], profile: p }));
                    continue;
                }
            }
            await readAndWrite(profileKeys, p);
        }
    } finally {
        if (switched && !(await select(current))) {
            throw Object.assign(new Error(`could not select control profile ${current + 1} again`), { changes: applied });
        }
    }
    return applied;
}

/*
 * Log text for changes: "fw_p_yaw 50 → 20 (P1, P2)", one entry per key and value pair.
 * profileName(i) names profile i (0..2).
 */
function formatTuningChanges(changes, profileName = (i) => String(i + 1)) {
    const groups = new Map();
    for (const c of changes) {
        const id = `${c.key}|${c.from}|${c.to}`;
        if (!groups.has(id)) groups.set(id, { ...c, profiles: [] });
        if (Number.isInteger(c.profile)) groups.get(id).profiles.push(c.profile);
    }
    return [...groups.values()].map((g) => {
        const value = g.from === undefined ? `${g.key} → ${g.to}` : `${g.key} ${g.from} → ${g.to}`;
        return g.profiles.length ? `${value} (${g.profiles.map(profileName).join(', ')})` : value;
    }).join(', ');
}

/*
 * Log lines for the result of applyFixedWingTuning (or written tuningChanges): the written
 * changes, then the ones that did not land. translate(key, params) gives the texts (fixedWingTuningApplied,
 * fixedWingTuningRejected, fixedWingKind_<kind>, sensorProfile<n>).
 */
function tuningLog(kind, changes, translate) {
    const profileName = (i) => translate('sensorProfile' + (i + 1));
    const lines = [];
    if (changes.length) {
        lines.push(translate('fixedWingTuningApplied', [translate('fixedWingKind_' + kind), formatTuningChanges(changes, profileName)]));
    }
    if (changes.rejected?.length) {
        lines.push(translate('fixedWingTuningRejected', [formatTuningChanges(changes.rejected, profileName)]));
    }
    return lines;
}

export { FIXED_WING_TUNING, PROFILE_SETTINGS, fixedWingKind, tuningChanges, applyFixedWingTuning, formatTuningChanges, tuningLog };

// What the switches of the Horus layout mean on the FC in the two presets, written by hand (never read from
// js/radioSetup/): the box ids that must be on. at: { SA .. SH: 0 up | 1 middle | 2 down or pressed, knob: % of S1,
// chosen: a tuning parameter is chosen }. MULTI FUNCTION only while ARM is sent.
//   ARM 0, ANGLE 1, NAV RTH 10, NAV POSHOLD 11, MANUAL 12, OSD OFF 19, AUTO TUNE 21, NAV WP 28, NAV LAUNCH 36,
//   SERVO AUTOTRIM 37, OSD ALT 1-3 42-44, NAV CRUISE 53, AUTO LEVEL TRIM 54, MULTI FUNCTION 61
const osd = (knob) => (knob < -60 ? [19] : knob < -20 ? [] : knob < 20 ? [42] : knob < 60 ? [43] : [44]);
const flying = (at, others) => {
    if (at.SD === 2) return [1, 10];
    if (at.SA === 2) return [12];
    if (at.SE === 0) return [1, 36];
    if (at.SD === 0) return [1, 11];
    if (others) return [1];
    return at.SA === 1 ? [] : [1];
};

export const PRESET_RULES = {
    maidenTuning(at) {
        const tuning = at.SD === 0 || at.chosen ? [] : [...(at.SC === 0 ? [54] : at.SC === 2 ? [21] : []), ...(at.SG === 0 ? [37] : [])];
        return [...(at.SF === 2 ? [0] : []), ...flying(at, false), ...tuning, ...osd(at.knob)].sort((a, b) => a - b);
    },
    flightNav(at) {
        const navigation = at.SB === 0 ? [53] : at.SB === 2 ? [28] : [];
        return [...(at.SF === 2 ? [0] : []), ...flying(at, at.SB !== 1), ...navigation, ...(at.SH === 2 && at.SF === 2 ? [61] : []), ...osd(at.knob)].sort((a, b) => a - b);
    },
};
export const PRESET_SWITCHES = { maidenTuning: ['SA', 'SC', 'SD', 'SE', 'SF', 'SG'], flightNav: ['SA', 'SB', 'SD', 'SE', 'SF', 'SH'] };

// Every combination of the switches: [{ SA: 0, ... }]. two: the switches with two positions (0 and 2)
export function everyCombination(names, two) {
    return names.reduce((list, sw) => list.flatMap((at) => (two.includes(sw) ? [0, 2] : [0, 1, 2]).map((pos) => ({ ...at, [sw]: pos }))), [{}]);
}

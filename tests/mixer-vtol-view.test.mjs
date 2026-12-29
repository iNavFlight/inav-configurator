/*
 * A VTOL in the Mixer tab: both mixer profiles carry its preset (js/vtolBuild.js vtolProfiles), the
 * tab shows the airplane in either (js/vtolSwitch.js vtolMixerView) and nothing that reads the
 * preset takes the hover profile for the airplane.
 *
 * Expected values by hand. Platforms as the firmware numbers them: 0 MULTIROTOR, 1 AIRPLANE,
 * 3 TRICOPTER. Mixer profiles: FC.CONFIG.mixer_profile from 0, the text from 1.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cut, read } from './helpers/cut.mjs';
import { vtolMixerView } from '../js/vtolSwitch.js';
import { PLATFORM } from '../js/servoWizardGenerator.js';
import { LAYOUTS } from '../js/vtolMixer.js';
import { REORDER_REASON } from '../js/motorReorder.js';

const SWITCH = { channel: 8, low: 1300, high: 1700 };
const view = (platformType, vtolPreset, mixerProfile, vtolSwitch = SWITCH) => vtolMixerView({ platformType, vtolPreset, mixerProfile, vtolSwitch });

test('airplane profile of a VTOL: airplane shown, not locked, mode airplane in profile 1', () => {
    assert.deepEqual(view(1, true, 0), { platform: 1, locked: false, mode: { hover: false, profile: 1, channel: 8, offered: true } });
    assert.deepEqual(view(1, true, 0, null), { platform: 1, locked: false, mode: { hover: false, profile: 1, channel: null, offered: true } });
});

test('hover profile with the VTOL preset: airplane shown and locked, mode hover in profile 2', () => {
    assert.deepEqual(view(0, true, 1), { platform: 1, locked: true, mode: { hover: true, profile: 2, channel: 8, offered: true } });
    assert.deepEqual(view(3, true, 1), { platform: 1, locked: true, mode: { hover: true, profile: 2, channel: 8, offered: true } });
    // the platform as MSP2_INAV_MIXER decodes it (getInt8)
    assert.equal(view('3', true, 1).locked, true);
});

test('hover profile of an older VTOL (Quad X there): shown as today, the mode line only with its switch', () => {
    assert.deepEqual(view(0, false, 1), { platform: 0, locked: false, mode: { hover: true, profile: 2, channel: 8, offered: true } });
    assert.deepEqual(view(0, false, 1, null), { platform: 0, locked: false, mode: null });
});

test('anything but a VTOL: as before, no mode line', () => {
    assert.deepEqual(view(0, false, 0, null), { platform: 0, locked: false, mode: null });
    assert.deepEqual(view(1, false, 0, null), { platform: 1, locked: false, mode: null });
    assert.deepEqual(view(3, false, 0, null), { platform: 3, locked: false, mode: null });
    // profile not known yet: no line rather than "mixer profile 0"
    assert.equal(view(1, true, -1).mode, null);
});

/* ---------------- tabs/mixer.js ---------------- */

const mixerTab = read('tabs/mixer.js');
const isMultirotorType = (type) => type == PLATFORM.MULTIROTOR || type == PLATFORM.TRICOPTER;
const menus = (vtolView, FC) => ['choosePlatform', 'choosePresetPlatform'].map((name) =>
    cut(mixerTab, `function ${name}(`, { vtolView, FC, PLATFORM, isMultirotorType }, '\n        }'));

test('Mixer tab: no menu writes AIRPLANE into the hover profile of a VTOL', () => {
    for (const hoverPlatform of [0, 3]) {
        const FC = { MIXER_CONFIG: { platformType: hoverPlatform, appliedMixerPreset: 39 } };
        const [choosePlatform, choosePresetPlatform] = menus(view(hoverPlatform, true, 1), FC);
        choosePlatform(1);
        choosePresetPlatform({ id: 39, platform: 1 });
        choosePlatform(0);
        assert.equal(FC.MIXER_CONFIG.platformType, hoverPlatform);
    }
});

test('Mixer tab: the menus as before for anything that is not locked', () => {
    const FC = { MIXER_CONFIG: { platformType: 1, appliedMixerPreset: 39 } };
    const [choosePlatform, choosePresetPlatform] = menus(view(1, true, 0), FC);
    choosePresetPlatform({ platform: 0 });
    assert.equal(FC.MIXER_CONFIG.platformType, 1, 'an airplane preset leaves an airplane');
    choosePlatform(0);
    assert.equal(FC.MIXER_CONFIG.platformType, 0, 'the airplane profile may become a multirotor');
    // a tricopter stays one under "Multirotor"; its presets set the platform
    const tri = { MIXER_CONFIG: { platformType: 3 } };
    const [chooseTri, choosePresetTri] = menus(view(3, false, 0, null), tri);
    chooseTri(0);
    assert.equal(tri.MIXER_CONFIG.platformType, 3);
    choosePresetTri({ platform: 0 });
    assert.equal(tri.MIXER_CONFIG.platformType, 0);
    // the hover profile of an older VTOL is not locked (as today)
    const old = { MIXER_CONFIG: { platformType: 0 } };
    menus(view(0, false, 1), old)[0](1);
    assert.equal(old.MIXER_CONFIG.platformType, 1);
});

test('Mixer tab: the mode line in English and German, the old hover text is gone', () => {
    const texts = Object.fromEntries(['en', 'de'].map((l) => [l, JSON.parse(read(`locale/${l}/messages.json`))]));
    const line = (l, vtolView) => cut(mixerTab, 'function vtolModeText(', { i18n: { getMessage: (key, params = []) =>
        params.reduce((s, p, i) => s.replace(`$${i + 1}`, p), texts[l][key].message) } }, '\n        }')(vtolView);
    // hover profile with the VTOL preset (locked) and a switch, airplane profile without one
    assert.equal(line('en', view(0, true, 1)), 'Active now: <b>Hover</b> (mixer profile 2). The VTOL switch is on CH 8. Platform and preset show the airplane.');
    assert.equal(line('en', view(1, true, 0, null)), 'Active now: <b>Airplane</b> (mixer profile 1). No VTOL switch yet: set it in the Modes tab.');
    assert.equal(line('de', view(0, true, 1)), 'Gerade aktiv: <b>Schwebeflug</b> (Mixer-Profil 2). Der VTOL-Schalter liegt auf CH 8. Plattform und Preset zeigen das Flugzeug.');
    assert.equal(line('de', view(1, true, 0, null)), 'Gerade aktiv: <b>Flugzeug</b> (Mixer-Profil 1). Noch kein VTOL-Schalter: Setze ihn im Modes-Tab.');
    // set up by hand, airplane profile: the Modes tab has no VTOL switch for it, so no word of one
    const byHand = vtolMixerView({ platformType: 1, vtolPreset: false, mixerProfile: 0, vtolSwitch: null, otherUsed: true });
    assert.equal(line('en', byHand), 'Active now: <b>Airplane</b> (mixer profile 1).');
    assert.equal(line('de', byHand), 'Gerade aktiv: <b>Flugzeug</b> (Mixer-Profil 1).');
    for (const l of ['en', 'de']) {
        assert.equal(line(l, view(0, false, 0, null)), '', 'no VTOL, no line');
        assert.equal(texts[l].mixerVtolHover, undefined, l);
    }
});

test('a VTOL set up by hand: its own switch on MIXER PROFILE 2 or two used profiles make the mode line', () => {
    const own = (id, aux, start, end) => ({ id, auxChannelIndex: aux, range: { start, end } });
    const mode = (platformType, mixerProfile, more) => vtolMixerView({ platformType, vtolPreset: false, mixerProfile, vtolSwitch: null, ...more }).mode;
    // aux 2 is CH 7
    assert.deepEqual(mode(1, 0, { ranges: [own(62, 2, 1700, 2100)] }), { hover: false, profile: 1, channel: 7, offered: false });
    assert.deepEqual(mode(0, 1, { ranges: [own(62, 2, 1700, 2100)] }), { hover: true, profile: 2, channel: 7, offered: true });
    assert.equal(mode(1, 0, { ranges: [own(62, 2, 900, 900)] }), null, 'an empty range is no switch');
    assert.equal(mode(1, 0, { ranges: [own(63, 2, 1300, 1700)] }), null, 'MIXER TRANSITION alone never changes the profile');
    assert.deepEqual(vtolMixerView({ platformType: 1, vtolPreset: true, mixerProfile: 0, vtolSwitch: SWITCH, ranges: [own(62, 2, 1700, 2100)] }).mode.channel, 8, 'the switch of the wizard first');
    // no switch: both profiles have motors; a multirotor in the first one is no VTOL. The Modes tab
    // offers the VTOL switch only from the hover profile on (tabs/vtolSwitch.js isVtolAircraft)
    assert.deepEqual(mode(1, 0, { otherUsed: true }), { hover: false, profile: 1, channel: null, offered: false });
    assert.deepEqual(mode(0, 1, { otherUsed: true }), { hover: true, profile: 2, channel: null, offered: true });
    assert.equal(mode(0, 0, { otherUsed: true }), null);
    assert.equal(mode(1, 0, { otherUsed: false }), null);
});

test('Mixer tab: the note asks for the active profile first and knows ranges and the other profile', () => {
    assert.match(mixerTab, /loadChainer\.setChain\(\[\s*mspHelper\.queryFcStatus,/);
    const seen = (otherRules) => cut(mixerTab, 'const vtolView = vtolMixerView(', { vtolMixerView: (args) => args, mixer: { getById: () => ({ vtol: 'tiltY3' }) }, fcVtolSwitch: () => SWITCH,
        FC: { MIXER_CONFIG: { platformType: 1, appliedMixerPreset: 38 }, CONFIG: { mixer_profile: 1 }, MODE_RANGES: ['ranges'], MOTOR_RULES: { getInactive: () => otherRules.map((used) => ({ isUsed: () => used })) } } }, ';\n');
    assert.deepEqual(seen([false, true]), { platformType: 1, vtolPreset: true, mixerProfile: 1, vtolSwitch: SWITCH, ranges: ['ranges'], otherUsed: true });
    assert.equal(seen([false, false]).otherUsed, false);
    // yellow, above the platform menu
    const html = read('tabs/mixer.html');
    assert.match(html, /<div id="mixerVtolMode" class="note note--big is-hidden"><\/div>/);
    assert.ok(html.indexOf('id="mixerVtolMode"') < html.indexOf('class="leftWrapper"'));
    assert.match(mixerTab, /\$\('#mixerVtolMode'\)\.toggleClass\('is-hidden', !vtolView\.mode\)\.html\(vtolModeText\(vtolView\)\);/);
});

/* ---------------- consumers of the preset ---------------- */

test('motor reorder of a VTOL: refused in the hover profile, which also reports the VTOL preset', () => {
    const rules = (n) => Array.from({ length: n }, () => ({}));
    const FC = { CONFIG: { mixer_profile: 0 }, MOTOR_RULES: { get: () => rules(4), getInactive: () => rules(4) } };
    const availability = cut(read('tabs/vtolReorder.js'), 'function vtolReorderAvailability(', {
        FC, REORDER_REASON, LAYOUTS, store: {}, STORE_BACKUPS: 'vtolReorderBackups', readPerFc: () => null, layoutId: () => 'tiltQuad', wired: () => [0, 1, 2, 3] });
    assert.deepEqual(availability({ firmwareSupport: true, armed: false }), { available: true, reason: null });
    FC.CONFIG.mixer_profile = 1;
    assert.deepEqual(availability({ firmwareSupport: true, armed: false }), { available: false, reason: 'motorReorderReasonVtolProfile' });
    FC.CONFIG.mixer_profile = -1;
    assert.equal(availability({ firmwareSupport: true, armed: false }).available, false);
});

test('servo wizard: no wizard build from the hover profile (3D preview, Throws Wizard, radio plan)', () => {
    const tab = read('tabs/servoWizard.js');
    const body = tab.match(/\n {4}previewBuild\(\) \{[\s\S]*?\n {4}\},/)[0];
    const FC = { MIXER_CONFIG: { platformType: 1, appliedMixerPreset: 39 }, SERVO_RULES: { get: () => [] } };
    const wizard = new Function('FC', 'PLATFORM', 'wizardPreview', 'savedEntry', 'presetFor', `return {${body}};`)(
        FC, PLATFORM, () => ({ build: 'airplane' }), () => ({}), () => 39);
    assert.deepEqual(wizard.previewBuild(), { build: 'airplane' });
    FC.MIXER_CONFIG.platformType = 0;
    assert.equal(wizard.previewBuild(), null);
    FC.MIXER_CONFIG.platformType = 3;
    assert.equal(wizard.previewBuild(), null);
});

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
    assert.deepEqual(view(1, true, 0), { platform: 1, locked: false, mode: { hover: false, profile: 1, channel: 8 } });
    assert.deepEqual(view(1, true, 0, null), { platform: 1, locked: false, mode: { hover: false, profile: 1, channel: null } });
});

test('hover profile with the VTOL preset: airplane shown and locked, mode hover in profile 2', () => {
    assert.deepEqual(view(0, true, 1), { platform: 1, locked: true, mode: { hover: true, profile: 2, channel: 8 } });
    assert.deepEqual(view(3, true, 1), { platform: 1, locked: true, mode: { hover: true, profile: 2, channel: 8 } });
    // the platform as MSP2_INAV_MIXER decodes it (getInt8)
    assert.equal(view('3', true, 1).locked, true);
});

test('hover profile of an older VTOL (Quad X there): shown as today, the mode line only with its switch', () => {
    assert.deepEqual(view(0, false, 1), { platform: 0, locked: false, mode: { hover: true, profile: 2, channel: 8 } });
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
    const text = (l, key, ...params) => params.reduce((s, p, i) => s.replace(`$${i + 1}`, p), texts[l][key].message);
    assert.equal(text('en', 'mixerVtolModeSwitch', texts.en.mixerVtolModeHover.message, 2, 8), 'Active: hover (mixer profile 2, VTOL switch CH 8)');
    assert.equal(text('en', 'mixerVtolMode', texts.en.mixerVtolModeAirplane.message, 1), 'Active: airplane (mixer profile 1)');
    assert.equal(text('de', 'mixerVtolModeSwitch', texts.de.mixerVtolModeHover.message, 2, 8), 'Aktiv: Schwebeflug (Mixer-Profil 2, VTOL-Schalter CH 8)');
    assert.equal(text('de', 'mixerVtolMode', texts.de.mixerVtolModeAirplane.message, 1), 'Aktiv: Flugzeug (Mixer-Profil 1)');
    for (const l of ['en', 'de']) assert.equal(texts[l].mixerVtolHover, undefined, l);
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

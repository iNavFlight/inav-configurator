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
import { cut, cutLoose, read, slice } from './helpers/cut.mjs';
import { loadMixerModel } from './helpers/mixerModel.mjs';
import { isHoverPlatform, vtolMixerView } from '../js/vtolSwitch.js';
import { PLATFORM } from '../js/servoWizardGenerator.js';
import { LAYOUTS } from '../js/vtolMixer.js';
import { fixedWingKind } from '../js/fixedWingTuning.js';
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

test('hover profile without the VTOL preset (Quad X there): shown as it is, the mode line only with its switch', () => {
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
const { mixer, platform } = await loadMixerModel(import.meta.url, 'mixer-vtol-view.test.mjs', 'mixer-vtol-view-');

// What the tab uses of jQuery, for elements that keep their class and, as a select, its options
class Element {
    options = [];
    handlers = [];
    unavailable = [];
    classes = {};
    find() { return { remove: () => { this.options = []; this.value = undefined; } }; }
    append(html) { this.add_(html.match(/value="(\d+)"/)[1]); }
    appendTo(select) {
        select.add_(this.value);
        if (this.disabled) select.unavailable.push(this.value);
        return this;
    }
    add_(value) { this.options.push(String(value)); this.value ??= String(value); }
    val(value) {
        if (value === undefined) return this.value;
        this.value = this.options.length && !this.options.includes(String(value)) ? null : String(value);
        return this;
    }
    add(other) { return { prop: (name, on) => [this, other].forEach((e) => e.prop(name, on)) }; }
    prop(name, on) { this[name] = on; return this; }
    toggleClass(name, on) { this.classes[name] = on; return this; }
    addClass(name) { return this.toggleClass(name, true); }
    removeClass(name) { return this.toggleClass(name, false); }
    parent() { return new Element(); }
    on(event, fn) { this.handlers.push(fn); }
    trigger() { this.handlers.forEach((fn) => fn.call(this, {})); return this; }
    // by the user: the browser's own event (jQuery: originalEvent)
    pick(value) {
        this.val(value);
        this.handlers.forEach((fn) => fn.call(this, { originalEvent: {} }));
    }
    data() { return this; }
    html() { return this; }
    text() { return this; }
}

// The platform and preset menus of the tab, opened with this mixer on the FC
function openMenus(platformType, appliedMixerPreset, { mixerProfile = 0, hoverProfile = true } = {}) {
    const elements = {};
    const $ = (selector) => (selector === '<option>' ? new Element() : elements[selector] ??= new Element());
    const FC = { MIXER_CONFIG: { platformType, appliedMixerPreset }, CONFIG: { mixer_profile: mixerProfile }, MODE_RANGES: [], MOTOR_RULES: { getInactive: () => [] }, EZ_TUNE: {} };
    const env = { $, FC, mixer, platform, PLATFORM, vtolMixerView, isHoverPlatform, $motorMixTable: new Element(), fcVtolSwitch: () => null, hasHoverProfile: () => hoverProfile,
        i18n: { getMessage: (key) => key }, getMotorPositions: () => null, mspHelper: { saveEzTune() {} }, updateMotorDirection() {},
        servoWizard: { previewBuild: () => null, updateVisibility() {} }, servoDeflections: { updateVisibility() {} } };
    const source = [['$motorMixTableBody = $motorMixTable', '$wizardButton = $("#mixer-wizard");'],
        ['$platformSelect.find("*").remove();', "if (first) $mixerPreset.val(first.id);\n            $mixerPreset.trigger('change');\n        }"]].map(([start, end]) => slice(mixerTab, start, end));
    cutLoose(`function open() { ${source.join('\n')}\n}`, 'function open(', env)();
    const [platforms, presets] = [elements['#platform-type'], elements['#mixer-preset']];
    return { platforms, presets, mixerConfig: FC.MIXER_CONFIG, direction: () => !elements['#motor_direction_container'].classes['is-hidden'] };
}

// Presets of js/model.js: 1 Tricopter, 3 Quad X, 14 Airplane, 39 tilt quad (VTOL)
test('Mixer tab: opening it never changes the platform of a tricopter, whatever preset the FC has', () => {
    for (const preset of [-1, 3, 1]) {
        const { platforms, mixerConfig, direction } = openMenus(3, preset);
        assert.equal(mixerConfig.platformType, 3, `preset ${preset}`);
        assert.deepEqual([platforms.val(), direction()], ['0', true], 'shown as a multirotor');
        assert.equal(mixerConfig.appliedMixerPreset, preset > 0 ? preset : 1, 'without one: the tricopter preset');
    }
    assert.equal(openMenus(0, 1).mixerConfig.platformType, 0, 'nor that of a multirotor with the tricopter preset');
    assert.doesNotThrow(() => openMenus(2, -1), 'a helicopter: no preset to show, the tab opens all the same');
});

test('Mixer tab: "Load and apply" gives the platform of the preset it loads, also one the tab kept', () => {
    for (const [platformType, preset, after] of [[3, 3, 0], [0, 1, 3], [1, 14, 1]]) {
        const FC = { MIXER_CONFIG: { platformType } };
        const choosePresetPlatform = cut(mixerTab, 'function choosePresetPlatform(', { vtolView: { locked: false }, FC, isHoverPlatform }, '\n        }');
        let click;
        const stub = () => {};
        const env = { $: () => ({ on: (event, fn) => { click = fn; } }), choosePresetPlatform, FC, currentMixerPreset: mixer.getById(preset),
            mixer: { loadServoRules: stub, loadMotorRules: stub }, renderServoMixRules: stub, renderMotorMixRules: stub, renderOutputMapping: stub, modal: { close: stub }, saveAndReboot: stub };
        cutLoose(`function apply() { ${slice(mixerTab, "$('#execute-button').on('click',", '\n        });')}\n}`, 'function apply(', env)();
        click();
        assert.equal(FC.MIXER_CONFIG.platformType, after, `platform ${platformType}, preset ${preset}`);
    }
});

test('Mixer tab: a preset the user picks under "Multirotor" sets the platform', () => {
    const { platforms, presets, mixerConfig } = openMenus(1, 14);
    assert.equal(mixerConfig.platformType, 1);
    assert.ok(!platforms.options.includes('3'), 'no entry of its own for the tricopter');
    platforms.pick(0);
    assert.equal(mixerConfig.platformType, 0, 'an airplane becomes a multirotor');
    presets.pick(1);
    assert.deepEqual([mixerConfig.platformType, mixerConfig.appliedMixerPreset], [3, 1]);
    presets.pick(3);
    assert.deepEqual([mixerConfig.platformType, mixerConfig.appliedMixerPreset], [0, 3]);
    platforms.pick(1);
    presets.pick(39);
    assert.deepEqual([mixerConfig.platformType, mixerConfig.appliedMixerPreset], [1, 39], 'an airplane preset leaves an airplane');
});

test('Mixer tab: the hover profile of a VTOL shows the airplane, locked, and keeps its platform', () => {
    for (const hoverPlatform of [0, 3]) {
        const { platforms, presets, mixerConfig, direction } = openMenus(hoverPlatform, 39, { mixerProfile: 1 });
        assert.deepEqual([platforms.val(), presets.val(), platforms.disabled, presets.disabled, direction()], ['1', '39', true, true, false]);
        assert.deepEqual(mixerConfig, { platformType: hoverPlatform, appliedMixerPreset: 39 });
    }
    const quadX = openMenus(0, 3, { mixerProfile: 1 });
    assert.equal(quadX.platforms.disabled, false, 'without the VTOL preset: not locked');
    quadX.platforms.pick(1);
    assert.equal(quadX.mixerConfig.platformType, 1);
});

test('Mixer tab: no VTOL preset with one mixer profile, the other presets stay', () => {
    const vtol = mixer.getList().filter((m) => m.vtol).map((m) => String(m.id));
    assert.ok(vtol.includes('39'));
    assert.deepEqual(openMenus(1, 14, { hoverProfile: false }).presets.unavailable, vtol);
    assert.deepEqual(openMenus(1, 14).presets.unavailable, []);
});

test('Mixer tab: its save leaves the flight values of a VTOL to the servo wizard', async () => {
    const written = async (airframe) => {
        const kinds = [];
        await new Promise((done) => {
            cutLoose(mixerTab, 'function saveFixedWingTuning(onComplete) {', { FC: { MIXER_CONFIG: { platformType: 1 }, CONFIG: { armingFlags: 0, profile: 0 } }, PLATFORM, presetAirframe: () => airframe, fixedWingKind,
                BitHelper: { bit_check: () => false }, periodicStatusUpdater: { stop() {}, resume() {} }, applyFixedWingTuning: async (helper, kind) => { kinds.push(kind); return []; }, tuningLog: () => [], GUI: { log() {} } }, '\n    }')(done);
        });
        return kinds;
    };
    assert.deepEqual(await written({ tail: 'none', vtol: 'tail2' }), []);
    assert.deepEqual(await written({ tail: 'none' }), ['wing']);
    assert.deepEqual(await written(null), [], 'a preset without an airframe');
});

test('Mixer tab: the mode line', () => {
    const texts = JSON.parse(read('locale/en/messages.json'));
    const line = (vtolView) => cut(mixerTab, 'function vtolModeText(', { i18n: { getMessage: (key, params = []) =>
        params.reduce((s, p, i) => s.replace(`$${i + 1}`, p), texts[key].message) } }, '\n        }')(vtolView);
    // hover profile with the VTOL preset (locked) and a switch, airplane profile without one
    assert.equal(line(view(0, true, 1)), 'Active now: <b>Hover</b> (mixer profile 2). The VTOL switch is on CH 8. Platform and preset show the airplane.');
    assert.equal(line(view(1, true, 0, null)), 'Active now: <b>Airplane</b> (mixer profile 1). No VTOL switch yet: set it in the Modes tab.');
    // set up by hand, airplane profile: the Modes tab has no VTOL switch for it, so no word of one
    const byHand = vtolMixerView({ platformType: 1, vtolPreset: false, mixerProfile: 0, vtolSwitch: null, otherUsed: true });
    assert.equal(line(byHand), 'Active now: <b>Airplane</b> (mixer profile 1).');
    assert.equal(line(view(0, false, 0, null)), '', 'no VTOL, no line');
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
});

/* ---------------- consumers of the preset ---------------- */

test('motor reorder of a VTOL: refused in the hover profile, which also reports the VTOL preset, while armed and with a backup not yet restored', () => {
    const rules = (n) => Array.from({ length: n }, () => ({}));
    const FC = { CONFIG: { mixer_profile: 0 }, MOTOR_RULES: { get: () => rules(4), getInactive: () => rules(4) } };
    let backup = null;
    const availability = cut(read('tabs/vtolReorder.js'), 'function vtolReorderAvailability(', {
        FC, REORDER_REASON, LAYOUTS, store: {}, STORE_BACKUPS: 'vtolReorderBackups', readPerFc: () => backup, layoutId: () => 'tiltQuad', wired: () => [0, 1, 2, 3] });
    assert.deepEqual(availability({ firmwareSupport: true, armed: false }), { available: true, reason: null });
    assert.deepEqual(availability({ firmwareSupport: true, armed: true }), { available: false, reason: 'motorReorderReasonArmed' });
    // a new run would replace the backup of the one that was cut off
    backup = { profiles: [] };
    assert.deepEqual(availability({ firmwareSupport: true, armed: false }), { available: false, reason: 'motorReorderVtolPending' });
    backup = null;
    FC.CONFIG.mixer_profile = 1;
    assert.deepEqual(availability({ firmwareSupport: true, armed: false }), { available: false, reason: 'motorReorderReasonVtolProfile' });
    FC.CONFIG.mixer_profile = -1;
    assert.equal(availability({ firmwareSupport: true, armed: false }).available, false);
});

test('servo wizard: no wizard build from the hover profile (3D preview, Throws Wizard, radio plan)', () => {
    const tab = read('tabs/servoWizard.js');
    const body = tab.match(/\n {4}previewBuild\(\) \{[\s\S]*?\n {4}\},/)[0];
    const FC = { MIXER_CONFIG: { platformType: 1, appliedMixerPreset: 39 }, SERVO_RULES: { get: () => [] } };
    const wizard = new Function('FC', 'PLATFORM', 'wizardPreview', 'savedEntry', 'presetFor', `${slice(tab, 'const onAirplane = ', ';\n')} return {${body}};`)(
        FC, PLATFORM, () => ({ build: 'airplane' }), () => ({}), () => 39);
    assert.deepEqual(wizard.previewBuild(), { build: 'airplane' });
    FC.MIXER_CONFIG.platformType = 0;
    assert.equal(wizard.previewBuild(), null);
    FC.MIXER_CONFIG.platformType = 3;
    assert.equal(wizard.previewBuild(), null);
});

'use strict';

// Preset models (js/radioSetup/presets.js via presetExport() in js/radioWizardPanel.js) in the
// Modes & Radio Wizard panel: which switch feeds which channel, for the avatar, the switch table
// and the SD card check. Pure: no DOM, no FC, no MSP.

import { TEMPLATES, PROFILES, presetProfile, PRESET_STAGE, EDGETX_BOARDS, BOX, ACRO, findElement, isSwitch, cellModes, resolveAssignment } from './radioSetup/index.js';
import { CHAIN_COMMANDS, CHAIN_TICKS, modesNotOffered, cellWithout, isNavigation } from './radioSetup/presets.js';
import { byCodeUnit } from './radioSetup/util.js';
import { encodeCell, decodeCell, cellText, buildWizardView, presetExport, sanitizeOverrides, steppedArm } from './radioWizardPanel.js';

// Template element of an EdgeTX switch position as the preset lines name it ("SA1", "SD2",
// "SW12"): the position digit is the last character. A custom function switch (SW1..SW6) of a
// group stands for the template's group element GR<n> (EDGETX_BOARDS[board].customSwitches).
// null when the template has no such element.
export function presetElementName(template, position) {
    const text = String(position);
    const sw = text.slice(0, -1);
    if (findElement(template, sw)) return sw;
    const board = template && EDGETX_BOARDS[template.edgetxBoard];
    const custom = board && board.customSwitches ? board.customSwitches.find((c) => c.sw === sw) : null;
    if (custom && custom.group > 0 && findElement(template, `GR${custom.group}`)) return `GR${custom.group}`;
    return null;
}

// { element name: [channels, ascending] } of a preset: a direct source feeds its channel, every
// switch in a line's condition feeds that line's channel, a multi-position switch with ARM the ARM channel. channels: presetExport().channels.
export function presetSwitchChannels(templateId, channels) {
    const template = TEMPLATES[templateId];
    const out = {};
    const add = (name, channel) => {
        if (!name || !Number.isInteger(channel)) return;
        out[name] = out[name] || [];
        if (!out[name].includes(channel)) out[name].push(channel);
    };
    (channels || []).forEach((c) => {
        if (c.source) add(c.source, c.channel);
        (c.pair || []).forEach((sw) => add(sw, c.channel));
        if (c.step && isSwitch(findElement(template, c.step))) add(c.step, c.channel);
        (c.lines || []).forEach((l) => (l.when || []).forEach((pos) => add(presetElementName(template, pos), c.channel)));
    });
    Object.keys(out).forEach((name) => out[name].sort((a, b) => a - b));
    return out;
}

// Switches the preset model uses (for compareRadioWithTemplate's usedSwitches), sorted.
export function presetUsedSwitches(templateId, channels) {
    return Object.keys(presetSwitchChannels(templateId, channels)).sort(byCodeUnit);
}

// The wizard view of the preset's stage (buildWizardView without overrides) with the preset's
// channels: row.channel = lowest channel the switch feeds (null = not used), row.channels = all of
// them. Rows are ordered as buildWizardView orders them: by channel, free switches last.
// The view shows only what the file and the FC do: a cell keeps a mode only when a channel the switch feeds
// carries it (a stage proposal the preset puts elsewhere or leaves out, e.g. OSD ALT 1 / 2 on the Horus SC in Flight &
// Navigation, where the OSD layouts sit on the knob S1, is shown free); ACRO only on a switch that feeds a channel.
// ARM on a button pair (the preset's ARM channel): each button's pressed position shows ARM, with pair = the other
// button. chain (presetExport().chain, null = none): the row of the chain's button gets chain = { commands }, what holding
// and releasing it does on the radio (radioWizardPreset.js chainLines()).
export function presetAvatarView(view, channels, chain = null) {
    const bySwitch = presetSwitchChannels(view.transmitter, channels);
    const carried = new Map((channels || []).map((c) => [c.channel, new Set((c.levels || []).flatMap((l) => l.modes))]));
    const armPair = ((channels || []).find((c) => c.role === 'ARM' && Array.isArray(c.pair)) || {}).pair || null;
    const { step: armStep = null, channel: armChannel = null } = (channels || []).find((c) => c.role === 'ARM' && c.step) || {};
    const rows = view.rows.map((row) => {
        const list = bySwitch[row.sw] || [];
        // ARM is always shown where it is, also while the preset has it on no or on two places (ARM_COUNT)
        const modes = new Set(list.flatMap((ch) => [...(carried.get(ch) || [])]).concat(BOX.ARM));
        const cells = row.cells.map((cell) => {
            // a button of the ARM pair: pressed ARM with the other one, released nothing. No lock: a change goes
            // through presets.js applyPresetChanges() (ARM moved, or ARM_PAIR for a mode next to the pair)
            if (armPair && armPair.includes(row.sw)) {
                return cell.pos === 1
                    ? { ...cell, value: encodeCell(BOX.ARM), text: cellText(BOX.ARM), src: 'core', locked: false, pair: armPair.find((sw) => sw !== row.sw) }
                    : { ...cell, value: '', text: '', src: null, locked: false };
            }
            const decoded = decodeCell(cell.value);
            if (decoded === ACRO) return list.length ? cell : { ...cell, value: '', text: '', src: null };
            const value = cellWithout(decoded, cellModes(decoded).filter((id) => !modes.has(id)));
            if (value === decoded) return cell;
            return { ...cell, value: encodeCell(value), text: cellText(value), src: value === null ? null : cell.src };
        });
        // ARM on a multi-position switch: the ARM channel tells armed or not; its other modes come first when it has any
        const own = armStep === row.sw ? list.filter((ch) => ch !== armChannel) : list;
        const out = { ...row, cells, channel: own.length ? own[0] : null, channels: list };
        if (armStep === row.sw) Object.assign(out, steppedArm({ pos: row.cells.findIndex((cell) => cellModes(decodeCell(cell.value)).includes(BOX.ARM)), channel: armChannel }, own[0] || null));
        if (chain && chain.button === row.sw) out.chain = { commands: Boolean(chain.commands) };
        return out;
    });
    rows.sort((a, b) => (a.channel || Infinity) - (b.channel || Infinity) || a.order - b.order);
    return { ...view, rows };
}

// The cells a preset shows (presetAvatarView() with the channels of its file) as overrides of a Custom model, with the
// pilot's changes on top ("continue as Custom", radioWizardEdit.js presetToCustom()). A stage cell no channel of the
// preset carries (e.g. OSD on SC of the Horus Flight & Navigation, the OSD runs on S1) is not taken; cells of the core
// proposal (src 'core') come from the Custom model's own core, so none is lost; a core cell the pilot changed or cleared on
// the preset comes with his changes (a cleared one stays an explicit free cell, else the proposal would fill it again). The channels come from the preset without the changes, so a
// change that does not fit the preset (the reason to continue as Custom) cannot hide the rest. knownIds: the
// boxes the FC offers (presets.js modesNotOffered()); a mode it leaves out is a free cell. A position with NAV LAUNCH before
// and a navigation mode after the launch (presets.js LEFT) keeps NAV LAUNCH: a Custom model has no such memory, and with
// both on at once INAV would refuse to arm.
export function presetShownOverrides(templateId, preset, changes = {}, knownIds = null) {
    const stage = PRESET_STAGE[preset];
    const { channels } = presetExport({ transmitter: templateId, preset });
    const view = presetAvatarView(buildWizardView({ transmitter: templateId, stage }), channels);
    const proposal = resolveAssignment(TEMPLATES[templateId], PROFILES[templateId], 'none').cells;
    // a Custom model of the row has a proposal of its own (profiles.js presetProfile()): all cells are named, free ones too
    const sameCore = presetProfile(templateId) === PROFILES[templateId];
    const out = {};
    if (!sameCore) Object.keys(proposal).forEach((sw) => { out[sw] = Object.fromEntries(proposal[sw].flatMap((cell, pos) => (cell ? [[pos, null]] : []))); });
    view.rows.forEach((row) => row.cells.forEach((cell) => {
        if (cell.src === 'core' && sameCore || cell.value === '') return;
        out[row.sw] = out[row.sw] || {};
        out[row.sw][cell.pos] = decodeCell(cell.value);
    }));
    const own = sanitizeOverrides(TEMPLATES[templateId], PROFILES[templateId], changes);
    Object.keys(own).forEach((sw) => { out[sw] = { ...(out[sw] || {}), ...own[sw] }; });
    const missing = modesNotOffered(knownIds);
    const known = (value) => {
        const left = cellWithout(value, missing);
        const modes = cellModes(left);
        return modes.includes(BOX.NAV_LAUNCH) && modes.some(isNavigation) ? cellWithout(left, modes.filter(isNavigation)) : left;
    };
    // a change that clears a cell: nothing there in the Custom model either (kept as null where the Custom model's own core
    // would fill it)
    Object.keys(out).forEach((sw) => {
        Object.keys(out[sw]).forEach((pos) => {
            out[sw][pos] = known(out[sw][pos]);
            if (out[sw][pos] === null && !(proposal[sw] && proposal[sw][pos])) delete out[sw][pos];
        });
        if (!Object.keys(out[sw]).length) delete out[sw];
    });
    return sanitizeOverrides(TEMPLATES[templateId], PROFILES[templateId], out);
}

// What the chain of the preset's button does, one line per hold time (presets.js buttonChain(), CHAIN_COMMANDS): { key,
// from, to } with the seconds of the release window (to null = open end); key reset (timer 1 of the radio), osdMenu, save,
// loadMission (stick commands on CH1-CH4 while disarmed, throttle down), end (a tone, nothing runs). commands false:
// only the timer reset is written (presets.js chainCommandsAllowed()).
export function chainLines(commands) {
    const ticks = CHAIN_TICKS.map((t) => t / 10);
    const lines = [{ key: 'reset', from: 0, to: ticks[0] }];
    if (!commands) return lines;
    CHAIN_COMMANDS.forEach((command, k) => lines.push({ key: command.key, from: ticks[k], to: ticks[k + 1] }));
    lines.push({ key: 'end', from: ticks[ticks.length - 1], to: null });
    return lines;
}

// RC channels (5..24) the servo mixer rules read. rules: [{ used, input }] with the firmware's
// input ids: CH5-CH8 = 8-11, CH9-CH16 = 15-22, CH17-CH24 = 42-49 (inav servos.h:35-76).
export function servoRuleRcChannels(rules) {
    const channelOf = (input) => {
        if (input >= 8 && input <= 11) return input - 3;
        if (input >= 15 && input <= 22) return input - 6;
        if (input >= 42 && input <= 49) return input - 25;
        return null;
    };
    const out = new Set();
    (rules || []).forEach((r) => {
        const ch = r && r.used ? channelOf(r.input) : null;
        if (ch !== null) out.add(ch);
    });
    return [...out].sort((a, b) => a - b);
}

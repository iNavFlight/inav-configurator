'use strict';

// Preset models: which switch feeds which channel, for the avatar, the switch table and the SD card check

import { TEMPLATES, PROFILES, presetProfile, PRESET_STAGE, EDGETX_BOARDS, BOX, ACRO, findElement, isSwitch, cellModes, resolveAssignment } from './radioSetup/index.js';
import { CHAIN_COMMANDS, CHAIN_TICKS, modesNotOffered, cellWithout, isNavigation } from './radioSetup/presets.js';
import { byCodeUnit } from './radioSetup/util.js';
import { encodeCell, decodeCell, cellText, buildWizardView, presetExport, sanitizeOverrides, steppedArm } from './radioWizardPanel.js';

// Template element of an EdgeTX switch position ("SA1", "SW12"): the last character is the position. A custom function
// switch (SW1..SW6) of a group stands for the template's group element GR<n>.
export function presetElementName(template, position) {
    const text = String(position);
    const sw = text.slice(0, -1);
    if (findElement(template, sw)) return sw;
    const board = template && EDGETX_BOARDS[template.edgetxBoard];
    const custom = board && board.customSwitches ? board.customSwitches.find((c) => c.sw === sw) : null;
    if (custom && custom.group > 0 && findElement(template, `GR${custom.group}`)) return `GR${custom.group}`;
    return null;
}

// { element name: [channels, ascending] }. channels: presetExport().channels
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

export function presetUsedSwitches(templateId, channels) {
    return Object.keys(presetSwitchChannels(templateId, channels)).sort(byCodeUnit);
}

// The view of the preset's stage with the preset's channels. It shows only what the file and the FC do: a cell keeps a mode
// only when a channel the switch feeds carries it, since a preset may put a proposal of the stage elsewhere or leave it out.
// chain: what holding and releasing the chain's button does on the radio (chainLines()), null = none.
export function presetAvatarView(view, channels, chain = null) {
    const bySwitch = presetSwitchChannels(view.transmitter, channels);
    const carried = new Map((channels || []).map((c) => [c.channel, new Set((c.levels || []).flatMap((l) => l.modes))]));
    const armPair = ((channels || []).find((c) => c.role === 'ARM' && Array.isArray(c.pair)) || {}).pair || null;
    const { step: armStep = null, channel: armChannel = null } = (channels || []).find((c) => c.role === 'ARM' && c.step) || {};
    const rows = view.rows.map((row) => {
        const list = bySwitch[row.sw] || [];
        // ARM is always shown where it is, also while it has no place or two (ARM_COUNT).
        const modes = new Set(list.flatMap((ch) => [...(carried.get(ch) || [])]).concat(BOX.ARM));
        const cells = row.cells.map((cell) => {
            // ARM on a button pair: pressed ARM together with the other button, released nothing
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
        // ARM on a multi-position switch: the ARM channel only tells armed or not, so the switch's own channel comes first.
        const own = armStep === row.sw ? list.filter((ch) => ch !== armChannel) : list;
        const out = { ...row, cells, channel: own.length ? own[0] : null, channels: list };
        if (armStep === row.sw) Object.assign(out, steppedArm({ pos: row.cells.findIndex((cell) => cellModes(decodeCell(cell.value)).includes(BOX.ARM)), channel: armChannel }, own[0] || null));
        if (chain && chain.button === row.sw) out.chain = { commands: Boolean(chain.commands) };
        return out;
    });
    rows.sort((a, b) => (a.channel || Infinity) - (b.channel || Infinity) || a.order - b.order);
    return { ...view, rows };
}

// The cells a preset shows as overrides of a Custom model ("continue as Custom"), with the user's changes on top. The
// channels come from the preset without the changes, so a change that does not fit the preset cannot hide the rest.
// knownIds: boxes the FC offers, other modes become free cells.
// A position with NAV LAUNCH before and a navigation mode after the launch keeps only NAV LAUNCH: a Custom model cannot tell
// the two apart, and with both on at once INAV would refuse to arm.
export function presetShownOverrides(templateId, preset, changes = {}, knownIds = null) {
    const stage = PRESET_STAGE[preset];
    const { channels } = presetExport({ transmitter: templateId, preset });
    const view = presetAvatarView(buildWizardView({ transmitter: templateId, stage }), channels);
    const proposal = resolveAssignment(TEMPLATES[templateId], PROFILES[templateId], 'none').cells;
    // With another core proposal in the Custom model all cells are named, free ones too.
    const sameCore = presetProfile(templateId) === PROFILES[templateId];
    const out = {};
    if (!sameCore) Object.keys(proposal).forEach((sw) => { out[sw] = Object.fromEntries(proposal[sw].flatMap((cell, pos) => (cell ? [[pos, null]] : []))); });
    view.rows.forEach((row) => row.cells.forEach((cell) => {
        if (cell.src === 'core' && sameCore || cell.value === '') return;
        out[row.sw] = out[row.sw] || {};
        out[row.sw][cell.pos] = decodeCell(cell.value);
    }));
    const own = sanitizeOverrides(TEMPLATES[templateId], changes);
    Object.keys(own).forEach((sw) => { out[sw] = { ...(out[sw] || {}), ...own[sw] }; });
    const missing = modesNotOffered(knownIds);
    const known = (value) => {
        const left = cellWithout(value, missing);
        const modes = cellModes(left);
        return modes.includes(BOX.NAV_LAUNCH) && modes.some(isNavigation) ? cellWithout(left, modes.filter(isNavigation)) : left;
    };
    // A free cell stays explicit (null) only where the Custom model's own core would fill it.
    Object.keys(out).forEach((sw) => {
        Object.keys(out[sw]).forEach((pos) => {
            out[sw][pos] = known(out[sw][pos]);
            if (out[sw][pos] === null && !(proposal[sw] && proposal[sw][pos])) delete out[sw][pos];
        });
        if (!Object.keys(out[sw]).length) delete out[sw];
    });
    return sanitizeOverrides(TEMPLATES[templateId], out);
}

// What the chain of the preset's button does, by the time it is held: from, to in seconds, to null = open end. The commands
// are stick commands on CH1-CH4 while disarmed with the throttle down. commands false: only the timer reset is written.
export function chainLines(commands) {
    const ticks = CHAIN_TICKS.map((t) => t / 10);
    const lines = [{ key: 'reset', from: 0, to: ticks[0] }];
    if (!commands) return lines;
    CHAIN_COMMANDS.forEach((command, k) => lines.push({ key: command.key, from: ticks[k], to: ticks[k + 1] }));
    lines.push({ key: 'end', from: ticks[ticks.length - 1], to: null });
    return lines;
}

// RC channels the servo mixer rules read. Firmware input ids: CH5-CH8 = 8-11, CH9-CH16 = 15-22, CH17-CH24 = 42-49
// (INAV servos.h:35-76).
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

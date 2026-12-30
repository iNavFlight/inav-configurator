'use strict';

// "Load Model from Radio": a model from the radio's SD card and the mode ranges of the flight controller ->
// assignment of the Modes & Radio Wizard. Pure: no DOM, no FC, no MSP; changes nothing.
//
// The model file only says which switch puts which channel where, the FC's ranges say which mode that is.
// Computed is, for every mode, whether it is on in every combination of the positions (js/radioWizardCompare.js).
// The wizard can only say "this position turns this mode on", whatever the other switches do. So a mode is taken
// over only when that is the whole truth about it: on every channel it hangs on one switch alone, and it is on exactly
// while one of its positions is set. A mode that needs, yields to or shares its channel level with a second switch
// (priority channels) is left out, everywhere, with the reason.
//
// The core is only filled in, never locked: ARM, RTH and the
// stabilisation are taken over wherever the card has them, like any other mode, and other modes on the places of the
// proposal as well; validate.js then judges the result (ARM twice, ARM on a button, ...) as for a model made by hand. Only a
// mode of the core whose place is not known (CORE_NONE, CORE_OPEN, CORE_ALWAYS, CORE_COMBINED) stays where the proposal
// puts it. The proposal is that of the FC's platform (profileOf, profiles.js platformProfile()). A switch that sits on
// another channel on the card than the automatic one gets it as its own channel (result.channels, radioWizardPanel.js
// sanitizeChannelPins()), so the Custom model has the card's channel layout.
//
// Nothing is taken over on trust: the assignment found is built with the wizard's own generator and computed
// against the card's model again (assignmentErrors); what does not agree goes out.

import {
    TEMPLATES, PROFILES, STAGES, PRESET_STAGE, KNOB_SOURCES, KNOB_STEP_COUNTS, BOX, ACRO, FIRST_AUX_CHANNEL, RC_CHANNEL_COUNT,
    modeById, isSwitch, isKnobMode, isKnobChannel, isRangeActive, stepThresholds, resolveAssignment, cellModes, calc100toRESX, presetKnobs,
    armPair, switchValues, templateForCard, reservedEntries, softOnly,
} from './radioSetup/index.js';
import { acceptedSwitchTypes, parseRadioYaml, TEMPLATE_RADIO_BOARDS } from './radioSetup/radioSd.js';
import { text } from './radioSetup/edgetxRead.js';
import { KNOB_MIN, KNOB_MAX, KNOB_STATES } from './radioSetup/edgetxEval.js';
import {
    MAX_EVALUATIONS, PASSAGE_HOLD, blockedBy, cardSystem, channelOf, eachCombination, readCard, sizeOf, tryTo, usable, wizardSystem,
} from './radioWizardCompare.js';
import { buildWizardView, decodeCell, foldStage, sanitizeOverrides, sanitizeChannelPins } from './radioWizardPanel.js';
import { assignmentModel } from './radioWizardKnobs.js';
import { linkOf } from './radioWizardLink.js';
import { presetAvatarView } from './radioWizardPreset.js';
import { logicConditionRcChannels } from './gliderTriggers.js';

// The wizard cuts a knob into equal steps. A model that cuts it a little beside such a border counts as the same: by up
// to 2.5 % of the travel, the grid of the FC's ranges (25 us). Where the ExpressLRS switch modes put the border at
// different places, this side or that one, up to 5 %: Hybrid has a centre step of 8 % of the travel.
const BESIDE_STATES = Math.ceil(KNOB_STATES / 40);
const BORDER_STATES = Math.ceil(KNOB_STATES / 20);

// Modes with a fixed place in the wizard, most important first
const CORE_MODES = Object.freeze([BOX.ARM, BOX.NAV_RTH, BOX.ANGLE, BOX.MANUAL]);

const MAX_ROUNDS = 5;

const OFF = 0;
const ON = 1;
const OPEN = null;       // not known

// Something the pilot moves, not a memory of a switch (edgetxEval.js leftMemory), whose switch is a control itself
const isHandle = (control) => control.type !== 'left';
const unique = (list) => [...new Set(list)];
const entry = (code, more) => ({ code, sw: null, pos: null, ids: [], channel: null, reason: null, detail: '', ...more });

// Name of a control of the model -> name in the wizard: "P1" -> "S1", "P2" -> "6POS"
const labelsOf = (template) => Object.fromEntries(Object.entries(KNOB_SOURCES[template.edgetxBoard] || {})
    .concat(template.inventory.filter((e) => e.edgetxSource).map((e) => [e.name, e.edgetxSource]))
    .map(([label, source]) => [source, label]));

// Place of a mode of the core proposal: { sw, pos }, null for any other mode (and for RTH without a proposal, profiles.js
// platformProfile()). ARM on a button pair: the pair's toggle "SA+SG" on (edgetxEval.js pairControl), position 1.
export function coreHome(profile, id) {
    const { ARM, RTH, STAB } = profile.core;
    const pair = armPair(profile);
    if (id === BOX.ARM) return pair ? { sw: pair.join('+'), pos: 1 } : { sw: ARM.sw, pos: ARM.pos };
    if (id === BOX.NAV_RTH) return RTH ? { sw: RTH.sw, pos: RTH.pos } : null;
    const pos = STAB.modes.indexOf(id);
    return pos < 0 ? null : { sw: STAB.sw, pos };
}

// ---- what a system says about one mode ---------------------------------------------------------------

// ON, OFF or OPEN for a mode in a result of system().channel().in(). Near a range border it is only open for
// the modes that border belongs to.
function modeIn(result, id) {
    if (!result.us || result.reason === 'PULSE') return OPEN;
    const on = result.sets.filter((set) => set.split(',').includes(String(id))).length;
    if (on === result.sets.length) return ON;
    return on ? OPEN : OFF;
}

// Several channels: the mode is on while any of them turns it on
const either = (values) => (values.includes(ON) ? ON : (values.includes(OPEN) ? OPEN : OFF));

const channelsOf = (system, id) => unique(system.ranges.filter((r) => r.id === id).map(channelOf)).sort((a, b) => a - b);

// A mode in one state, over all of its channels in a system
const modeAt = (system, id, channels, state) => either(channels.map((ch) => {
    const channel = system.channel(ch);
    return channel.reason ? OPEN : modeIn(channel.in(state), id);
}));

// Every combination of one channel, computed once: { channel, controls, cells } or { channel, reason, detail }
function channelTable(system, channel, budget) {
    const found = system.channel(channel);
    if (found.reason) return { channel, reason: found.reason, detail: found.detail || '' };
    const cells = [];
    const done = eachCombination(found.controls, budget, (_, state) => { cells.push(found.in(state)); });
    return done ? { channel, controls: found.controls, cells } : { channel, reason: 'TOO_COMPLEX', detail: '' };
}

const onlyKnob = (table) => !table.reason && table.controls.length === 1 && table.controls[0].type === 'knob';

// What one channel says about a mode, for channels with switches:
//   { problem: 'CHANNEL' | 'ALWAYS' | 'COMBINED', reason, detail }: it cannot be put on single positions
//   { on: [{ control, pos }], open: [{ control, pos, reason, detail }] }: on exactly in these positions of one switch,
//     whatever the others do; open: not known there (control null: in combinations of several switches)
function traceSwitches(table, id, nameOf) {
    if (table.reason) return { problem: 'CHANNEL', reason: table.reason, detail: table.detail };
    const { controls, cells } = table;
    const values = cells.map((cell) => modeIn(cell, id));
    if (controls.length !== 1 && values.every((v) => v === ON)) return { problem: 'ALWAYS', reason: null, detail: '' };
    const sizes = controls.map(sizeOf);
    const strides = sizes.map((_, d) => sizes.slice(0, d).reduce((n, s) => n * s, 1));
    const indexOf = (i, d) => Math.floor(i / strides[d]) % sizes[d];
    // Positions in which every combination has this value
    const throughout = (value) => controls.flatMap((control, d) => {
        if (control.type === 'knob') return [];
        const holds = new Array(sizes[d]).fill(true);
        values.forEach((v, i) => { if (v !== value) holds[indexOf(i, d)] = false; });
        return holds.flatMap((all, pos) => (all ? [{ control, pos, d }] : []));
    });
    const within = (places, i) => places.some((p) => indexOf(i, p.d) === p.pos);
    const on = throughout(ON);
    if (unique(on.map((p) => p.d)).length > 1 || values.some((v, i) => v === ON && !within(on, i))) {
        const matters = controls.filter((_, d) => values.some((v, i) => indexOf(i, d) > 0 && values[i - strides[d]] !== v));
        return { problem: 'COMBINED', reason: null, detail: matters.filter(isHandle).map((c) => nameOf(c.id)).join(' + ') };
    }
    const unknown = values.flatMap((v, i) => (v === OPEN && !within(on, i) ? [i] : []));
    const because = (i) => ({ reason: cells[i].reason, detail: cells[i].detail || '' });
    const places = throughout(OPEN);
    const open = unknown.every((i) => within(places, i))
        ? places.map((p) => ({ control: p.control, pos: p.pos, ...because(unknown.find((i) => within([p], i))) }))
        : [{ control: null, pos: null, ...because(unknown[0]) }];
    return { on, open: unknown.length ? open : [] };
}

// ---- knobs and sliders ---------------------------------------------------------------------------------

// First position between from and to where a knob stands still on a value that leaves the mode open, -1 = none
function standsOpen(tables, values, from = 0, to = KNOB_STATES - 1) {
    let length = 0;
    for (let i = from; i <= to; i++) {
        const same = i > from && tables.every((t) => t.cells[i].output === t.cells[i - 1].output);
        if (values[i] !== OPEN) length = 0;
        else length = same ? length + 1 : 1;
        if (length > PASSAGE_HOLD) return i;
    }
    return -1;
}

// Steps of a knob: modes = [{ id, values (one per position of the knob) }], tables of its channels. Returns the number
// of steps with what every step does, [{ on: [ids], open: [ids] }, ...], or null when it is not cut into equal steps.
function fitSteps(modes, tables) {
    const size = KNOB_STATES;
    const bordersOf = (count) => stepThresholds(count).map((percent) => calc100toRESX(percent) - KNOB_MIN);      // last position of the lower step
    // Constant outputs, cut exactly there: how many steps its maker meant, also where neighbours do the same
    const meant = KNOB_STEP_COUNTS.filter((count) => {
        const borders = [-1, ...bordersOf(count), size - 1];
        return tables.some(({ cells }) => borders.slice(1).every((last, s) => {
            const value = cells[last].output;
            for (let i = borders[s] + 1; i < last; i++) if (cells[i].output !== value) return false;
            return last === size - 1 || cells[last + 1].output !== value;
        }));
    });
    const fit = (count) => {
        const borders = bordersOf(count);
        const steps = Array.from({ length: count }, () => ({ on: [], open: [] }));
        const fits = modes.every(({ id, values }) => {
            const inside = steps.map((step, s) => {
                const from = s ? borders[s - 1] + 1 + BORDER_STATES : 0;
                const to = s < count - 1 ? borders[s] - BORDER_STATES : size - 1;
                for (let i = from; i <= to; i++) if (values[i] !== values[from]) return undefined;
                if (values[from] === ON) step.on.push(id);
                if (values[from] === OPEN) step.open.push(id);
                return values[from];
            });
            return !inside.includes(undefined) && borders.every((border, s) => {
                const [before, after] = [inside[s], inside[s + 1]];
                const [from, to] = [border - BORDER_STATES + 1, border + BORDER_STATES];
                let passed = false;
                for (let i = from; i <= to; i++) {
                    // Known to be the other side's, too far from the border
                    if (before !== after && values[i] !== OPEN && values[i] !== (i <= border ? before : after)
                        && (i <= border - BESIDE_STATES || i > border + BESIDE_STATES)) return false;
                    if (before === after ? values[i] !== before : (values[i] !== OPEN && values[i] !== (passed ? after : before))) {
                        if (before === after || values[i] !== after) return false;
                        passed = true;
                    }
                }
                return before === after || before === OPEN || after === OPEN || standsOpen(tables, values, from, to) < 0;
            });
        });
        return fits ? steps : null;
    };
    for (const count of meant.concat(KNOB_STEP_COUNTS)) {
        const steps = fit(count);
        if (steps) return steps;
    }
    return null;
}

// ---- the wizard's side -----------------------------------------------------------------------------------

// Stage and changes that show exactly the wanted modes: { sw: { pos: [ids] } }. The stage that needs the fewest
// changes; what it or the core proposal would add by itself is set free, the cells of the core included (no
// lock), except the modes in keep: they stay where the proposal (or the stage) has them. profile: the core
// proposal, default the template's.
export function stageFor(templateId, wanted, { profile: proposal = null, keep = [] } = {}) {
    const template = TEMPLATES[templateId];
    const profile = proposal || PROFILES[templateId];
    return STAGES.map((stage) => {
        const { cells } = resolveAssignment(template, profile, stage);
        const overrides = {};
        let changes = 0;
        Object.keys(cells).forEach((sw) => {
            const target = cells[sw].map((cell) => (cell ? cellModes(cell.value).sort((a, b) => a - b) : []));
            const result = cells[sw].map((cell, pos) => unique(((wanted[sw] && wanted[sw][pos]) || [])
                .concat(target[pos].filter((id) => keep.includes(id)))).sort((a, b) => a - b));
            // ACRO of the proposal (no mode, so no card says it) stays only beside a mode of its switch: a stabilisation
            // switch the card does not use would otherwise keep a channel for nothing
            const lone = result.every((ids) => ids.length === 0);
            cells[sw].forEach((cell, pos) => {
                const acro = Boolean(cell) && cell.value === ACRO;
                if (result[pos].join() === target[pos].join() && !(acro && lone)) return;
                overrides[sw] = overrides[sw] || {};
                overrides[sw][pos] = result[pos].length > 1 ? result[pos] : (result[pos][0] ?? null);
                changes++;
            });
        });
        return { stage, overrides, changes };
    }).reduce((best, next) => (next.changes < best.changes ? next : best));
}

// The wizard's own model of an assignment. 16 channels: whether the link carries them is a finding of the wizard, it
// does not change what a position means. profile: the core proposal (default the template's), pins: own channels.
function buildAssignment({ templateId, stage, overrides, knobs, servoChannels, conditionChannels, reservedChannels = [], profile = null, pins = {} }) {
    const { view, edgetx } = assignmentModel({
        transmitter: templateId, stage, overrides, knobs, servoChannels: servoChannels || [], conditionChannels, reservedChannels, linkChannels: 16,
        profile, pins,
    });
    return { view, wizard: { transmitter: templateId, yaml: edgetx.yaml, ranges: view.fcRanges } };
}

// eachCombination() where a knob that has its channels for itself only stops once in every stretch in which nothing changes:
// key(control, state) says what there is. Two knobs on one mode would be 4 million combinations.
function eachDifference(controls, alone, key, budget, visit) {
    const stops = controls.map((control) => {
        if (control.type !== 'knob' || !alone(control)) return null;
        let last;
        return Array.from({ length: KNOB_STATES }, (_, i) => i + KNOB_MIN).filter((value) => {
            const now = key(control, { [control.id]: value });
            const changed = now !== last;
            last = now;
            return changed;
        });
    });
    return eachCombination(controls.map((control, d) => (stops[d] ? { id: control.id, type: 'stops', positions: stops[d] } : control)), budget, (i, state) => {
        const real = { ...state };
        controls.forEach((control, d) => { if (stops[d]) real[control.id] = stops[d][state[control.id]]; });
        return visit(i, real);
    });
}

const controlsOf = (system, channels) => channels.map((ch) => system.channel(ch)).flatMap((c) => c.controls || []);
const mergeControls = (list) => [...new Map(list.map((control) => [control.id, control])).values()];

// Does a channel give the same output in both systems, in every combination? other: its number in b
function sameOutput(a, b, channel, budget, other = channel) {
    const [x, y] = [a.channel(channel), b.channel(other)];
    if (x.reason || y.reason) return false;
    let same = true;
    const done = eachCombination(mergeControls(x.controls.concat(y.controls)), budget, (_, state) => {
        const [p, q] = [x, y].map((c) => tryTo(() => c.output(state)));
        same = typeof p === 'number' && p === q;
        return same;
    });
    return done && same;
}

// Counter-check: the wizard's model of an assignment against the card's, for every mode and every combination.
//   actual: system() of the card;  setup: { templateId, stage, overrides, knobs, servoChannels, conditionChannels, reservedChannels, profile, pins }
//   ignored: modes whose fixed place already is known to differ;  reported: modes known to be taken over only partly
// Returns the spots of the wizard that are not true on the card: [{ id, sw, pos, reason }], sw null = the mode as a whole
// (on at the card where the wizard has nothing, or too many combinations); id null = a stepless knob that moves its
// channel another way on the card.
export function assignmentErrors({ actual, setup, linkChannels, ignored = [], reported = [] }) {
    const built = buildAssignment(setup);
    const expected = wizardSystem(built.wizard, linkChannels);
    const budget = { left: MAX_EVALUATIONS };
    const sources = Object.fromEntries(Object.entries(labelsOf(TEMPLATES[setup.templateId])).map(([source, label]) => [label, source]));
    const rows = built.view.rows.map((row) => ({ sw: row.sw, control: sources[row.sw] || row.sw, cells: row.cells.map((c) => cellModes(decodeCell(c.value))) }))
        .concat(built.view.knobs.filter((k) => k.steps).map((k) => ({
            sw: k.sw, control: sources[k.sw], cells: k.cells.map((c) => c.modes), borders: stepThresholds(k.cells.length).map(calc100toRESX),
        })));
    const errors = new Map();
    const shown = expected.ranges.map((r) => r.id);
    unique(shown.concat(actual.ranges.map((r) => r.id).filter((id) => !reported.includes(id)))).filter((id) => !ignored.includes(id)).forEach((id) => {
        const add = (sw, pos, reason = null) => errors.set(`${id} ${sw} ${pos}`, { id, sw, pos, reason });
        const [now, want] = [channelsOf(actual, id), channelsOf(expected, id)];
        const places = rows.filter((row) => row.cells.some((ids) => ids.includes(id)));
        const posOf = (row, state) => (row.borders ? row.borders.filter((b) => state[row.control] > b).length : state[row.control]);
        // Beside the border of two steps fitSteps() has allowed either of them
        const passing = (state, reach) => places.some((row) => row.borders && state[row.control] !== undefined && row.borders.some((b, s) => row.cells[s].includes(id) !== row.cells[s + 1].includes(id)
            && state[row.control] > b - reach && state[row.control] <= b + reach));
        const controls = mergeControls(controlsOf(expected, want).concat(controlsOf(actual, now)));
        const sides = [[actual, now], [expected, want]].flatMap(([system, channels]) => channels.map((ch) => [system, ch, system.channel(ch).controls || []]));
        const reads = (control) => sides.filter(([, , own]) => own.some((c) => c.id === control.id));
        const alone = (control) => reads(control).every(([, , own]) => own.length === 1);
        const key = (control, state) => reads(control).map(([system, ch]) => modeAt(system, id, [ch], state)).concat(passing(state, BORDER_STATES), passing(state, BESIDE_STATES)).join()
            + places.filter((row) => row.borders && row.control === control.id).map((row) => posOf(row, state)).join();
        const done = eachDifference(controls, alone, key, budget, (_, state) => {
            const wanted = modeAt(expected, id, want, state);
            const found = modeAt(actual, id, now, state);
            if (wanted === found || passing(state, found === OPEN ? BORDER_STATES : BESIDE_STATES)) return;
            if (wanted === ON) {
                places.filter((row) => row.cells[posOf(row, state)].includes(id)).forEach((row) => add(row.sw, posOf(row, state)));
            } else if (wanted === OPEN || (found === ON && !reported.includes(id))) {
                add(null, null);
            }
        });
        if (!done) add(null, null, 'TOO_COMPLEX');
    });
    built.view.knobs.filter((k) => !k.steps && k.channel && !sameOutput(actual, expected, k.channel, { left: MAX_EVALUATIONS }))
        .forEach((k) => errors.set(k.sw, { id: null, sw: k.sw, pos: null, reason: null }));
    return [...errors.values()];
}

// The assignment without everything assignmentErrors() objects to: { setup, removed: entries for skipped }, setup null
// when the two sides do not come together. wanted: { sw: { pos: [ids] } }, the core's modes included where they are known;
// keep: modes of the core left on the proposal's places (stageFor()); profile: the core proposal (default the template's);
// pins: own channels of switches; the rest as for assignmentErrors().
export function confirmAssignment({
    actual, templateId, wanted, knobs, linkChannels, servoChannels, conditionChannels, reservedChannels = [], ignored, reported, profile = null, keep = [], pins = {},
}) {
    const proposal = profile || PROFILES[templateId];
    const cells = structuredClone(wanted);
    const left = structuredClone(knobs);
    const removed = [];
    // One round takes out what does not agree, the next one finds nothing
    for (let round = 0; round < MAX_ROUNDS; round++) {
        const { stage, overrides } = stageFor(templateId, cells, { profile: proposal, keep });
        const setup = { templateId, stage, overrides, knobs: left, servoChannels, conditionChannels, reservedChannels, profile: proposal, pins };
        const gone = removed.flatMap((e) => e.ids);
        const errors = assignmentErrors({
            actual, setup, linkChannels, ignored: ignored.concat(removed.filter((e) => e.code === 'CORE_OPEN').flatMap((e) => e.ids)), reported: reported.concat(gone),
        });
        if (!errors.length) return { setup, removed };
        errors.forEach(({ id, sw, pos, reason }) => {
            if (id === null) {
                removed.push(entry('CHECK', { sw }));
                delete left[sw];
                return;
            }
            const home = coreHome(proposal, id);
            const fixed = home && keep.includes(id) && (sw === null || (sw === home.sw && pos === home.pos));
            if (!fixed || !removed.some((e) => e.code === 'CORE_OPEN' && e.ids.includes(id))) removed.push(entry(fixed ? 'CORE_OPEN' : 'CHECK', { ids: [id], sw, pos, reason }));
            const meant = (name, p) => sw === null || (name === sw && Number(p) === pos);
            Object.entries(cells).forEach(([name, list]) => Object.keys(list).forEach((p) => {
                if (meant(name, p)) list[p] = list[p].filter((x) => x !== id);
            }));
            Object.entries(left).filter(([, knob]) => knob.steps).forEach(([name, knob]) => {
                knob.steps = knob.steps.map((x, p) => (x === id && meant(name, p) ? null : x));
                if (knob.steps.every((x) => x === null)) delete left[name];
            });
        });
    }
    return { setup: null, removed };
}

// ---- loading -----------------------------------------------------------------------------------------------

// Cells and steps a view shows: [{ sw, pos, label, ids }]. ids [] = ACRO on a switch, pos null and label "CH8" = a knob
// that moves that channel, or a switch without a mode that feeds it (pins: the own channels of a Custom model).
function shownBy(view, pins = {}) {
    const switches = view.rows.flatMap((row) => row.cells.filter((c) => c.value !== '')
        .map((c) => ({ sw: row.sw, pos: c.pos, label: c.label, ids: c.value === ACRO ? [] : cellModes(decodeCell(c.value)) })));
    const knobs = view.knobs.flatMap((knob) => (knob.steps
        ? knob.cells.filter((c) => c.modes.length).map((c) => ({ sw: knob.sw, pos: c.pos, label: c.label, ids: c.modes }))
        : (knob.channel ? [{ sw: knob.sw, pos: null, label: `CH${knob.channel}`, ids: [] }] : [])));
    // a switch without a mode that feeds a channel
    const idle = view.rows.filter((row) => row.channel && row.channel === pins[row.sw] && row.armOnly === undefined && row.cells.every((c) => c.value === ''))
        .map((row) => ({ sw: row.sw, pos: null, label: `CH${row.channel}`, ids: [] }));
    return switches.concat(idle, knobs);
}

// One entry for modes that say the same; the modes of the core first, ARM at the top
function sortSkipped(list) {
    const merged = new Map();
    list.forEach((e) => {
        const core = e.code.startsWith('CORE_');
        const key = JSON.stringify([e.code, e.sw, e.pos, e.channel, e.reason, e.detail, core ? e.ids : null]);
        const same = merged.get(key);
        merged.set(key, same ? { ...same, ids: unique(same.ids.concat(e.ids)) } : e);
    });
    const rank = (e) => {
        if (!e.code.startsWith('CORE_')) return CORE_MODES.length + 1;
        const i = CORE_MODES.indexOf(e.ids[0]);
        return i < 0 ? CORE_MODES.length : i;
    };
    return [...merged.values()].sort((a, b) => rank(a) - rank(b) || (a.channel ?? RC_CHANNEL_COUNT + 1) - (b.channel ?? RC_CHANNEL_COUNT + 1));
}

// Is the card's model this preset? null = no, else the preset's modes the FC does not have, or not in every position:
// [] = none is missing. Channel numbers do not count, and neither do channels that only a knob moves (knobs are the
// pilot's own in every model) nor modes the preset does not have. Except the knob the preset takes itself (presets.js
// presetKnobs(), the OSD layouts on S1): its modes must sit on it step by step as in the preset.
//   withRanges(ranges): system() of the card with other ranges;  needsAll(id): the FC wants all ranges of this mode at once
//   nameOf(control id): name of the control in the wizard ("P1" -> "S1")
function missingOfPreset({ actual, tables, withRanges, needsAll, wizard, linkChannels, fits, nameOf }) {
    if (!wizard || !wizard.yaml || wizard.hasErrors) return null;
    const expected = wizardSystem(wizard, linkChannels);
    const budget = { left: MAX_EVALUATIONS };
    const tablesOf = (system) => {
        const known = new Map();
        return (ch) => {
            if (!known.has(ch)) known.set(ch, channelTable(system, ch, budget));
            return known.get(ch);
        };
    };
    // ARM counts wherever it sits: a card that arms with a knob is no preset that arms with a switch
    const bySwitch = (system, id, tableOf) => channelsOf(system, id).filter((ch) => id === BOX.ARM || !onlyKnob(tableOf(ch)));
    const presetTable = tablesOf(expected);
    const modes = unique(expected.ranges.map((r) => r.id));
    // ON: the mode is on exactly where the preset has it;  OFF: only there, but not everywhere;  OPEN: neither, or not known
    const agrees = (system, tableOf, id) => {
        const [now, want] = [bySwitch(system, id, tableOf), bySwitch(expected, id, presetTable)];
        if (now.some((ch) => tableOf(ch).reason) || want.some((ch) => presetTable(ch).reason)) return OPEN;
        if (!controlsOf(system, now).every(fits)) return OPEN;
        let result = ON;
        const done = eachCombination(mergeControls(controlsOf(expected, want).concat(controlsOf(system, now))), budget, (_, state) => {
            const [value, wanted] = [modeAt(system, id, now, state), modeAt(expected, id, want, state)];
            if (value === OFF && wanted === ON) result = OFF;
            else if (value === OPEN || value !== wanted) result = OPEN;
            return result !== OPEN;
        });
        return done ? result : OPEN;
    };
    // The preset's own knob: ON as in the preset in every step (a state near a range border, OPEN on either side, aside),
    // OFF: the card has no such channel for the mode (the FC may lack its ranges), OPEN: it does something else
    const owned = presetKnobs(TEMPLATES[wizard.transmitter]);
    const ownedKnob = (table) => onlyKnob(table) && owned.includes(nameOf(table.controls[0].id));
    const knobAgrees = (system, tableOf, id) => {
        const want = channelsOf(expected, id).filter((ch) => ownedKnob(presetTable(ch)));
        if (!want.length) return ON;
        const now = channelsOf(system, id).filter((ch) => ownedKnob(tableOf(ch)));
        if (!now.length) return OFF;
        const value = (tableOf, channels, i) => either(channels.map((ch) => modeIn(tableOf(ch).cells[i], id)));
        for (let i = 0; i < KNOB_STATES; i++) {
            const [a, b] = [value(tableOf, now, i), value(presetTable, want, i)];
            if (a !== OPEN && b !== OPEN && a !== b) return OPEN;
        }
        return ON;
    };
    const both = (a, b) => (a === OPEN || b === OPEN ? OPEN : (a === OFF || b === OFF ? OFF : ON));
    const found = modes.map((id) => {
        // A knob with a mode the wizard never puts on one is no preset
        const onKnob = channelsOf(actual, id).some((ch) => onlyKnob(tables(ch)));
        return needsAll(id) || (onKnob && coreHome(PROFILES[wizard.transmitter], id) && !isKnobMode(id)) ? OPEN
            : both(agrees(actual, tables, id), knobAgrees(actual, tables, id));
    });
    if (found.includes(OPEN)) return null;
    const missing = modes.filter((_, i) => found[i] === OFF);
    if (!missing.length) return missing;
    // What the FC has of them must do something: a range no position reaches was meant for another model
    const reached = (r) => tables(channelOf(r)).cells.some((cell) => isRangeActive(r.range, cell.us[0]));
    if (!actual.ranges.filter((r) => missing.includes(r.id)).every(reached)) return null;
    // The FC does not say what the missing ones would do: the preset's own ranges do, on the channel of the card that moves alike
    const all = Array.from({ length: linkOf(linkChannels).channels - FIRST_AUX_CHANNEL + 1 }, (_, i) => i + FIRST_AUX_CHANNEL);
    const alike = new Map(unique(expected.ranges.map(channelOf)).map((ch) => [ch, [ch, ...all].find((own) => sameOutput(actual, expected, own, budget, ch)) || ch]));
    const complete = withRanges(expected.ranges.map((r) => ({ ...r, auxChannelIndex: alike.get(channelOf(r)) - FIRST_AUX_CHANNEL })));
    const completeTable = tablesOf(complete);
    return modes.every((id) => both(agrees(complete, completeTable, id), knobAgrees(complete, completeTable, id)) === ON) ? missing : null;
}

// loadRadioModel({ modelText, radioText, fc, linkChannels, servoChannels, presets })
//   modelText, radioText: MODELS/model<n>.yml and RADIO/radio.yml of the same card
//   fc, linkChannels:     { ranges: FC.MODE_RANGES as stored, rcmap: "AETR", rangeLogic: "OR" | "AND", conditions: logic
//                         conditions }, each null while it is not read (the stick order changes nothing here); id of
//                         the radio link (radioWizardLink.js), anything else counts as the default
//   servoChannels:        RC channels the FC's servo rules read (servoRuleRcChannels), null = not read (FC_UNREAD)
//   reservedChannels:     the RC channels something else uses (js/radioSetup/reserved.js) as the wizard's model takes them,
//                         so its own model comes back on the same channels; null = not read (FC_UNREAD)
//   presets:              [{ preset, changes?, wizard(templateId) -> { transmitter, yaml, ranges, hasErrors } }], may be empty, or
//                         a function (templateId) -> that list; the first that matches wins, so the presets as they are
//                         come first and then those with the pilot's switch changes (changes: radioWizardPanel.js
//                         presetCellChanges(), the result carries them)
//   templateId:           template to take when the card's board is one of its own (a radio of the pilot's own),
//                         null = the first template of the board
//   profileOf:            (templateId) -> the core proposal of the Custom model for the FC's platform (the tab's
//                         radioWizardProfile(), profiles.js platformProfile()), null / missing = the template's own
// Returns { state: 'blocked', code, detail, reason }, texts auxiliaryRadioLoadBlocked_<code>:
//   FC_UNREAD, NO_MODES, RADIO_UNREADABLE, MODEL_UNREADABLE (detail: line and what), NO_TEMPLATE (detail: board),
//   MODEL_NOT_EVALUABLE (reason, detail), CHECK_FAILED (counter-check without an end, never seen)
// or { state: 'done', templateId, model: 'assignment' | preset, overrides, channels, changes, knobs, name, taken, skipped }
//   changes:          only with a preset: the switch changes of the candidate that matched, {} = the preset as it is
//   channels:         only with 'assignment': the own channels of switches the card has elsewhere than the automatic ones
//                     ({ <switch>: channel }, {} = none), as the store keeps them (radioWizardPanel.js sanitizeChannelPins())
//   overrides:        only with 'assignment' (the Custom model); overrides and knobs in the shape of the stores, for
//                     templateId. Found on a stage (stageFor()) and folded into the overrides (foldStage()), so the
//                     Custom model is the same as the one the counter-check built
//   name:             header.name of the model file, '' when it has none
//   knobs:            with a preset as well: the knobs of the card, to be taken over together with it
//   taken:            [{ sw, pos, label, ids }], everything the wizard shows afterwards, see shownBy(). A mode of the core
//                     whose place on the card is not known is in it where the proposal has it; skipped says so
//   skipped:          [{ code, sw, pos, ids, channel, reason, detail }], texts auxiliaryRadioLoadSkipped_<code>, parameters
//                     skippedParams(). reason is a code of auxiliaryRadioCompareReason_, detail its parameter. The core
//                     first, all of its codes start with CORE_ (the mode stays on the proposal's place):
//     CORE_NONE      the card has no position for it     CORE_ALWAYS   it is on in every position
//     CORE_COMBINED  it depends on several switches (detail)          CORE_OPEN     not known where it is (reason)
//     COMBINED       depends on several switches (detail)             ALWAYS, NEVER on or off in every position
//     CHANNEL        a channel of the mode is not evaluable (reason); the mode is left out everywhere
//     POSITION       this position is not evaluable (reason); the others of the switch are taken over
//     SWITCH_TYPE    the switch has another type on the radio         NOT_IN_WIZARD the wizard has no such switch or knob
//     MODE_UNKNOWN   the wizard does not know the mode
//     KNOB_STEPS     not cut into 2 to 6 equal steps (or reason)      KNOB_MODE     a mode the wizard puts on no knob
//     KNOB_MULTI     several modes in one step                        KNOB_TRAVEL   moves a servo, but not plainly -100..100 %
//     IDLE_CHANNEL   a switch feeds a channel without a mode, and the wizard cannot give it that channel
//     IDLE_REVERSED  it can, but the card sends the positions the other way round
//     SERVO_CHANNEL  feeds a channel of a servo, the wizard's model will not (reason, when it is not evaluable)
//     LOGIC_CHANNEL  the same for a channel a logic condition reads
//     CHECK          the counter-check does not agree
//     PRESET_MISSING modes of the preset the FC has no range for, or not for every position
//     PRESET_EXTRA   a mode the preset does not have there
export function loadRadioModel({ modelText, radioText, fc, linkChannels, servoChannels = [], reservedChannels = [], presets = [], templateId: preferred = null, profileOf = null }) {
    if (!fc || !Array.isArray(fc.ranges) || !fc.ranges.length || !fc.rcmap || !fc.rangeLogic || !Array.isArray(fc.conditions) || !servoChannels || !reservedChannels) return blockedBy('FC_UNREAD');
    const ranges = usable(fc.ranges);
    if (!ranges.length) return blockedBy('NO_MODES');
    const card = readCard(modelText, radioText);
    if (card.state) return card;
    // preferred: the radio of the pilot's own being shown (js/radioSetup/customRadios.js), when its board is the card's;
    // it may share the board with a built-in template, which would come first
    const fitsCard = (id) => (TEMPLATE_RADIO_BOARDS[id] || []).includes(card.board);
    const templateId = preferred && TEMPLATES[preferred] && fitsCard(preferred) ? preferred
        : templateForCard(parseRadioYaml(radioText)) || Object.keys(TEMPLATES).find(fitsCard);
    if (!templateId) return blockedBy('NO_TEMPLATE', card.board);
    // A mode that needs several ranges at once is left out by itself (below), not with its whole channel
    const opened = cardSystem({ card, fc: { ...fc, rangeLogic: 'OR' }, ranges, linkChannels });
    if (opened.state) return opened;
    const { actual, evaluator, link, replaced } = opened;
    // the last channel the radio link carries
    const carried = linkOf(linkChannels).channels;
    const needsAll = (id) => fc.rangeLogic !== 'OR' && ranges.filter((r) => r.id === id).length > 1;

    const template = TEMPLATES[templateId];
    const profile = (typeof profileOf === 'function' && profileOf(templateId)) || PROFILES[templateId];
    const labels = labelsOf(template);
    const nameOf = (id) => labels[id] || id;
    const elementOf = (control) => template.inventory.find((e) => isSwitch(e) && e.name === nameOf(control.id));
    // The same kind of switch on the radio as in the template (a type the template accepts as well, acceptedSwitchTypes)
    const fits = (control) => {
        const element = elementOf(control);
        if (control.type === 'knob') return Boolean(labels[control.id]) && !element;
        // The toggle of a button pair (edgetxEval.js pairControl): two push buttons of the template
        if (control.type === 'pair') {
            return control.members.every((name) => template.inventory.some((e) => e.name === name && e.type === 'momentary'));
        }
        if (!isHandle(control)) return true;
        if (!element || control.positions.length !== element.positions.length) return false;
        return ['group', 'multipos'].includes(control.type) ? control.positions.every((p, i) => p.value === (element.edgetxValues || [])[i]) : acceptedSwitchTypes(element).includes(control.type);
    };

    const budget = { left: MAX_EVALUATIONS };
    const known = new Map();
    const tables = (channel) => {
        if (!known.has(channel)) known.set(channel, channelTable(actual, channel, budget));
        return known.get(channel);
    };
    const conditionChannels = logicConditionRcChannels(fc.conditions);
    const skipped = [];
    const skip = (code, more) => { skipped.push(entry(code, more)); };
    const ids = unique(ranges.map((r) => r.id));

    const withRanges = (other) => cardSystem({ card, fc: { ...fc, rangeLogic: 'OR' }, ranges: other, linkChannels }).actual;
    // A radio of the pilot's own has no presets (js/radioSetup/customRadios.js)
    const candidates = typeof presets === 'function' ? presets(templateId) : presets;
    const found = (template.custom ? [] : candidates).map(({ preset: name, changes, wizard }) => ({ name, changes, wizard: wizard(templateId) }))
        .map((p) => ({ ...p, missing: missingOfPreset({ actual, tables, withRanges, needsAll, wizard: p.wizard, linkChannels, fits, nameOf }) }))
        // the candidate that misses the fewest of its modes; on a tie the earlier one (the plain presets come first), so a
        // changed preset on the card is not taken as the plain one with its change left over
        .filter((p) => p.missing)
        .reduce((best, p) => (!best || p.missing.length < best.missing.length ? p : best), null);
    const preset = found ? found.name : null;

    // ---- modes on switches
    const free = (channel) => !ranges.some((r) => channelOf(r) === channel);
    const wanted = {};             // { sw: { pos: [ids] } }, the core's modes included where the card has them
    const coreWrong = new Set();   // modes of the core whose place on the card is not known: they stay on the proposal's
    const atHome = new Set();      // ARM on the proposal's button pair, which no cell can name: it stays there
    const onKnob = new Map();      // knob control id -> [{ id, channel }]
    const cardChannels = new Map();   // switch -> channels of the card on which its positions turn a mode on
    const want = (sw, pos, id) => {
        wanted[sw] = wanted[sw] || {};
        wanted[sw][pos] = unique((wanted[sw][pos] || []).concat(id));
    };

    const knobChannelsOf = (id) => channelsOf(actual, id).filter((ch) => onlyKnob(tables(ch)) && tables(ch).cells.some((cell) => modeIn(cell, id) !== OFF));
    const traceKnob = (id, channel) => {
        const control = tables(channel).controls[0];
        const at = { ids: [id], sw: nameOf(control.id), channel };
        if (elementOf(control)) skip('SWITCH_TYPE', { ...at, reason: 'TEMPLATE_TYPE', detail: at.sw });
        else if (!fits(control)) skip('NOT_IN_WIZARD', at);
        else if (!modeById(id)) skip('MODE_UNKNOWN', at);
        else if (!isKnobMode(id)) skip('KNOB_MODE', at);
        else onKnob.set(control.id, (onKnob.get(control.id) || []).concat({ id, channel }));
    };
    const traceMode = (id) => {
        const home = coreHome(profile, id);
        const channels = channelsOf(actual, id);
        const switches = channels.filter((ch) => !onlyKnob(tables(ch)));
        const knobChannels = knobChannelsOf(id);
        const traces = needsAll(id) ? [{ channel: channels.length === 1 ? channels[0] : null, problem: 'CHANNEL', reason: 'RANGE_LOGIC', detail: '' }]
            : switches.map((channel) => ({ channel, ...traceSwitches(tables(channel), id, nameOf) }));
        const problems = traces.filter((t) => t.problem);
        if (problems.length) {
            const codes = home ? { CHANNEL: 'CORE_OPEN', ALWAYS: 'CORE_ALWAYS', COMBINED: 'CORE_COMBINED' } : {};
            problems.forEach(({ problem, channel, reason, detail }) => skip(codes[problem] || problem, { ids: [id], channel, reason, detail }));
            if (home) coreWrong.add(id);
            return;
        }
        const on = traces.flatMap((t) => t.on.map((p) => ({ ...p, channel: t.channel })));
        const isOn = (control, pos) => on.some((p) => p.control.id === control.id && p.pos === pos);
        const open = traces.flatMap((t) => t.open.map((p) => ({ ...p, channel: t.channel }))).filter((p) => !p.control || !isOn(p.control, p.pos));
        if (!on.length && !open.length && !knobChannels.length) {
            skip(home ? 'CORE_NONE' : 'NEVER', { ids: [id], channel: channels.length === 1 ? channels[0] : null });
            if (home) coreWrong.add(id);
            return;
        }
        open.forEach(({ control, pos, channel, reason, detail }) => {
            skip(home ? 'CORE_OPEN' : 'POSITION', { ids: [id], sw: control && nameOf(control.id), pos, channel, reason, detail });
        });
        on.forEach(({ control, pos, channel }) => {
            const sw = nameOf(control.id);
            const at = { ids: [id], sw, pos, channel };
            // the toggle of the proposal's ARM pair: no cell names it, the proposal has it there
            if (control.type === 'pair' && home && sw === home.sw && pos === home.pos && fits(control)) {
                atHome.add(id);
                return;
            }
            if (elementOf(control) && !fits(control)) skip(home ? 'CORE_OPEN' : 'SWITCH_TYPE', { ...at, pos: null, reason: 'TEMPLATE_TYPE', detail: sw });
            else if (!elementOf(control)) skip('NOT_IN_WIZARD', at);
            else if (!modeById(id) || !sanitizeOverrides(template, profile, { [sw]: { [pos]: id } })[sw]) skip('MODE_UNKNOWN', at);
            else if (preset) skip('PRESET_EXTRA', at);
            else {
                want(sw, pos, id);
                // a channel of its own on the card (no second control on it): a channel the wizard can give it
                const alone = tables(channel).controls.length === 1;
                // (ARM on a multi-position switch has the ARM channel, not that switch's)
                if (id === BOX.ARM && elementOf(control).type === '6pos') return;
                cardChannels.set(sw, unique((cardChannels.get(sw) || []).concat(alone ? channel : null)));
            }
        });
        knobChannels.forEach((channel) => traceKnob(id, channel));
    };
    if (preset) {
        // Its switches agree, and its own knob (missingOfPreset); what is left sits on the pilot's knobs, or is no mode of
        // the preset
        const own = usable(found.wizard.ranges).map((r) => r.id);
        const owned = presetKnobs(template);
        const pilots = (channel) => !owned.includes(nameOf(tables(channel).controls[0].id));
        ids.forEach((id) => (own.includes(id) ? knobChannelsOf(id).filter(pilots).forEach((channel) => traceKnob(id, channel)) : traceMode(id)));
        if (found.missing.length) skip('PRESET_MISSING', { ids: found.missing });
    } else {
        // the modes the proposal has a place for always (CORE_NONE when the card has none), the others where the FC has them
        unique(CORE_MODES.filter((id) => coreHome(profile, id)).concat(ids)).forEach(traceMode);
    }

    // ---- switches the card sends on a channel of their own without a mode: the switch keeps that channel (cardPins()).
    // Not for a switch that has a mode elsewhere, or that keeps a mode of the core the card does not have. A channel of a
    // servo rule or logic condition only when it is sent just as the wizard does; SERVO_CHANNEL / LOGIC_CHANNEL say it else
    const idle = new Set();
    if (!preset) {
        const taken = (servoChannels || []).concat(conditionChannels);
        for (let channel = FIRST_AUX_CHANNEL; channel <= Math.min(carried, RC_CHANNEL_COUNT); channel++) {
            if (!free(channel) || !evaluator.feeds(link.start + channel)) continue;
            const found = actual.channel(channel);
            // one function button by itself: the wizard has only the group of them
            if (found.reason === 'CUSTOM_SWITCH' && !taken.includes(channel)) skip('IDLE_CHANNEL', { sw: found.detail, channel });
            if (found.reason || found.controls.length !== 1 || found.controls[0].type === 'knob') continue;
            const control = found.controls[0];
            const element = elementOf(control);
            const sw = nameOf(control.id);
            if ([...coreWrong].some((id) => (coreHome(profile, id) || {}).sw === sw)) continue;
            const at = { sw, channel };
            const sent = control.positions.map((_, pos) => found.in({ [control.id]: pos }).output);
            const plain = element && fits(control) ? switchValues(element) : [];
            const reversed = !taken.includes(channel) && sent.join() === plain.slice().reverse().join();
            if (!element || cardChannels.has(sw) || (sent.join() !== plain.join() && !reversed)) {
                if (!taken.includes(channel)) skip('IDLE_CHANNEL', at);
                continue;
            }
            if (sent.join() !== plain.join()) skip('IDLE_REVERSED', at);
            cardChannels.set(sw, [channel]);
            idle.add(sw);
        }
    }

    // ---- modes on knobs and sliders
    const knobs = {};
    onKnob.forEach((list, control) => {
        const sw = nameOf(control);
        const own = unique(list.map((e) => e.channel)).map(tables);
        const modes = unique(list.map((e) => e.id)).map((id) => {
            const used = list.filter((e) => e.id === id).map((e) => tables(e.channel));
            return { id, values: used[0].cells.map((_, i) => either(used.map((t) => modeIn(t.cells[i], id)))) };
        });
        const channel = own.length === 1 ? own[0].channel : null;
        const steps = fitSteps(modes, own);
        if (!steps) {
            const stands = modes.map((m) => standsOpen(own, m.values)).find((i) => i >= 0);
            const { reason = null, detail = '' } = stands === undefined ? {} : own.map((t) => t.cells[stands]).find((c) => c.reason);
            skip('KNOB_STEPS', { sw, ids: modes.map((m) => m.id), channel, reason, detail });
            return;
        }
        const chosen = steps.map(({ on, open }, pos) => {
            if (open.length) {
                const cell = own.map((t) => t.cells[Math.round(((pos + 0.5) * (KNOB_MAX - KNOB_MIN)) / steps.length)]).find((c) => c.reason) || {};
                skip('POSITION', { sw, pos, ids: open, channel, reason: cell.reason || null, detail: cell.detail || '' });
            }
            if (on.length > 1) skip('KNOB_MULTI', { sw, pos, ids: on, channel });
            return on.length === 1 ? on[0] : null;
        });
        if (chosen.some((id) => id !== null)) knobs[sw] = { steps: chosen };
    });

    // ---- knobs that move a servo
    const plain = ({ cells }) => cells.every((cell, i) => cell.output === i + KNOB_MIN);
    const bent = new Set();
    (servoChannels || []).filter((ch) => isKnobChannel(ch) && ch <= carried && free(ch)).sort((a, b) => a - b).forEach((channel) => {
        const table = tables(channel);
        if (!onlyKnob(table) || !fits(table.controls[0])) return;
        const sw = nameOf(table.controls[0].id);
        if (knobs[sw]) return;
        if (plain(table)) {
            knobs[sw] = { channel };
        } else {
            bent.add(channel);
            skip('KNOB_TRAVEL', { sw, channel });
        }
    });

    // ---- counter-check
    // With a preset only its knobs are new, missingOfPreset() has compared the switches
    const confirmPins = (pins) => confirmAssignment({
        actual, templateId, wanted, knobs, linkChannels, servoChannels, conditionChannels, reservedChannels, profile, pins,
        keep: preset ? [] : [...coreWrong, ...atHome],
        ignored: preset ? ids.concat(CORE_MODES).filter((id) => !Object.values(knobs).some((k) => k.steps && k.steps.includes(id))) : [...coreWrong],
        reported: preset ? ids : unique(skipped.flatMap((e) => e.ids)),
    });
    // ---- the card's channels: a switch the card has on one channel of its own that is not the automatic one keeps it
    // (pinned); pinning one may move the automatic ones, so again until nothing moves. Pinned before the counter-check, on
    // the cells as read, since the check compares channels as well (ARM's switch takes CH5 automatically);
    // once more after it, as what it took out may move the automatic ones. Not onto a channel of a hard user, a
    // servo rule for one (reserved.js): the switch takes the next free one, SERVO_CHANNEL / LOGIC_CHANNEL below say what
    // that channel loses (a pin there would be an error, validate.js CHANNEL_RESERVED)
    const avoid = (servoChannels || []).concat(conditionChannels, reservedEntries(reservedChannels).map((e) => e.channel)).filter((ch) => !softOnly(reservedChannels, ch));
    const pinsFor = (base) => (preset ? {} : cardPins(base, cardChannels, avoid, idle));
    const read = stageFor(templateId, wanted, { profile, keep: preset ? [] : [...coreWrong, ...atHome] });
    let pins = pinsFor({ templateId, stage: read.stage, overrides: read.overrides, knobs, servoChannels, conditionChannels, reservedChannels, profile });
    let { setup, removed } = confirmPins(pins);
    if (!setup) return blockedBy('CHECK_FAILED');
    const again = pinsFor({ ...setup, pins: {} });
    if (JSON.stringify(again) !== JSON.stringify(pins)) {
        pins = again;
        ({ setup, removed } = confirmPins(pins));
        if (!setup) return blockedBy('CHECK_FAILED');
    }
    skipped.push(...removed);

    // ---- channels the FC needs for something else than modes
    const built = buildAssignment(setup);
    const own = wizardSystem(built.wizard, linkChannels);
    const ofPreset = found ? wizardSystem(found.wizard, linkChannels) : null;
    const knobChannels = built.view.knobs.filter((k) => k.channel).map((k) => k.channel);
    unique((servoChannels || []).concat(conditionChannels)).filter((ch) => ch >= FIRST_AUX_CHANNEL && ch <= carried).forEach((channel) => {
        if (!evaluator.feeds(link.start + channel) || replaced(channel) || bent.has(channel)) return;
        if (sameOutput(actual, ofPreset && !knobChannels.includes(channel) ? ofPreset : own, channel, { left: MAX_EVALUATIONS })) return;
        const table = tables(channel);
        const servo = (servoChannels || []).includes(channel);
        skip(servo ? 'SERVO_CHANNEL' : 'LOGIC_CHANNEL', {
            channel, reason: table.reason || null, detail: table.reason ? table.detail : table.controls.filter(isHandle).map((c) => nameOf(c.id)).join(' + '),
        });
    });

    const changes = preset ? found.changes || {} : null;
    // A preset: what its view shows (radioWizardPreset.js presetAvatarView(), with the channels of its file when the
    // candidate gives them)
    const stageView = preset ? buildWizardView({ transmitter: templateId, stage: PRESET_STAGE[preset], overrides: changes }) : null;
    const presetView = preset && found.wizard.channels ? presetAvatarView(stageView, found.wizard.channels, found.wizard.chain || null) : stageView;
    const view = preset ? { ...presetView, knobs: built.view.knobs } : built.view;
    return {
        state: 'done', templateId, model: preset || 'assignment',
        ...(preset ? { changes } : { overrides: foldStage(templateId, setup.stage, setup.overrides), channels: sanitizeChannelPins(template, setup.pins) }),
        knobs: setup.knobs, name: modelNameOf(card.model), taken: shownBy(view, preset ? {} : setup.pins), skipped: sortSkipped(skipped),
    };
}

// Own channels that give the switches of a setup the channels of the card: { <switch>: channel } for every switch with a
// channel in the wizard whose modes the card has on exactly one channel that carries it alone (cardChannels: switch ->
// [channels], null for one shared with other controls), another one than the wizard would give it, and that no other
// switch claims, and none of avoid (channels something else uses). idle: switches without a mode, which
// have no channel but this one, and may have one of avoid. Round by round, as a pin moves the automatic switches around it.
function cardPins(setup, cardChannels, avoid = [], idle = new Set()) {
    const claims = [...cardChannels.values()].filter((own) => own.length === 1 && own[0] !== null).map((own) => own[0]);
    const shared = new Set(claims.filter((ch, i) => claims.indexOf(ch) !== i));
    let pins = {};
    for (let round = 0; round <= RC_CHANNEL_COUNT; round++) {
        const { view } = buildAssignment({ ...setup, pins });
        const next = { ...pins };
        view.rows.forEach((row) => {
            const own = cardChannels.get(row.sw) || [];
            if ((row.channel || idle.has(row.sw)) && own.length === 1 && own[0] !== null && own[0] !== row.channel && !shared.has(own[0]) && (idle.has(row.sw) || !avoid.includes(own[0]))
                && own[0] >= FIRST_AUX_CHANNEL && own[0] <= RC_CHANNEL_COUNT) next[row.sw] = own[0];
        });
        if (JSON.stringify(next) === JSON.stringify(pins)) return pins;
        pins = next;
    }
    return pins;
}

// header.name of a model as EdgeTX wrote it, without control characters; '' when there is none.
function modelNameOf(model) {
    const header = model && typeof model.get === 'function' ? model.get('header') : undefined;
    // eslint-disable-next-line no-control-regex
    return String(text(header, 'name', '') || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

// The text of a skipped entry: auxiliaryRadioLoadSkipped_<key>. KNOB_STEPS speaks of the ExpressLRS switch modes; on a
// FrSky link (radioWizardLink.js id) it has a text of its own.
export function skippedKey(code, linkChannels) {
    return code === 'KNOB_STEPS' && linkOf(linkChannels).system === 'frsky' ? 'KNOB_STEPS_FRSKY' : code;
}

// Parameters of auxiliaryRadioLoadSkipped_<code>, the same for every code:
//   $1 modes, $2 place on the radio ("SB Up", "S1 step 2", "SA + SD", "CH9"), $3 channel number, $4 reason, $5 the fixed
//   place in the wizard
// namesOf(ids) -> text;  reasonText(reason, detail) -> text
export function skippedParams(templateId, { sw, pos, ids, channel, reason, detail }, namesOf, reasonText) {
    const place = (name, p) => {
        const element = TEMPLATES[templateId].inventory.find((e) => e.name === name);
        if (/^S[A-Z]\+S[A-Z]$/.test(name)) return name.split('+').join(' + ');   // the toggle of an ARM pair
        if (p === null) return name;
        if (!element) return `${name} ${p + 1}`;
        return isSwitch(element) ? `${name} ${element.positions[p] ?? p + 1}` : `${name} step ${p + 1}`;
    };
    const home = ids.length ? coreHome(PROFILES[templateId], ids[0]) : null;
    let where = channel === null ? '' : `CH${channel}`;
    if (sw !== null) where = place(sw, pos);
    else if (reason === null && detail) where = detail;
    return [namesOf(ids), where, channel === null ? '' : String(channel), reason === null ? '' : reasonText(reason, detail), home ? place(home.sw, home.pos) : ''];
}

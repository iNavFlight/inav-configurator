'use strict';

// View model and live state of the transmitter avatar. It is built from buildWizardView()'s data and the edges of the
// mode ranges, so it cannot show an assignment the table would not show.

import { TEMPLATES, ACRO, isSwitch, positionEdges, isRangeActive, cellModes, radioById, CHANNEL_RANGE_MIN, CHANNEL_RANGE_MAX } from './radioSetup/index.js';
import { radioDrawing } from './radioSetup/drawings/index.js';
import { decodeCell } from './radioWizardPanel.js';
import { chainLines } from './radioWizardPreset.js';

const AVATAR_FACES = Object.freeze(['front', 'top']);

export const LIVE_OK = 'ok';
export const LIVE_OUT_OF_RANGE = 'outOfRange';   // below 900, from 2100 up, or no number (no FC data)
export const LIVE_NO_SIGNAL = 'noSignal';        // the receiver delivers fewer channels than the switch needs

const PROPORTIONAL_EDGES = Object.freeze([CHANNEL_RANGE_MIN, CHANNEL_RANGE_MAX]);
// The two halves of an ARM channel the arm lock drives: disarmed, armed
const ARM_EDGES = Object.freeze([CHANNEL_RANGE_MIN, 1500, CHANNEL_RANGE_MAX]);

// Start inclusive, end exclusive, as INAV tests a mode range (rc_modes.c:249-250)
function positionInEdges(edges, us) {
    if (typeof us !== 'number' || !Number.isFinite(us)) {
        return null;
    }
    for (let p = 0; p + 1 < edges.length; p++) {
        if (isRangeActive({ start: edges[p], end: edges[p + 1] }, us)) {
            return p;
        }
    }
    return null;
}

const FUNCTION_BUTTON = /^SW(\d+)$/;

function placement(control) {
    if (!control || !AVATAR_FACES.includes(control.face)) {
        return null;
    }
    const out = { face: control.face, x: control.x, y: control.y };
    if (control.points) {
        out.points = control.points.map((p) => [p[0], p[1]]);
        out.x = out.points.reduce((s, p) => s + p[0], 0) / out.points.length;
        out.y = out.points.reduce((s, p) => s + p[1], 0) / out.points.length;
    }
    out.side = control.side || (out.x < 50 ? 'left' : 'right');
    ['on', 'r', 'orient', 'len', 'form', 'size', 'rot', 'sym'].forEach((key) => { if (control[key] !== undefined) out[key] = control[key]; });
    return out;
}

// buttons: [[number, control]]
function buttonBlock(buttons) {
    if (!buttons.length || buttons.some(([, c]) => !c || !c.face)) return null;
    const first = buttons[0][1];
    const block = { face: first.face, points: buttons.map(([, c]) => [c.x, c.y]) };
    if (first.sym) block.sym = first.sym;
    if (first.side) block.side = first.side;
    if (buttons.some(([, c]) => c.verified === false)) block.verified = false;
    return block;
}

const functionButtons = (names, controls) => names.filter((name) => FUNCTION_BUTTON.test(name))
    .map((name) => [Number(FUNCTION_BUTTON.exec(name)[1]), controls[name]])
    .sort((a, b) => a[0] - b[0]);

// A drawing cannot clear the doubt of the template: Apply and the model export are blocked by it.
const isUnverified = (control, element) => [control, element].some((c) => Boolean(c) && c.verified === false);

// Control of a template element: by the name printed on the radio (label), else by its EdgeTX name;
// a group GR<n> stands for all function buttons.
function templateControl(drawing, name) {
    const found = Object.entries(drawing.controls).find(([key, c]) => (c.label || key) === name);
    if (found) return found[1];
    return /^GR\d+$/.test(name) ? buttonBlock(functionButtons(Object.keys(drawing.controls), drawing.controls)) : null;
}

const GENERIC_FRONT = [['M', 5, 10], ['Q', 5, 2, 14, 2], ['L', 86, 2], ['Q', 95, 2, 95, 10], ['L', 99, 80], ['Q', 100, 98, 90, 98], ['L', 82, 98],
    ['Q', 75, 98, 72, 90], ['L', 28, 90], ['Q', 25, 98, 18, 98], ['L', 10, 98], ['Q', 0, 98, 1, 80]];

// Plain body for a template without a drawing, from its layout (0..1 per face). The layout has no sticks: one is drawn
// per side with a horizontal trim (below the stick) and a vertical one (beside it).
function genericDrawing(template) {
    const layout = template.layout || { aspect: 0.7, elements: {} };
    const height = Math.round(layout.aspect * 100);
    const depth = 35;
    const controls = {};
    const trims = [];
    Object.entries(layout.elements).forEach(([name, e]) => {
        if (!AVATAR_FACES.includes(e.face)) return;
        const scale = e.face === 'top' ? depth : height;
        const c = { face: e.face, side: e.side, x: e.x * 100, y: e.y * scale };
        if (e.points) c.points = e.points.map((p) => [p[0] * 100, p[1] * scale]);
        if (e.orient) c.orient = e.orient;
        if (e.len) c.len = e.len * (e.orient === 'v' ? scale : 100);
        if (e.form === 'button') c.form = e.form;   // latching push button of a custom radio
        const element = template.inventory.find((i) => i.name === name);
        if (element && element.type === 'trim') trims.push({ ...c, name });
        else controls[name] = c;
    });
    const sticks = ['left', 'right'].map((side) => {
        const h = trims.find((t) => t.side === side && t.orient === 'h');
        const v = trims.find((t) => t.side === side && t.orient === 'v');
        return h && v ? { x: h.x, y: v.y, r: 8.5 } : null;
    }).filter(Boolean);
    const body = `${GENERIC_FRONT.map(([cmd, ...v]) => cmd + v.map((n, i) => (i % 2 ? (n * height) / 100 : n)).join(' ')).join(' ')} Z`;
    return {
        front: { height, behind: [], body, details: [], sticks, trims },
        top: { depth, behind: [], body: `M1,-1 L3,${depth - 10} Q3,${depth} 12,${depth} L88,${depth} Q97,${depth} 97,${depth - 10} L99,-1 Z`, details: [] },
        controls,
    };
}

function avatarBase(drawing, elements) {
    const trims = drawing.front.trims.map((t) => ({
        name: t.name || '', type: 'trim', kind: 'trim', unverified: false, verifyNote: '',
        place: { face: 'front', side: t.x < 50 ? 'left' : 'right', x: t.x, y: t.y, orient: t.orient, len: t.len, rot: t.rot },
    }));
    return {
        drawing,
        faces: drawing.top ? AVATAR_FACES : ['front'],
        elements: elements.concat(trims),
        sticks: drawing.front.sticks.map((s) => ({ face: 'front', side: s.x < 50 ? 'left' : 'right', x: s.x, y: s.y, r: s.r })),
        unplaced: elements.filter((e) => !e.place).map((e) => e.name),
    };
}

// view: buildWizardView(). Element of the model: place null = unknown, channel null = not mixed, channels = every
// channel the switch feeds, positions[].modes = box ids or ACRO. Only an element with positions gets a callout.
// template: for a custom radio that is still being made and not in TEMPLATES yet.
// movable: only on a custom radio, where the place is part of its definition.
export function buildAvatarModel(view, {
    readOnly = false, radio = view && view.transmitter, template: given = null, drawing = radioDrawing(radio), editPositions = false,
} = {}) {
    const template = given || (view && TEMPLATES[view.transmitter]);
    if (!template) {
        throw new Error(`Unknown transmitter "${view && view.transmitter}"`);
    }
    const rows = new Map(view.rows.map((row) => [row.sw, row]));
    const used = drawing || genericDrawing(template);
    const own = template.custom === true && template.generated !== true;
    const elements = template.inventory.filter((element) => element.type !== 'trim').map((element) => {
        const control = templateControl(used, element.name);
        const unverified = isUnverified(control, element);
        const place = placement(control);
        const out = {
            name: element.name,
            type: element.type,
            kind: isSwitch(element) ? 'switch' : element.type,
            place,
            unverified,
            verifyNote: unverified ? (element.verifyNote || '') : '',
            movable: own,
        };
        if (out.kind !== 'switch') {
            const knob = (view.knobs || []).find((k) => k.sw === element.name);
            return knob ? { ...out, ...knobState(knob) } : out;
        }
        const row = rows.get(element.name);
        out.channel = row && row.channel ? row.channel : null;
        out.channels = row && Array.isArray(row.channels) ? row.channels.slice() : (out.channel ? [out.channel] : []);
        out.used = out.channel !== null;
        if (row && row.armOnly !== undefined) out.armOnly = row.armOnly;
        out.editable = true;
        out.edges = positionEdges(element);
        out.positions = element.positions.map((label, pos) => {
            const cell = row && row.cells[pos];
            const value = cell ? cell.value : '';
            const decoded = decodeCell(value);
            return {
                pos,
                label,
                value,
                text: cell ? cell.text : '',
                modes: decoded === ACRO ? [ACRO] : cellModes(decoded),
                src: cell ? cell.src : null,
                locked: Boolean(cell && cell.locked),
                // ARM needs two buttons pressed together: the other one
                ...(cell && cell.pair ? { pair: cell.pair } : {}),
            };
        });
        // The button runs a preset's chain of stick commands on the radio
        if (row && row.chain) out.chain = { commands: row.chain.commands, lines: chainLines(row.chain.commands) };
        return out;
    });
    // Drawn but not assignable: no checked model file format for these buttons
    if (drawing && Array.isArray(template.shownButtons) && template.shownButtons.length) {
        buttonBlocks(template.shownButtons, drawing.controls).filter((e) => e.place)
            .forEach((e) => elements.push({ ...e, shownOnly: true, editable: false, movable: false }));
    }
    const row = radioById(radio);
    const base = avatarBase(used, elements);
    const missingTrims = drawing ? [] : template.inventory.filter((e) => e.type === 'trim' && !used.front.trims.some((t) => t.name === e.name));
    return {
        ...base,
        unplaced: base.unplaced.concat(missingTrims.map((e) => e.name)),
        radio: row ? row.id : null,
        transmitter: template.id,
        name: row ? row.label : template.name,
        readOnly: Boolean(readOnly),
        displayOnly: false,
        positionEdit: Boolean(editPositions) && elements.some((e) => e.movable),
    };
}

// A locked knob is the one a preset takes itself: it shows its steps but opens no dialog.
function knobState(knob) {
    const out = { editable: !knob.locked, used: knob.channel !== null, value: knob.value, functions: knob.functions, wanted: knob.wanted };
    if (!knob.cells.length) return out;
    return {
        ...out,
        channel: knob.channel,
        channels: knob.channels || (knob.channel ? [knob.channel] : []),
        ...(knob.armOnly !== undefined ? { armOnly: knob.armOnly } : {}),
        proportional: !knob.steps,
        edges: knob.edges || [],
        positions: knob.cells.map((cell) => ({ ...cell, modes: cell.modes.slice() })),
    };
}

// Switch type of radios.js: [type, positions] as templates.js names them
const ROW_SWITCHES = Object.freeze({
    '3POS': ['3pos', ['Up', 'Mid', 'Down']],
    '2POS': ['2pos', ['Up', 'Down']],
    TOGGLE: ['momentary', ['Released', 'Pressed']],
    MULTIPOS: ['6pos', ['1', '2', '3', '4', '5', '6']],
});
// Function buttons farther apart than this (drawing units) are two blocks with a callout each.
const BLOCK_GAP = 20;

function shownSwitch(name, type, labels, control) {
    return {
        name, type, kind: 'switch', place: placement(control), unverified: isUnverified(control), verifyNote: '',
        channel: null, channels: [], used: false, edges: [],
        positions: labels.map((label, pos) => ({ pos, label, value: '', text: '', modes: [], src: null, locked: false })),
    };
}

// For a radio without a wizard template; null without a drawing
export function buildRadioAvatarModel(id, drawing = radioDrawing(id)) {
    const row = radioById(id);
    return row && drawing ? rowAvatarModel(row, drawing) : null;
}

export function rowAvatarModel(row, drawing) {
    const { controls } = drawing;
    const elements = [];
    const inventory = row.switches.concat(row.pots).map((entry) => entry.split(':'));
    inventory.forEach(([name, type]) => {
        if (type === 'FS') return;
        const control = controls[name];
        const label = (control && control.label) || name;
        if (ROW_SWITCHES[type]) {
            elements.push(shownSwitch(label, ...ROW_SWITCHES[type], control));
            return;
        }
        const kind = type === 'SLIDER' || (control && control.orient) ? 'slider' : 'pot';
        elements.push({ name: label, type: kind, kind, place: placement(control), unverified: isUnverified(control), verifyNote: '' });
    });
    elements.push(...buttonBlocks(inventory.filter(([, type]) => type === 'FS').map(([name]) => name), controls));
    return { ...avatarBase(drawing, elements), radio: row.id, transmitter: null, name: row.label, readOnly: true, displayOnly: true };
}

// One element per group of function buttons that lie together on the drawing ("SW1-SW6")
function buttonBlocks(names, controls) {
    const blocks = [];
    functionButtons(names, controls).forEach((button) => {
        const block = blocks[blocks.length - 1];
        const last = block && block[block.length - 1][1];
        const c = button[1];
        const near = block && (!c || !c.face || !last || !last.face || (c.face === last.face && Math.hypot(c.x - last.x, c.y - last.y) <= BLOCK_GAP));
        if (near) block.push(button);
        else blocks.push([button]);
    });
    return blocks.map((block) => {
        const first = block[0][0];
        const last = block[block.length - 1][0];
        const name = first === last ? `SW${first}` : `SW${first}-SW${last}`;
        return shownSwitch(name, 'buttons', block.map(([number]) => String(number)), buttonBlock(block));
    });
}

export function avatarElement(model, name) {
    return (model && model.elements.find((e) => e.name === name)) || null;
}

// Two cases have no live state: a switch of a read-only (preset) model, because its channel carries several switches, and
// the buttons of an ARM pair, because their channel carries the arm lock's output and would show both as pressed.
// channels: FC.RC.channels (index 0 = CH1). acroActive: there is no box for ACRO, the tab works it out.
// state: 'on' = a mode of the position is active on the FC, 'inRange' = it holds modes but none is active, 'free' = none.
export function avatarLiveState(model, { channels = [], activeChannels = 0, isModeActive = () => false, acroActive = false } = {}) {
    const out = {};
    const delivered = Number.isInteger(activeChannels) && activeChannels > 0 ? activeChannels : 0;
    model.elements.forEach((element) => {
        const put = (signal, us = null, pos = null, state = null, modes = []) => { out[element.name] = { signal, us, pos, state, modes }; };
        if (!element.channel || (model.readOnly && element.kind === 'switch')) return;
        if ((element.positions || []).some((p) => p.pair)) return;
        if (element.channel > delivered) {
            put(LIVE_NO_SIGNAL);
            return;
        }
        const raw = Array.isArray(channels) ? channels[element.channel - 1] : undefined;
        const us = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
        // Only ARM on an element with steps: its channel tells armed (the ARM position) or not (any other one)
        const armed = element.armOnly === undefined ? null : positionInEdges(ARM_EDGES, us);
        if (armed === 0 || (element.proportional && positionInEdges(PROPORTIONAL_EDGES, us) !== null)) {
            put(LIVE_OK, us);
            return;
        }
        const pos = armed === 1 ? element.armOnly : positionInEdges(element.edges, us);
        if (pos === null) {
            put(LIVE_OUT_OF_RANGE, us);
            return;
        }
        const modes = element.positions[pos].modes.map((mode) => {
            const active = mode === ACRO ? Boolean(acroActive) : Boolean(isModeActive(mode));
            return { mode, state: active ? 'on' : 'inRange' };
        });
        let state = 'free';
        if (modes.some((m) => m.state === 'on')) state = 'on';
        else if (modes.length > 0) state = 'inRange';
        put(LIVE_OK, us, pos, state, modes);
    });
    return out;
}

// After detach() tick() returns null, so a late timer or MSP callback touches nothing. changed: every switch right after
// attach(), then only those whose state differs from the last tick.
export function createAvatarLive() {
    let model = null;
    let last = null;
    return {
        attach(next) {
            model = next || null;
            last = null;
        },
        detach() {
            this.attach(null);
        },
        get model() {
            return model;
        },
        tick(input) {
            if (!model) return null;
            const state = avatarLiveState(model, input);
            const changed = Object.keys(state).filter((sw) => !last || JSON.stringify(last[sw]) !== JSON.stringify(state[sw]));
            last = state;
            return { state, changed };
        },
    };
}

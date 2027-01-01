/**
 * Dragging a control on the avatar drawings (js/radioWizardPointerDrag.js): the symbol follows the pointer, a press
 * without moving is a click, a drag that is cancelled leaves everything as it was.
 *
 * Runs with: node --test tests/radio-pointer-drag.test.mjs
 *
 * The drawing shows at half its size and 100 px from the left and top: drawing units = (page - 100) * 2.
 */
import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPointerDrag } from '../js/radioWizardPointerDrag.js';
import { renderAvatarSvg } from '../js/radioAvatarSvg.js';
import { newDraft, addElement, draftAvatarModel } from '../js/radioWizardRadio.js';

const view = { dragging: false };
const svg = {
    getAttribute: () => 'front',
    getScreenCTM: () => ({ inverse: () => null }),
    createSVGPoint: () => ({ matrixTransform() { return { x: (this.x - 100) * 2, y: (this.y - 100) * 2 }; } }),
};
const symbol = (name, key = 'data-sw') => ({ name, key, translate: '', closest: () => svg });
const handlers = {};
const on = (name, selector, handler) => { handlers[name] = handler || selector; };

// As much of jQuery as the module uses
const wrap = (list) => ({
    0: list[0],
    filter: (keep) => wrap(list.filter((el) => keep.call(el))),
    attr: (key) => (key === list[0].key ? list[0].name : undefined),
    css: (key, value) => list.forEach((el) => { el[key] = value; }),
    closest: (what) => ({ toggleClass: (cls, state) => { if (what === '.radio-avatar-view') view[cls] = state; } }),
});
const $doc = { off() {}, on(...args) { on(...args); return $doc; } };
const oldGlobals = [globalThis.$, globalThis.document];
globalThis.document = { elementFromPoint: () => ({ closest: (what) => (what === 'svg.radio-avatar-svg' ? svg : null) }) };
globalThis.$ = (el) => (el === globalThis.document ? $doc : wrap([el]));
after(() => { [globalThis.$, globalThis.document] = oldGlobals; });

describe('dragging a control', () => {
    let symbols;
    let calls;
    let drag;
    let inside;
    const down = (name, x, y) => handlers['pointerdown.t'].call(symbols[name], { button: 0, clientX: x, clientY: y, preventDefault() {} });
    const move = (x, y) => handlers['pointermove.t']({ clientX: x, clientY: y });
    const up = (x, y) => handlers['pointerup.t']({ clientX: x, clientY: y });

    beforeEach(() => {
        symbols = { SA: symbol('SA'), SB: symbol('SB'), S1: symbol('S1', 'data-el') };
        calls = [];
        const $area = { off() {}, on, css() {}, 0: { contains: (el) => inside && el === svg },
            find: (face) => ({ find: (what) => wrap(face === 'svg[data-face="front"]' && what === '.radio-avatar-switch, .radio-avatar-analog' ? Object.values(symbols) : []) }) };
        inside = true;
        drag = createPointerDrag({
            $area, selector: '', ns: '.t',
            start: (target) => (target.name === 'SB' ? null : target.name),
            end: (name, from, to) => calls.push(['end', name, from.x, from.y, to.x, to.y, symbols.SA.translate]),
            click: (name) => calls.push(['click', name]),
        });
    });

    test('the symbol moves with the pointer in drawing units, and is back on its place when it is let go', () => {
        down('SA', 200, 200);
        move(202, 200);
        assert.deepEqual([symbols.SA.translate, view.dragging], ['', false]);   // 4 px and less is no drag
        move(230, 190);
        assert.deepEqual([symbols.SA.translate, symbols.SB.translate, view.dragging], ['60px -20px', '', true]);
        up(240, 180);
        assert.deepEqual([calls, view.dragging, drag.consumeClick()], [[['end', 'SA', 200, 200, 280, 160, '']], false, true]);
        move(300, 300);
        assert.equal(symbols.SA.translate, '');
    });

    test('drawn again while it is dragged: the new symbol follows', () => {
        down('SA', 200, 200);
        move(230, 200);
        symbols.SA = symbol('SA');
        move(240, 200);
        assert.equal(symbols.SA.translate, '80px 0px');
        up(240, 200);
    });

    test('a press without moving is a click; what may not move is not grabbed', () => {
        down('SA', 200, 200);
        up(200, 200);
        assert.deepEqual([calls, drag.consumeClick()], [[['click', 'SA']], false]);
        down('SB', 200, 200);
        move(260, 200);
        up(260, 200);
        assert.deepEqual([calls.length, symbols.SB.translate], [1, '']);
    });

    test('a knob follows as a switch does; let go beside the drawings nothing is moved', () => {
        down('S1', 200, 200);
        move(230, 200);
        assert.deepEqual([symbols.S1.translate, symbols.SA.translate], ['60px 0px', '']);
        inside = false;
        up(230, 200);
        assert.deepEqual([calls, symbols.S1.translate], [[], '']);
    });

    test('the drawing has what the dragging looks for: one symbol per control, by class and name', () => {
        const { draft } = addElement(addElement(newDraft(), { type: '3pos', face: 'front', x: 0.3, y: 0.2 }).draft, { type: 'pot', face: 'front', x: 0.7, y: 0.2 });
        const text = renderAvatarSvg(draftAvatarModel(draft), 'front', {});
        assert.match(text, /^<svg[^>]*class="radio-avatar-svg"[^>]*data-face="front"|^<svg[^>]*data-face="front"[^>]*class="radio-avatar-svg"/);
        const groups = text.match(/<g class="[^"]*radio-avatar-(switch|analog)[ "][^>]*>/g);
        draft.elements.forEach(({ name }) => assert.equal(groups.filter((g) => new RegExp(` data-(sw|el)="${name}"`).test(g)).length, 1, name));
    });

    test('the tab is left while a control is dragged: back on its place, nothing follows', () => {
        down('SA', 200, 200);
        move(230, 200);
        drag.detach();
        assert.deepEqual([symbols.SA.translate, view.dragging], ['', false]);
    });

    test('cancelled by the system (touch, pen): back on its place, a later release does nothing', () => {
        down('SA', 200, 200);
        move(230, 200);
        handlers['pointercancel.t']();
        up(230, 200);
        assert.deepEqual([calls, symbols.SA.translate, view.dragging], [[], '', false]);
    });
});

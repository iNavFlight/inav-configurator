'use strict';

// "Edit Physical Switch Positions": drags the controls of a custom radio to where they are on the real one. Only a custom
// radio has the mode; the drawing of every other transmitter fixes the places.

import { avatarGeometry } from './radioAvatarSvg.js';
import { clamp01 } from './radioSetup/util.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// editing: template the mode was switched on for (null = off); a change of the transmitter ends the mode.
export function positionEditActive(editing, templateId) {
    return Boolean(editing) && editing === templateId;
}

export function togglePositionEdit(editing, templateId, editable) {
    if (positionEditActive(editing, templateId) || !templateId || !editable) return null;
    return templateId;
}

// From units of the SVG viewBox to units of the drawing (x 0..100)
export function drawingPoint(model, face, canvasX, canvasY) {
    const { map } = avatarGeometry(model, face);
    return { x: (canvasX - map.x(0)) / (map.x(1) - map.x(0)), y: (canvasY - map.y(0)) / (map.y(1) - map.y(0)) };
}

export const span = (model, face) => (face === 'top' ? model.drawing.top.depth : model.drawing.front.height);

// from, to: { face, x, y } in canvas units; result 0..1 on the housing. The new place is where the symbol was drawn (it
// may stand beside its true place) moved by the pointer's way, as the user sees it when letting go. Grabbed in the
// other drawing, the element goes where the pointer is.
export function dragPlace(model, name, from, to) {
    const element = model && model.elements.find((e) => e.name === name);
    if (!element || !element.place || !from || !to || !model.faces.includes(from.face) || !model.faces.includes(to.face)) return null;
    const { map, symbols } = avatarGeometry(model, from.face);
    const at = element.place.face === from.face ? symbols[name] || { x: map.x(element.place.x), y: map.y(element.place.y) } : from;
    const { x, y } = drawingPoint(model, to.face, at.x + to.x - from.x, at.y + to.y - from.y);
    if (![x, y].every(finite)) return null;
    return { face: to.face, x: clamp01(x / 100), y: clamp01(y / span(model, to.face)) };
}

export function draggable(model, name) {
    const element = model && model.positionEdit === true && model.elements.find((e) => e.name === name);
    return Boolean(element && element.movable && element.place);
}

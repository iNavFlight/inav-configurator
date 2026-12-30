'use strict';

// Moving the switches, buttons, knobs and sliders of a radio of the pilot's own on the avatar of the Modes & Radio
// Wizard, so it matches the real radio ("Edit Physical Switch Positions" between the front and the shoulder drawing).
// Pure: no DOM; the tab (tabs/auxiliary.js) keeps the mode, js/radioWizardPointerDrag.js the pointer.
//
// One button switches a mode on in which every element is dragged (and a click opens no dialog), a second click ends
// it. The place is part of the radio's definition (js/radioSetup/customRadios.js moveRadioElement(), also from its
// editor). Every other transmitter of the list is a real radio: its drawing fixes the places, it has no button.

import { avatarGeometry } from './radioAvatarSvg.js';
import { clamp01 } from './radioSetup/util.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// ---- the mode "Edit Physical Switch Positions" -------------------------------------------------------
// The tab keeps the template the mode was switched on for (null = off). It is on only while that template is shown: a
// change of the transmitter ends it, as leaving the tab does.

// Is the mode on for the template shown?
export function positionEditActive(editing, templateId) {
    return Boolean(editing) && editing === templateId;
}

// The button: switches the mode on for the template shown, or off; null = off. A template with nothing to move
// (editable false, isCustomRadio()) never switches it on.
export function togglePositionEdit(editing, templateId, editable) {
    if (positionEditActive(editing, templateId) || !templateId || !editable) return null;
    return templateId;
}

// ---- dragging ----------------------------------------------------------------------------------------

// A point of a drawn face (units of its SVG viewBox) in the units of the drawing (x 0..100, y of the face).
export function drawingPoint(model, face, canvasX, canvasY) {
    const { map } = avatarGeometry(model, face);
    return { x: (canvasX - map.x(0)) / (map.x(1) - map.x(0)), y: (canvasY - map.y(0)) / (map.y(1) - map.y(0)) };
}

export const span = (model, face) => (face === 'top' ? model.drawing.top.depth : model.drawing.front.height);

// Where a drag puts an element of the avatar model: from = { face, x, y } where it was grabbed, to = { face, x, y }
// where it was let go (canvas units of the SVG of that face). The place is where its symbol was drawn, also beside the
// place it had (js/radioAvatarLayout.js), moved by the pointer's way: what the pilot sees when he lets go. Grabbed in
// the drawing its symbol is not in, it goes where the pointer is. Returns { face, x, y } (0..1, kept on the housing) or null (no such element, no place, no face).
export function dragPlace(model, name, from, to) {
    const element = model && model.elements.find((e) => e.name === name);
    if (!element || !element.place || !from || !to || !model.faces.includes(from.face) || !model.faces.includes(to.face)) return null;
    const { map, symbols } = avatarGeometry(model, from.face);
    const at = element.place.face === from.face ? symbols[name] || { x: map.x(element.place.x), y: map.y(element.place.y) } : from;
    const { x, y } = drawingPoint(model, to.face, at.x + to.x - from.x, at.y + to.y - from.y);
    if (![x, y].every(finite)) return null;
    return { face: to.face, x: clamp01(x / 100), y: clamp01(y / span(model, to.face)) };
}

// May the element be dragged now: the model is drawn in the mode (buildAvatarModel() editPositions), the element is
// movable (buildAvatarModel()) and has a place. Trims and sticks never.
export function draggable(model, name) {
    const element = model && model.positionEdit === true && model.elements.find((e) => e.name === name);
    return Boolean(element && element.movable && element.place);
}

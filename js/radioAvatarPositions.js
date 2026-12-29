'use strict';

// Places the pilot moved on the avatar of the Modes & Radio Wizard, so it matches the real radio ("Edit Physical Switch
// Positions" between the front and the shoulder drawing; js/radioAvatar.js buildAvatarModel() draws them). Pure: no
// DOM; the tab (tabs/auxiliary.js) keeps the store and the mode, js/radioWizardPointerDrag.js the pointer.
//
// One button switches a mode on in which every movable switch, button, knob and slider is dragged (and a click opens
// no dialog), a second click ends it. A drawing shows a real radio, so its places are fixed: the button is there only
// for a radio of the pilot's own and for a row's generated template with elements the drawing has no place for
// (positionEditKind()).
//
// Store (AVATAR_POSITIONS_STORE_KEY): { [templateId]: { [element]: { face, x, y } } }
//   face, x, y  the pilot's place, 'front' or 'top' (shoulder), x / y 0..1 on that face as templates.js layout (x of the
//               housing's width, y of the front's height or the shoulder's depth); missing = the template's place.
//               A deviation from the template: Reset Positions removes it. Other keys are read over.
// Only the elements of a row's generated template that stand in the rows (js/radioSetup/rowTemplates.js rowPlaced) are
// read from it (movablePositions()); entries of other elements are read over. The places of a radio of the pilot's own
// are its elements' own (js/radioSetup/customRadios.js moveRadioElement(), also from its editor).

import { avatarGeometry } from './radioAvatarSvg.js';
import { isObject, clamp01 } from './radioSetup/util.js';

export const AVATAR_POSITIONS_STORE_KEY = 'radioWizardAvatarPositions';
const FACES = Object.freeze(['front', 'top']);

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function normalizeEntry(raw) {
    if (!isObject(raw) || !FACES.includes(raw.face) || !finite(raw.x) || !finite(raw.y)) return null;
    return { face: raw.face, x: clamp01(raw.x), y: clamp01(raw.y) };
}

// The store as it may be read: anything else (missing, garbage, an entry without a valid place) left out.
// Templates that are not registered (yet) are kept: the rows' templates are made when the tab opens.
export function normalizeAvatarPositions(stored) {
    const out = {};
    if (!isObject(stored)) return out;
    Object.entries(stored).forEach(([id, elements]) => {
        if (!isObject(elements)) return;
        const kept = {};
        Object.entries(elements).forEach(([name, raw]) => {
            const entry = normalizeEntry(raw);
            if (entry) kept[name] = entry;
        });
        if (Object.keys(kept).length) out[id] = kept;
    });
    return out;
}

// The moved places of one template ({} = none)
export function positionsOf(store, templateId) {
    return (store && templateId && isObject(store[templateId])) ? store[templateId] : {};
}

// The store with these places for the template ({} = none: the template's own again); others stay.
export function withTemplatePositions(store, templateId, elements) {
    const kept = normalizeAvatarPositions({ [templateId]: elements })[templateId];
    const out = { ...(isObject(store) ? store : {}) };
    if (kept) out[templateId] = kept;
    else delete out[templateId];
    return out;
}

// The store with the element at that place (0..1 on the face); an invalid place leaves it as it is.
export function setElementPlace(store, templateId, name, place) {
    const entry = normalizeEntry(place);
    return entry ? withTemplatePositions(store, templateId, { ...positionsOf(store, templateId), [name]: entry }) : store;
}

// ---- what may be moved -------------------------------------------------------------------------------

// What the button "Edit Physical Switch Positions" moves on a template (templates.js format):
//   'own'   a radio of the pilot's own (customRadios.js): every element, its place goes into the radio's definition
//   'rows'  a row's generated template (rowTemplates.js) with elements its drawing has no place for (rowPlaced): those
//   null    no button: a built-in template, a generated one its drawing places completely, none
export function positionEditKind(template) {
    if (!isObject(template) || template.custom !== true) return null;
    if (template.generated !== true) return 'own';
    return Array.isArray(template.rowPlaced) && template.rowPlaced.length ? 'rows' : null;
}

const rowPlacedOf = (template) => (positionEditKind(template) === 'rows' ? template.rowPlaced : []);

// The places of the store that apply to the template: those of its elements in the rows ({} for every other template)
export function movablePositions(store, template) {
    const names = rowPlacedOf(template);
    return Object.fromEntries(Object.entries(positionsOf(store, template && template.id)).filter(([name]) => names.includes(name)));
}

// The store with these places (Reset Positions: {}, a model file: its places) for the elements of the template in the
// rows; entries that are read over (other elements, see above) stay, other templates stay. A template without elements
// in the rows: the store as it is.
export function withMovablePositions(store, template, places) {
    const names = rowPlacedOf(template);
    if (!names.length) return store;
    const kept = Object.entries(positionsOf(store, template.id)).filter(([name]) => !names.includes(name));
    const taken = Object.entries(isObject(places) ? places : {}).filter(([name]) => names.includes(name));
    return withTemplatePositions(store, template.id, Object.fromEntries(kept.concat(taken)));
}

// ---- the mode "Edit Physical Switch Positions" -------------------------------------------------------
// The tab keeps the template the mode was switched on for (null = off). It is on only while that template is shown: a
// change of the transmitter ends it, as leaving the tab does.

// Is the mode on for the template shown?
export function positionEditActive(editing, templateId) {
    return Boolean(editing) && editing === templateId;
}

// The button: switches the mode on for the template shown, or off; null = off. A template with nothing to move here
// (none, positionEditKind() null) never switches it on.
export function togglePositionEdit(editing, templateId, movable) {
    if (positionEditActive(editing, templateId) || !templateId || !movable) return null;
    return templateId;
}

// ---- dragging ----------------------------------------------------------------------------------------

// A point of a drawn face (units of its SVG viewBox) in the units of the drawing (x 0..100, y of the face).
function drawingPoint(model, face, canvasX, canvasY) {
    const { map } = avatarGeometry(model, face);
    return { x: (canvasX - map.x(0)) / (map.x(1) - map.x(0)), y: (canvasY - map.y(0)) / (map.y(1) - map.y(0)) };
}

const span = (model, face) => (face === 'top' ? model.drawing.top.depth : model.drawing.front.height);

// Where a drag puts an element of the avatar model: from = { face, x, y } where it was grabbed, to = { face, x, y }
// where it was let go (canvas units of the SVG of that face). On the same face the element moves by the pointer's way,
// so a symbol drawn beside its place (js/radioAvatarLayout.js) moves its place along; let go on the other face it goes
// where the pointer is. Returns { face, x, y } (0..1, kept on the housing) or null (no such element, no place, no face).
export function dragPlace(model, name, from, to) {
    const element = model && model.elements.find((e) => e.name === name);
    if (!element || !element.place || !from || !to || !model.faces.includes(from.face) || !model.faces.includes(to.face)) return null;
    const end = drawingPoint(model, to.face, to.x, to.y);
    let x = end.x;
    let y = end.y;
    if (from.face === to.face && element.place.face === to.face) {
        const start = drawingPoint(model, from.face, from.x, from.y);
        x = element.place.x + end.x - start.x;
        y = element.place.y + end.y - start.y;
    }
    if (![x, y].every(finite)) return null;
    return { face: to.face, x: clamp01(x / 100), y: clamp01(y / span(model, to.face)) };
}

// May the element be dragged now: the model is drawn in the mode (buildAvatarModel() editPositions), the element is
// movable (buildAvatarModel()) and has a place. Trims and sticks never.
export function draggable(model, name) {
    const element = model && model.positionEdit === true && model.elements.find((e) => e.name === name);
    return Boolean(element && element.movable && element.place);
}

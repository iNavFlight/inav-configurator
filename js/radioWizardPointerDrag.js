'use strict';

// Pointer dragging on the avatar drawings of the Modes & Radio Wizard (DOM): the avatar of the panel in the mode "Edit
// Physical Switch Positions" (tabs/auxiliary.js) and the editor of a radio of the pilot's own
// (js/radioWizardRadioEditor.js). A press on an element that moves more than DRAG_START_PX is a drag, else a click.
//
// createPointerDrag({ $area, selector, ns, start, end, click }):
//   $area     the element the drawings are in
//   selector  what may be grabbed inside it
//   ns        event namespace ('.name'); the handlers of an earlier drag with it are dropped
//   start(target, event)  the grabbed element: what the drag carries, null = no drag
//   end(info, clientX, clientY)  let go after moving
//   click(info)  let go without moving (optional)
// Returns { consumeClick() (true once right after a drag: the click it ends in opens nothing), detach() }.

export const DRAG_START_PX = 4;

// Point of the page in the drawing units of an avatar face: { face, x, y }
export function svgPoint(svg, clientX, clientY) {
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const p = point.matrixTransform(svg.getScreenCTM().inverse());
    return { face: svg.getAttribute('data-face'), x: p.x, y: p.y };
}

export function createPointerDrag({ $area, selector, ns, start, end, click = null }) {
    let pointer = null;
    let swallow = false;
    $area.off(ns);
    $(document).off(ns);

    $area.on('pointerdown' + ns, selector, function (e) {
        swallow = false;
        const info = e.button === 0 ? start(this, e) : null;
        if (info === null) {
            return;
        }
        e.preventDefault();
        pointer = { info: info, x: e.clientX, y: e.clientY, moved: false };
    });
    $(document)
        .on('pointermove' + ns, function (e) {
            if (pointer && Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) > DRAG_START_PX) {
                pointer.moved = true;
                $area.css('cursor', 'grabbing');
            }
        })
        .on('pointerup' + ns, function (e) {
            const done = pointer;
            pointer = null;
            $area.css('cursor', '');
            if (!done) {
                return;
            }
            if (!done.moved) {
                if (click) click(done.info);
                return;
            }
            // The click this ends in is no click on the element; cleared after it, whether it comes or not
            swallow = true;
            setTimeout(function () { swallow = false; }, 0);
            end(done.info, e.clientX, e.clientY);
        });

    return {
        consumeClick: function () {
            const was = swallow;
            swallow = false;
            return was;
        },
        detach: function () {
            $area.off(ns);
            $(document).off(ns);
            pointer = null;
            swallow = false;
        },
    };
}

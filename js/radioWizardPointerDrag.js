'use strict';

// Dragging elements on the avatar drawings. A press that moves more than DRAG_START_PX is a drag, else a click.
// ns: event namespace ('.name'); the handlers of an earlier drag with it are dropped.
// start(target): name of the grabbed element, null = no drag. end(name, from, to): from and to are svgPoint() results.
// consumeClick(): true once right after a drag, because the click it ends in must open nothing.

const DRAG_START_PX = 4;

// Point of the page in the drawing units of an avatar face
export function svgPoint(svg, clientX, clientY) {
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const p = point.matrixTransform(svg.getScreenCTM().inverse());
    return { face: svg.getAttribute('data-face'), x: p.x, y: p.y };
}

// Found anew each time, the drawing may be drawn again during a drag.
function symbolOf($area, face, name) {
    return $area.find(`svg[data-face="${face}"]`).find('.radio-avatar-switch, .radio-avatar-analog').filter(function () {
        return ($(this).attr('data-sw') || $(this).attr('data-el')) === name;
    });
}

export function createPointerDrag({ $area, selector, ns, start, end, click = null }) {
    let pointer = null;
    let swallow = false;
    $area.off(ns);
    $(document).off(ns);

    // at null = back on its place
    const follow = function (at) {
        const { from, name } = pointer;
        const $symbol = symbolOf($area, from.face, name);
        const svg = $symbol[0]?.closest('svg');
        const to = svg && at ? svgPoint(svg, at.clientX, at.clientY) : null;
        $symbol.css('translate', to ? `${to.x - from.x}px ${to.y - from.y}px` : '');
        $(svg).closest('.radio-avatar-view').toggleClass('dragging', to !== null);
    };
    const release = function () {
        const done = pointer;
        if (done && done.moved) follow(null);
        pointer = null;
        $area.css('cursor', '');
        return done;
    };

    $area.on('pointerdown' + ns, selector, function (e) {
        swallow = false;
        const name = e.button === 0 ? start(this) : null;
        if (name === null) {
            return;
        }
        e.preventDefault();
        const from = svgPoint(this.closest('svg'), e.clientX, e.clientY);
        pointer = { name: name, from: from, x: e.clientX, y: e.clientY, moved: false };
    });
    $(document)
        .on('pointermove' + ns, function (e) {
            if (pointer && Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) > DRAG_START_PX) {
                pointer.moved = true;
                $area.css('cursor', 'grabbing');
            }
            if (pointer && pointer.moved) follow(e);
        })
        .on('pointerup' + ns, function (e) {
            const done = release();
            if (!done) {
                return;
            }
            if (!done.moved) {
                if (click) click(done.name);
                return;
            }
            // Cleared after the click this ends in, whether it comes or not
            swallow = true;
            setTimeout(function () { swallow = false; }, 0);
            const svg = document.elementFromPoint(e.clientX, e.clientY)?.closest('svg.radio-avatar-svg');
            if (svg && $area[0].contains(svg)) end(done.name, done.from, svgPoint(svg, e.clientX, e.clientY));
        })
        .on('pointercancel' + ns, release);

    return {
        consumeClick: function () {
            const was = swallow;
            swallow = false;
            return was;
        },
        detach: function () {
            $area.off(ns);
            $(document).off(ns);
            release();
            swallow = false;
        },
    };
}

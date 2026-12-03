'use strict';

/*
 * 3D view of the servo wizard page: the build as a procedural model
 * (describeBuild) in the shared vehicle viewer (js/vehicle3dViewer.js); a click
 * on a surface reports its id.
 *
 *   const viewer = createServoWizardViewer(element, { onPick: (id) => ... });
 *   if (!viewer) -> no WebGL, the page shows the 2D avatar instead
 *   viewer.show(build, { labels, marked, markColor, deflections, animate, arrows, pick })
 *   viewer.setView('default' | 'top' | 'rear')
 *   viewer.dispose()
 */

import { describeBuild } from './vehicle3dModel.js';
import { createVehicleViewer, webglAvailable } from './vehicle3dViewer.js';

function createServoWizardViewer(container, opts = {}) {
    let surfaces = {};
    const viewer = createVehicleViewer(container, {
        className: 'servo-wizard-canvas',
        // only the build's surfaces (not the airframe or a motor)
        pickable: (id) => id in surfaces,
        onPick: opts.onPick,
    });
    if (!viewer) return null;
    return {
        /* state.labels: { id: text|null } for every surface of the build (null: no label) */
        show(build, state) {
            surfaces = { ...state.labels };
            viewer.setDescription(describeBuild(build, { labels: state.labels }), JSON.stringify(build));
            viewer.show(state);
        },
        preview: (id, f) => viewer.preview(id, f),
        setDefaultDirection: (dir) => viewer.setDefaultDirection(dir),
        setView: (name) => viewer.setView(name),
        resetView: () => viewer.resetView(),
        get view() { return viewer.view; },
        dispose: () => viewer.dispose(),
    };
}

export { createServoWizardViewer, webglAvailable };

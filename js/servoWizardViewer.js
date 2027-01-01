'use strict';

/*
 * 3D view of the servo wizard page: the build as a procedural model
 * (describeBuild) in the shared vehicle viewer (js/vehicle3dViewer.js); a click
 * on a surface reports its id.
 *
 *   const viewer = createServoWizardViewer(element, { onPick: (id) => ... });
 *   if (!viewer) -> no WebGL, the page shows the 2D avatar instead
 *   viewer.show(build, { labels, marked, markColor, deflections, animate, arrows, pick, pickable })
 *   viewer.setDefaultDirection([x, y, z] | null)
 *   viewer.setView('default' | 'top' | 'rear')
 *   viewer.dispose()
 */

import { describeBuild } from './vehicle3dModel.js';
import { createVehicleViewer } from './vehicle3dViewer.js';

function createServoWizardViewer(container, opts = {}) {
    let pickable = new Set();
    const viewer = createVehicleViewer(container, {
        className: 'servo-wizard-canvas',
        // only the build's surfaces (not the airframe or a motor), or the parts the state names
        pickable: (id) => pickable.has(id),
        onPick: opts.onPick,
    });
    if (!viewer) return null;
    return {
        /*
         * state.labels: { id: text|null } for every surface of the build (null: no label);
         * state.pickable: ids a click may report, default the ids of state.labels
         */
        show(build, state) {
            pickable = new Set(state.pickable ?? Object.keys(state.labels));
            viewer.setDescription(describeBuild(build, { labels: state.labels }), JSON.stringify(build));
            viewer.show(state);
        },
        setDefaultDirection: viewer.setDefaultDirection,
        setView: viewer.setView,
        dispose: viewer.dispose,
    };
}

export { createServoWizardViewer };

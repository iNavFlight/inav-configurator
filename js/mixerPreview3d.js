'use strict';

/*
 * Mixer tab: 3D model in place of the preset image, for every preset
 * (describePreset) and for a servo wizard build (describeBuild). What to show
 * comes from js/mixerPreviewModel.js. Without WebGL nothing changes: the preset
 * image stays.
 *
 * #motor-mixer-preview-img stays in the DOM with its src, only hidden by CSS
 * (.mixerPreview.has-3d): the motor wizard copies that src (tabs/mixer.js).
 *
 *   mixerPreview3d.update($('.mixerPreview'), { preset, loadedPresetId, servoRules, motorRules, wizard, reversed })
 *   mixerPreview3d.dispose()   on tab cleanup
 */

import { describePreset, describeBuild } from './vehicle3dModel.js';
import { createVehicleViewer } from './vehicle3dViewer.js';
import { previewSource, captionKey } from './mixerPreviewModel.js';
import i18n from './localization';

// Labels in the small preview: smaller than on the wizard page (vehicle3dScene.js default 20 px)
const LABEL_PIXELS = 13;

const state = {
    viewer: null,
    noWebgl: false,
    element: null,
};

function caption(key) {
    if (!key) return '';
    const m = i18n.getMessage(key);
    return m === false ? '' : m;
}

function hide($preview) {
    $preview.removeClass('has-3d');
    $preview.find('.mixer-preview-3d-wrap').addClass('is-hidden');
}

const mixerPreview3d = {
    /* Returns true while the 3D model is shown */
    update($preview, input) {
        if (!$preview || !$preview.length) return false;
        const src = previewSource(input);
        if (!src || state.noWebgl) {
            hide($preview);
            return false;
        }
        let $wrap = $preview.find('.mixer-preview-3d-wrap');
        if (!$wrap.length) {
            $wrap = $('<div class="mixer-preview-3d-wrap"><div class="mixer-preview-3d"></div><div class="mixer-preview-3d-caption"></div></div>');
            $preview.append($wrap);
        }
        $wrap.removeClass('is-hidden');
        const element = $wrap.find('.mixer-preview-3d')[0];
        if (state.viewer && state.element !== element) mixerPreview3d.dispose();
        if (!state.viewer) {
            state.viewer = createVehicleViewer(element, { className: 'mixer-preview-3d-canvas', modelOptions: { labelPixels: LABEL_PIXELS } });
            state.element = element;
            if (!state.viewer) {
                state.noWebgl = true;
                $wrap.remove();
                hide($preview);
                return false;
            }
        }
        const description = src.kind === 'build'
            ? describeBuild(src.build, { labels: src.labels })
            : describePreset(src.preset, { servoMixer: src.servoMixer, motorMixer: src.motorMixer, reversed: src.reversed });
        state.viewer.setDescription(description, src.key);
        // build: every surface gets its label or none (describeBuild would number the rest)
        state.viewer.show({ labels: src.kind === 'build' ? src.labels : undefined });
        $wrap.find('.mixer-preview-3d-caption').text(caption(captionKey(src)));
        $preview.addClass('has-3d');
        return true;
    },

    // Frees the WebGL context (tab change); the next update() makes a new viewer
    dispose() {
        if (state.viewer) state.viewer.dispose();
        state.viewer = null;
        state.element = null;
        state.noWebgl = false;
    },
};

export default mixerPreview3d;

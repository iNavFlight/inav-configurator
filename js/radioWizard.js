'use strict';

// State of the opt-in "Modes & Radio Wizard" in the Modes tab, kept in the local store only.

import { radioById, DEFAULT_RADIO_ID } from './radioSetup/radios.js';
import { PRESETS } from './radioSetup/presets.js';
import { DEFAULT_VOICE, isVoice } from './radioSetup/voices.js';

export const RADIO_WIZARD_STORE_KEY = 'radioWizard';

// Unknown or missing fields fall back to the defaults: wizard off, X10 row, English voice (false: none). Any row of
// the dropdown is kept, also one without a template, and a radio of the pilot's own while it is registered
// (js/radioSetup/customRadios.js).
export function normalizeWizardState(stored) {
    const state = (stored && typeof stored === 'object') ? stored : {};
    const knownTransmitter = typeof state.transmitter === 'string' && radioById(state.transmitter) !== null;
    return {
        enabled: state.enabled === true,
        transmitter: knownTransmitter ? state.transmitter : DEFAULT_RADIO_ID,
        voice: state.voice === false || isVoice(state.voice) ? state.voice : DEFAULT_VOICE,
    };
}

// Which model the wizard builds: the Custom model the pilot assigns on the avatar (one channel per
// switch) or a channel-saving preset (js/radioSetup/presets.js PRESETS). The choice decides the
// mode ranges of the flight controller and the radio file alike, so FC and radio always get the same
// model. Own store key, default the Custom model ('assignment'). Saved Custom models and which of them is shown:
// js/radioWizardCustom.js.
export const RADIO_WIZARD_MODEL_STORE_KEY = 'radioWizardModel';
export const RADIO_WIZARD_MODEL_ASSIGNMENT = 'assignment';
export const RADIO_WIZARD_MODELS = Object.freeze([RADIO_WIZARD_MODEL_ASSIGNMENT, ...PRESETS]);

export function normalizeWizardModel(stored) {
    return RADIO_WIZARD_MODELS.includes(stored) ? stored : RADIO_WIZARD_MODEL_ASSIGNMENT;
}

// Preset key of a model choice, or null for the Custom model.
export function wizardModelPreset(model) {
    const normalized = normalizeWizardModel(model);
    return normalized === RADIO_WIZARD_MODEL_ASSIGNMENT ? null : normalized;
}

// Fold-out parts while the wizard is on, each shown by its own toggle and remembered under its own store
// key (the state above keeps its shape): the switch table and the tab's own list of modes. Everything
// starts folded.
export const RADIO_WIZARD_EXPANDED_STORE_KEY = 'radioWizardExpanded';
export const RADIO_WIZARD_EXPANDABLE = Object.freeze(['assignment', 'modes']);

// Only an explicit true unfolds a part; unknown keys are dropped.
export function normalizeWizardExpanded(stored) {
    const state = (stored && typeof stored === 'object') ? stored : {};
    const out = {};
    RADIO_WIZARD_EXPANDABLE.forEach(function (key) {
        out[key] = state[key] === true;
    });
    return out;
}

// The tab's own list of modes with its Save bar, "Hide unused modes" and the Acro display: always there
// without the wizard, with it only while unfolded, so nobody saves sliders out of sight.
export function modeListShown(enabled, expanded) {
    return !enabled || expanded.modes === true;
}

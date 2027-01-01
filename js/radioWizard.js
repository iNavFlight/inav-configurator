'use strict';

// State of the opt-in "Modes & Radio Wizard" in the Modes tab, kept in the local store only

import { radioById, DEFAULT_RADIO_ID } from './radioSetup/radios.js';
import { PRESETS } from './radioSetup/presets.js';
import { DEFAULT_VOICE, isVoice } from './radioSetup/voices.js';

export const RADIO_WIZARD_STORE_KEY = 'radioWizard';

// voice: false = none
export function normalizeWizardState(stored) {
    const state = (stored && typeof stored === 'object') ? stored : {};
    const knownTransmitter = typeof state.transmitter === 'string' && radioById(state.transmitter) !== null;
    return {
        enabled: state.enabled === true,
        transmitter: knownTransmitter ? state.transmitter : DEFAULT_RADIO_ID,
        voice: state.voice === false || isVoice(state.voice) ? state.voice : DEFAULT_VOICE,
    };
}

// The Custom model (one channel per switch) or a channel-saving preset. The choice decides the mode ranges of the FC and
// the radio file alike, so both always get the same model.
export const RADIO_WIZARD_MODEL_STORE_KEY = 'radioWizardModel';
export const RADIO_WIZARD_MODEL_ASSIGNMENT = 'assignment';
export const RADIO_WIZARD_MODELS = Object.freeze([RADIO_WIZARD_MODEL_ASSIGNMENT, ...PRESETS]);

export function normalizeWizardModel(stored) {
    return RADIO_WIZARD_MODELS.includes(stored) ? stored : RADIO_WIZARD_MODEL_ASSIGNMENT;
}

// null for the Custom model
export function wizardModelPreset(model) {
    const normalized = normalizeWizardModel(model);
    return normalized === RADIO_WIZARD_MODEL_ASSIGNMENT ? null : normalized;
}

// Fold-out parts while the wizard is on: the switch table and the tab's own list of modes
export const RADIO_WIZARD_EXPANDED_STORE_KEY = 'radioWizardExpanded';
export const RADIO_WIZARD_EXPANDABLE = Object.freeze(['assignment', 'modes']);

export function normalizeWizardExpanded(stored) {
    const state = (stored && typeof stored === 'object') ? stored : {};
    const out = {};
    RADIO_WIZARD_EXPANDABLE.forEach(function (key) {
        out[key] = state[key] === true;
    });
    return out;
}

// With the wizard on, the tab's Save bar shows only together with its list, so nobody saves sliders out of sight.
export function modeListShown(enabled, expanded) {
    return !enabled || expanded.modes === true;
}

/**
 * The cells a stage of js/radioSetup/profiles.js fills, as overrides of a Custom model: { sw: { pos: value } }.
 * Read straight from the profile data, so tests of foldStage() and the loader do not compute their expected
 * values with the code under test. No stage of the profiles touches a core cell (radio-setup-core tests).
 */
import { PROFILES } from '../../js/radioSetup/profiles.js';

export function stageCells(templateId, stage) {
    const out = {};
    Object.entries(PROFILES[templateId].stages[stage]).forEach(([sw, cells]) => cells.forEach((value, pos) => {
        if (value === null) return;
        out[sw] = out[sw] || {};
        out[sw][pos] = Array.isArray(value) ? value.slice() : value;
    }));
    return out;
}

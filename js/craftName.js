'use strict';

/*
 * Craft name, set in the first-start dialog (js/defaults_dialog.js) and shown in the
 * header. The radio wizard uses it as the model name on the radio, so it keeps to what
 * both ends can show:
 *   - INAV: setting "name", up to MAX_NAME_LENGTH = 16 (inav fc/config.h:30), OSD font
 *     upper case only (tabs/osd.js upper-cases the craft name field)
 *   - EdgeTX color radios: model name up to 15 characters (x10 yaml, see
 *     js/radioSetup/edgetxModel.js of the radio wizard); letters, digits, space, _ . + # -
 * Black-and-white radios (GX12, Pocket) show the first 10 characters.
 */

const CRAFT_NAME_MAX = 15;
const CRAFT_NAME_RADIO_SHORT = 10;
const CRAFT_NAME_CHARS = /[A-Z0-9 _.+#-]/;

// What the user typed -> what goes to the FC: upper case, allowed characters only,
// no leading spaces, at most CRAFT_NAME_MAX characters
function cleanCraftName(raw) {
    const upper = String(raw === undefined || raw === null ? '' : raw).toUpperCase();
    let out = '';
    for (const c of upper) {
        if (CRAFT_NAME_CHARS.test(c)) out += c;
    }
    return out.replace(/^ +/, '').slice(0, CRAFT_NAME_MAX);
}

// A name the dialog accepts: at least one character that is not a space, nothing to clean
function isValidCraftName(name) {
    return typeof name === 'string' && name.trim().length > 0 && cleanCraftName(name) === name;
}

// For the header and the radio: the name without trailing spaces
function craftNameForDisplay(name) {
    const text = String(name || '');
    let end = text.length;
    while (end > 0 && text[end - 1] === ' ') end--;
    return text.slice(0, end);
}

// MSP_SET_NAME payload: one byte per character (the name is plain ASCII after cleanCraftName)
function craftNamePayload(name) {
    return Array.from(String(name || ''), (c) => c.codePointAt(0));
}

export { CRAFT_NAME_MAX, CRAFT_NAME_RADIO_SHORT, cleanCraftName, isValidCraftName, craftNameForDisplay, craftNamePayload };

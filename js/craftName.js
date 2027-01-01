'use strict';

/*
 * Craft name, set in the first-start dialog (js/defaults_dialog.js) and shown in the
 * header. The radio wizard uses it as the model name on the radio, so it keeps to what
 * both ends can show:
 *   - INAV: setting "name", up to MAX_NAME_LENGTH = 16 (inav fc/config.h:30), OSD font
 *     upper case only (tabs/osd.js upper-cases the craft name field)
 *   - EdgeTX color radios: model name up to 15 characters (x10 yaml); letters, digits,
 *     space, _ . + # -
 */

const CRAFT_NAME_MAX = 15;

// What the user typed -> what goes to the FC
function cleanCraftName(raw) {
    return (raw ?? '').toUpperCase().replace(/[^A-Z0-9 _.+#-]/g, '').trimStart().slice(0, CRAFT_NAME_MAX);
}

// For the header and the radio; the FC's name is undefined until it was read
const craftNameForDisplay = (name) => (name ?? '').trimEnd();

// MSP_SET_NAME payload: one byte per character (the name is plain ASCII after cleanCraftName)
const craftNamePayload = (name) => Array.from(name, (c) => c.codePointAt(0));

export { cleanCraftName, craftNameForDisplay, craftNamePayload };

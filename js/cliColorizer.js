'use strict';

/**
 * Turns one line of CLI output into HTML for the CLI window.
 * Every line the CLI tab prints goes through formatLine(); when the colorizer
 * is disabled the line is handed back untouched.
 */

// Echoes come back in the order the commands were sent; a longer queue means stale entries.
const MAX_EXPECTED_ECHOES = 8;

const ERROR_PREFIX = '### ERROR: ';

const COMMANDS = new Set([
    'adjrange', 'assert', 'aux', 'batch', 'beeper', 'bind_msp_rx', 'bind_rx', 'bootlog', 'color', 'mode_color',
    'cli_delay', 'defaults', 'dfu', 'diff', 'dronecan', 'dump', 'eleres_bind', 'exit', 'feature', 'blackbox',
    'flash_erase', 'flash_info', 'flash_read', 'flash_write', 'fwapproach', 'get', 'geozone', 'gpspassthrough',
    'gpssats', 'help', 'led', 'piniopwm', 'map', 'memory', 'mmix', 'motor', 'esc_calibrate', 'smartbattery', 'msc',
    'play_sound', 'control_profile', 'mixer_profile', 'battery_profile', 'resource', 'rxrange', 'safehome', 'save',
    'serial', 'serialpad', 'serialpassthrough', 'servo', 'logic', 'gvar', 'pid', 'osd_custom_elements', 'set', 'smix',
    'sd_info', 'showdebug', 'status', 'tasks', 'temp_sensor', 'version', 'wp', 'osd_layout', 'timer_output_mode',
]);

// Commands whose dump lines list flags as "NAME" (on) or "-NAME" (off).
const FLAG_COMMANDS = new Set(['feature', 'beeper', 'blackbox']);

const ARMING_FLAGS_PREFIX = 'Arming disabled flags:';
const NO_ARMING_FLAGS_PATTERN = /^(0x0+)?$/;

const WARNING_PATTERNS = [
    /^PLEASE FIX ERRORS/,
    /^REMOVE THE PROPELLER/,
    /^Propeller off\?/,
    /unsaved changes lost/,
    /Storage not present or failed/,
    /^Startup failed/,
];

const HIGHLIGHT_PATTERN = /^(Task list|Saving|Rebooting|Resetting to defaults|Entering CLI Mode|Leaving CLI mode|Restarting in DFU mode|restarting in mass storage mode)\b/;

const HELP_PATTERN = /^([a-z_0-9]+)( - )(.*)$/;
const ASSIGNMENT_PATTERN = /^(\s*[A-Za-z_][\w.]*\s*)(=)(.*)$/;
const KEY_VALUE_PATTERN = /^(\s*[A-Za-z][\w /()[\]%.-]*?:)(\s.*|)$/;

const TABLE_NUMBER_PATTERN = /^-?\d+(?:\.\d+)?%?$/;
const TABLE_INDEX_PATTERN = /^(\s*\d+ -)(.*)$/;
const MIN_TABLE_COLUMNS = 2;

const TOKEN_CLASSES = ['bad', 'warn', 'off', 'good', 'value'];

const TOKEN_PATTERN = new RegExp([
    String.raw`(?<bad>\b(?:FAILING|UNAVAILABLE|CRITICAL|NOT PRESENT|Unhealthy|invalid)\b)`,
    String.raw`(?<warn>\bWARNING\b)`,
    String.raw`(?<off>\b(?:NONE|OFF|Disabled|none|not used|not detected|not enabled|unavailable)\b)`,
    String.raw`(?<good>\b(?:OK|ON|Enabled|Healthy|valid)\b)`,
    // A number is a value only right after ':' or '='; "ADC 1" or "0 times" stay plain.
    String.raw`(?<lead>:\s+|=\s*)(?<value>-?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)(?:[kM]?Hz|HZ|mAh|mA|mV|ms|us|dBHz|[VAS%])?(?![\w.]|[-:/]\d))`,
].join('|'), 'g');

const STATUS_VALUE_CLASSES = {
    ON: 'good',
    OFF: 'off',
    NONE: 'off',
};

const CliColorizer = {
    enabled: true,
    expectedEchoes: [],
};

CliColorizer.setEnabled = function (enable) {
    this.enabled = !!enable;
};

/**
 * Registers a command sent to the FC so its echo ("# command") is told apart
 * from the "# comment" lines of dump/diff output, which look the same.
 */
CliColorizer.expectEcho = function (command) {
    const trimmed = command.trim();
    if (!trimmed) {
        return;
    }
    this.expectedEchoes.push(trimmed);
    if (this.expectedEchoes.length > MAX_EXPECTED_ECHOES) {
        this.expectedEchoes.shift();
    }
};

CliColorizer.reset = function () {
    this.expectedEchoes = [];
};

function escapeHtml(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// The CLI tab stores '<' and '>' in its line buffer as "&lt" / "&gt".
function decodeBufferEntities(text) {
    return text.replaceAll('&lt', '<').replaceAll('&gt', '>');
}

function span(cssClass, text) {
    return `<span class="cli-${cssClass}">${escapeHtml(text)}</span>`;
}

// Colorizes text from `start` on; what precedes it still counts as context for the patterns.
function colorizeTokens(text, start = 0) {
    let html = '';
    let lastIndex = start;
    for (const match of text.matchAll(TOKEN_PATTERN)) {
        const cssClass = TOKEN_CLASSES.find(name => match.groups[name] !== undefined);
        const token = match.groups[cssClass];
        const tokenIndex = match.index + match[0].length - token.length;
        if (tokenIndex < lastIndex) {
            continue;
        }
        html += escapeHtml(text.slice(lastIndex, tokenIndex)) + span(cssClass, token);
        lastIndex = tokenIndex + token.length;
    }
    return html + escapeHtml(text.slice(lastIndex));
}

// Wraps every whitespace-separated word; the whitespace itself needs no escaping.
function colorizeWords(text, cssClassOf) {
    return text.replace(/\S+/g, word => span(cssClassOf(word), word));
}

function colorizeValue(text) {
    const value = text.trimStart();
    if (!value) {
        return text;
    }
    return text.slice(0, text.length - value.length) + span(STATUS_VALUE_CLASSES[value] ?? 'value', value);
}

function colorizeAssignment(text) {
    const match = text.match(ASSIGNMENT_PATTERN);
    if (!match) {
        return null;
    }
    return escapeHtml(match[1]) + span('dim', match[2]) + colorizeValue(match[3]);
}

// A label followed by nothing but numeric columns, e.g. the rows of "tasks".
function colorizeTableRow(text) {
    const words = [...text.matchAll(/\S+/g)];
    let firstColumn = words.length;
    while (firstColumn > 1 && TABLE_NUMBER_PATTERN.test(words[firstColumn - 1][0])) {
        firstColumn--;
    }
    if (words.length - firstColumn < MIN_TABLE_COLUMNS) {
        return null;
    }
    const lastLabelWord = words[firstColumn - 1];
    const labelEnd = lastLabelWord.index + lastLabelWord[0].length;
    const labelText = text.slice(0, labelEnd);
    const index = labelText.match(TABLE_INDEX_PATTERN);
    const label = index ? span('dim', index[1]) + span('key', index[2]) : span('key', labelText);
    return label + colorizeWords(text.slice(labelEnd), () => 'value');
}

function colorizeCommand(text) {
    const keywordEnd = text.search(/\s|$/);
    const keyword = text.slice(0, keywordEnd);
    const rest = text.slice(keywordEnd);
    if (FLAG_COMMANDS.has(keyword)) {
        return span('keyword', keyword) + colorizeWords(rest, flag => flag.startsWith('-') ? 'bad' : 'good');
    }
    return span('keyword', keyword) + (colorizeAssignment(rest) ?? colorizeWords(rest, () => 'value'));
}

function takeExpectedEcho(text) {
    if (!text.startsWith('# ') || text.slice(2).trim() !== CliColorizer.expectedEchoes[0]) {
        return false;
    }
    CliColorizer.expectedEchoes.shift();
    return true;
}

function isWarning(text) {
    if (text.startsWith(ARMING_FLAGS_PREFIX)) {
        return !NO_ARMING_FLAGS_PATTERN.test(text.slice(ARMING_FLAGS_PREFIX.length).trim());
    }
    return WARNING_PATTERNS.some(pattern => pattern.test(text));
}

function colorizeLine(text) {
    if (text.startsWith(ERROR_PREFIX)) {
        return span('error', text);
    }
    if (takeExpectedEcho(text)) {
        return span('prompt', '#') + span('echo', text.slice(1));
    }
    if (text.startsWith('#')) {
        return span('comment', text);
    }
    if (isWarning(text)) {
        return span('warn', text);
    }
    if (HIGHLIGHT_PATTERN.test(text)) {
        return span('highlight', text);
    }

    const help = text.match(HELP_PATTERN);
    if (help && COMMANDS.has(help[1])) {
        return span('keyword', help[1]) + span('dim', help[2]) + escapeHtml(help[3]);
    }
    if (COMMANDS.has(text.split(/\s/, 1)[0])) {
        return colorizeCommand(text);
    }

    const assignment = colorizeAssignment(text);
    if (assignment !== null) {
        return assignment;
    }
    const keyValue = text.match(KEY_VALUE_PATTERN);
    if (keyValue) {
        return span('key', keyValue[1]) + colorizeTokens(text, keyValue[1].length);
    }
    return colorizeTableRow(text) ?? colorizeTokens(text);
}

/**
 * @param {string} text - one line from the CLI tab's line buffer, without the line break
 * @returns {string} HTML for that line
 */
CliColorizer.formatLine = function (text) {
    if (!this.enabled) {
        return text;
    }
    return colorizeLine(decodeBufferEntities(text));
};

export default CliColorizer;

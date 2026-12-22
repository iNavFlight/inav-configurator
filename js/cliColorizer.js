'use strict';

/**
 * Turns one line of CLI output into HTML for the CLI window.
 * Every line the CLI tab prints goes through formatLine(); when the colorizer
 * is disabled the line is handed back untouched.
 */

const MAX_EXPECTED_ECHOES = 64;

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

const WARNING_PATTERNS = [
    /^Arming disabled flags:(?!\s*(0x0+)?\s*$)/,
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

// A label followed by nothing but numeric columns, e.g. the rows of "tasks".
const TABLE_ROW_PATTERN = /^(.*?\S)((?:\s+-?\d+(?:\.\d+)?%?){2,})\s*$/;
const TABLE_INDEX_PATTERN = /^(\s*\d+ -)(.*)$/;

const TOKEN_PATTERN = new RegExp([
    '(?<bad>\\b(?:FAILING|UNAVAILABLE|CRITICAL|NOT PRESENT|Unhealthy|invalid)\\b)',
    '(?<warn>\\bWARNING\\b)',
    '(?<off>\\b(?:NONE|OFF|Disabled|none|not used|not detected|not enabled|unavailable)\\b)',
    '(?<good>\\b(?:OK|ON|Enabled|Healthy|valid)\\b)',
    // A number is a value only right after ':' or '='; "ADC 1" or "0 times" stay plain.
    '(?<value>(?<=:\\s+|=\\s*)-?(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?)(?:[kM]?Hz|HZ|mAh|mA|mV|ms|us|dBHz|[VAS%])?(?![\\w.]|[-:/]\\d))',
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
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// The CLI tab stores '<' and '>' in its line buffer as "&lt" / "&gt".
function decodeBufferEntities(text) {
    return text.replace(/&lt/g, '<').replace(/&gt/g, '>');
}

function span(cssClass, text) {
    return `<span class="cli-${cssClass}">${escapeHtml(text)}</span>`;
}

// Colorizes text from `start` on; what precedes it still counts as context for the patterns.
function colorizeTokens(text, start = 0) {
    let html = '';
    let lastIndex = start;
    for (const match of text.matchAll(TOKEN_PATTERN)) {
        if (match.index < start) {
            continue;
        }
        const cssClass = Object.keys(match.groups).find(name => match.groups[name] !== undefined);
        html += escapeHtml(text.slice(lastIndex, match.index)) + span(cssClass, match[0]);
        lastIndex = match.index + match[0].length;
    }
    return html + escapeHtml(text.slice(lastIndex));
}

// Wraps every whitespace-separated word; the whitespace itself needs no escaping.
function colorizeWords(text, cssClassOf) {
    return text.replace(/\S+/g, word => span(cssClassOf(word), word));
}

function colorizeValue(text) {
    return text.replace(/\S.*$/, value => span(STATUS_VALUE_CLASSES[value] ?? 'value', value));
}

function colorizeAssignment(text) {
    const match = text.match(ASSIGNMENT_PATTERN);
    if (!match) {
        return null;
    }
    return escapeHtml(match[1]) + span('dim', match[2]) + colorizeValue(match[3]);
}

function colorizeTableRow(text) {
    const match = text.match(TABLE_ROW_PATTERN);
    if (!match) {
        return null;
    }
    const index = match[1].match(TABLE_INDEX_PATTERN);
    const label = index ? span('dim', index[1]) + span('key', index[2]) : span('key', match[1]);
    return label + colorizeWords(match[2], () => 'value');
}

function colorizeCommand(text) {
    const [, keyword, rest] = text.match(/^(\S+)(.*)$/);
    if (FLAG_COMMANDS.has(keyword)) {
        return span('keyword', keyword) + colorizeWords(rest, flag => flag.startsWith('-') ? 'bad' : 'good');
    }
    return span('keyword', keyword) + (colorizeAssignment(rest) ?? colorizeWords(rest, () => 'value'));
}

function takeExpectedEcho(text) {
    if (!text.startsWith('# ')) {
        return false;
    }
    const index = CliColorizer.expectedEchoes.indexOf(text.slice(2).trim());
    if (index === -1) {
        return false;
    }
    CliColorizer.expectedEchoes.splice(0, index + 1);
    return true;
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
    if (WARNING_PATTERNS.some(pattern => pattern.test(text))) {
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

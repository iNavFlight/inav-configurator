'use strict';

// Reads EdgeTX YAML files from a radio's SD card (model files, radio.yml) into plain data. Pure: no DOM,
// no file system, no imports (the main process uses modelNameFromHead as well).
//
// The files are foreign data: size, depth and line count are limited, keys go into Maps, and anything
// that is not in the layout EdgeTX or its Companion writes makes the whole file unreadable. EdgeTX
// itself skips what it does not know; a reader that guesses could call a wrong model right.
//
// Layout, EdgeTX v2.12.5 radio/src/storage/yaml/...: "key: value" or "key:" with deeper lines below
// (yaml_parser.cpp parse(), :84-304), list elements "-" on a line of their own (yaml_tree_walker.cpp:645)
// or in front of the first key (yaml_parser.cpp:119-139), strings in double quotes with \\, \", \b \t \n
// \f \r and \xHH (yaml_parser.cpp:217-272).

export const EDGETX_FILE_MAX = 512 * 1024;
// What EdgeTX writes: line end and one level of indentation (yaml_tree_walker.cpp:202, 610, 655)
export const EOL = '\r\n';
export const INDENT = '   ';
const MAX_LINES = 40000;
const MAX_DEPTH = 16;

export class UnreadableYaml extends Error {}

function fail(line, what) {
    throw new UnreadableYaml(`line ${line}: ${what}`);
}

const ESCAPES = Object.freeze({ b: '\b', t: '\t', n: '\n', f: '\f', r: '\r' });

function parseValue(raw, line) {
    if (!raw.startsWith('"')) return raw;        // blanks at the end belong to the value, "SA " is no switch to the radio
    const m = /^"((?:[^"\\]|\\.)*)"\s*$/.exec(raw);
    if (!m) fail(line, 'unfinished string');
    return m[1].replace(/\\(x[0-9A-Fa-f]{2}|.)/g, (_, e) => (e.length === 3 ? String.fromCharCode(parseInt(e.slice(1), 16)) : ESCAPES[e] || e));
}

// Lines -> tokens { line, indent, dash } or { line, indent, key, value (undefined = block below) }.
function tokenize(text) {
    const tokens = [];
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    if (lines.length > MAX_LINES) fail(MAX_LINES, 'too many lines');
    lines.forEach((raw, i) => {
        const line = i + 1;
        // eslint-disable-next-line no-control-regex
        if (/[\u0000-\u001f]/.test(raw)) fail(line, 'control character');
        if (raw.trim() === '') return;
        let indent = /^ */.exec(raw)[0].length;
        let rest = raw.slice(indent);
        if (/^-(\s|$)/.test(rest)) {
            tokens.push({ line, indent, dash: true });
            const after = rest.slice(1);
            if (after.trim() === '') return;
            indent += 1 + after.length - after.trimStart().length;
            rest = after.trimStart();
        }
        const m = /^(?:"([^"\\]*)"|([^\s":#-][^":]*)):(?: +(.*)| *)$/.exec(rest);
        if (!m) fail(line, 'no "key: value"');
        const value = m[3] === undefined || m[3].trim() === '' ? undefined : parseValue(m[3], line);
        tokens.push({ line, indent, key: m[1] === undefined ? m[2].trimEnd() : m[1], value });
    });
    return tokens;
}

// Text -> Map (key -> string, Map or array). Throws UnreadableYaml.
export function parseEdgetxYaml(text) {
    if (typeof text !== 'string' || text.length > EDGETX_FILE_MAX) throw new UnreadableYaml('no text or too large');
    const tokens = tokenize(text);
    if (!tokens.length) throw new UnreadableYaml('empty file');
    let at = 0;

    const block = (indent, depth) => {
        const first = tokens[at];
        if (depth > MAX_DEPTH) fail(first.line, 'nested too deep');
        const list = Boolean(first.dash);
        const out = list ? [] : new Map();
        while (at < tokens.length && tokens[at].indent >= indent) {
            const t = tokens[at];
            if (t.indent !== indent || Boolean(t.dash) !== list) fail(t.line, 'unexpected indentation');
            at++;
            const child = at < tokens.length && tokens[at].indent > indent;
            if (list) {
                out.push(child ? block(tokens[at].indent, depth + 1) : new Map());
            } else {
                if (out.has(t.key)) fail(t.line, `"${t.key}" twice`);
                if (child && t.value !== undefined) fail(t.line, 'value and block');
                out.set(t.key, child ? block(tokens[at].indent, depth + 1) : t.value ?? '');
            }
        }
        return out;
    };

    if (tokens[0].indent !== 0 || tokens[0].dash) fail(tokens[0].line, 'no mapping');
    return block(0, 0);
}

// header.name from the beginning of a model file (header is written first, yaml_datastructs_x10.cpp:896-898),
// null when it is not there. Only for showing: the model itself is read by parseEdgetxYaml.
export function modelNameFromHead(text) {
    let inHeader = false;
    for (const raw of String(text).split(/\r\n|\n|\r/)) {
        if (/^\S/.test(raw)) {
            if (inHeader) return null;
            inHeader = /^header: *$/.test(raw);
        } else if (inHeader) {
            const m = /^ +name: +(.+)$/.exec(raw);
            if (!m) continue;
            try {
                // eslint-disable-next-line no-control-regex
                return parseValue(m[1], 0).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) || null;
            } catch {
                return null;
            }
        }
    }
    return null;
}

// ---- typed access --------------------------------------------------------------------------------

export const isMap = (node) => node instanceof Map;

// String attribute; missing = fallback (EdgeTX zeroes the model before reading, sdcard_yaml.cpp:343).
export function text(node, key, fallback) {
    const v = isMap(node) ? node.get(key) : undefined;
    if (v === undefined || v === '') return fallback;
    return typeof v === 'string' ? v : null;
}

// Whole number, missing = 0; null when it is anything else.
export function int(node, key) {
    const v = text(node, key, '0');
    return v !== null && /^-?\d{1,9}$/.test(v) ? Number(v) : null;
}

// Elements of an index-keyed block ("0:", "5:"): Map index -> element; null when a key is no index.
export function indexed(root, key) {
    const node = root.get(key);
    const out = new Map();
    if (node === undefined || node === '') return out;
    if (!isMap(node)) return null;
    for (const [k, v] of node) {
        if (!/^\d{1,3}$/.test(k) || out.has(Number(k))) return null;
        out.set(Number(k), v);
    }
    return out;
}

// Elements of a "-" list; null when it is none.
export function listed(root, key) {
    const node = root.get(key);
    if (node === undefined || node === '') return [];
    return Array.isArray(node) ? node : null;
}

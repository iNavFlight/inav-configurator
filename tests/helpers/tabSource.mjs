// Functions of tabs/auxiliary.js as they are in the file, for tests that run them with stand-ins for jQuery and the rest
// of the tab.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';

const tab = readFileSync(new URL('../../tabs/auxiliary.js', import.meta.url), 'utf8');

// Source text of the top-level function `name` of the tab (plain or async)
export function tabSource(name) {
    return tabBlock(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'));
}

// The first part of the tab that pattern matches
export function tabBlock(pattern) {
    const found = pattern.exec(tab);
    assert.ok(found, String(pattern));
    return found[0];
}

// Runs the source texts parts with the names of scope as their globals; returns the expression result over them
export function evaluate(parts, scope, result) {
    return compileFunction(`${parts.join('\n')}\nreturn ${result};`, Object.keys(scope))(...Object.values(scope));
}

// A stand-in for what a test does not look at: every property, call and result of it is itself
const anything = new Proxy(() => {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => '' : anything), apply: () => anything });

// Like evaluate(), with `anything` for the names scope lacks; assignments to outer names end up in scope
export function evaluateLoose(parts, scope, result) {
    const names = new Proxy(scope, {
        has: (_, name) => typeof name === 'string' && (name in scope || !(name in globalThis)),
        get: (_, name) => (name in scope ? scope[name] : typeof name === 'symbol' ? undefined : anything),
    });
    return compileFunction(`with (names) {\n${parts.join('\n')}\nreturn ${result};\n}`, ['names'])(names);
}

// A $ for evaluateLoose() that keeps the handlers set with .on() as "<selector> <event>[ <inner selector>]"; $(element) is the element
export function recordHandlers() {
    const handlers = {};
    const $ = (what) => {
        if (typeof what !== 'string') return what;
        const el = new Proxy(() => {}, { get: (_, name) => (name === 'on' ? (event, ...rest) => {
            handlers[[what, event, ...rest.slice(0, -1)].join(' ')] = rest.at(-1);
            return el;
        } : name === '0' ? undefined : () => el) });
        return el;
    };
    return { $, handlers };
}

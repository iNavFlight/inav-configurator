import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { EMPTY_LOGIC_CONDITION } from '../../js/servoWizardGenerator.js';

export const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
export const copy = (x) => JSON.parse(JSON.stringify(x));

// The logic conditions of an FC without any
export const emptyLcs = (n = 64) => Array.from({ length: n }, () => ({ ...EMPTY_LOGIC_CONDITION }));

// Piece of a source from start to the end of end
export function slice(source, start, end = '\n}') {
    const from = source.indexOf(start);
    assert.ok(from >= 0, start);
    return source.slice(from, source.indexOf(end, from) + end.length);
}

const nameOf = (start) => start.match(/(?:function|const) (\w+)/)[1];

// Function of a page, cut out of its source: the modules need the whole application
export function cut(source, start, env, end) {
    return compileFunction(`${slice(source, start, end)}; return ${nameOf(start)};`, Object.keys(env))(...Object.values(env));
}

// A page function cut out of its source; every name the env does not give is a stub that throws
// when it is used, so only what the code under test really touches has to be given
export function cutLoose(source, start, env, end) {
    const stub = (k) => () => { throw new Error(`not in the test env: ${String(k)}`); };
    const scope = new Proxy(env, {
        has: (target, k) => k in target || !(k in globalThis),
        get: (target, k) => (k in target ? target[k] : k === Symbol.unscopables ? undefined : stub(k)),
    });
    return compileFunction(`with (scope) { ${slice(source, start, end)}; return ${nameOf(start)}; }`, ['scope'])(scope);
}

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// Function of a page, cut out of its source: the modules need the whole application
export function cut(source, start, env, end = '\n}') {
    const from = source.indexOf(start);
    assert.ok(from >= 0, start);
    const name = start.match(/(?:function|const) (\w+)/)[1];
    return new Function(...Object.keys(env), `${source.slice(from, source.indexOf(end, from) + end.length)}; return ${name};`)(...Object.values(env));
}

// A page function cut out of its source; every name the env does not give is a stub that throws
// when it is used, so only what the code under test really touches has to be given
export function cutLoose(source, start, env, end = '\n}') {
    const from = source.indexOf(start);
    assert.ok(from >= 0, start);
    const name = start.match(/(?:function|const) (\w+)/)[1];
    const stub = (k) => () => { throw new Error(`not in the test env: ${String(k)}`); };
    const scope = new Proxy(env, {
        has: (target, k) => k in target || !(k in globalThis),
        get: (target, k) => (k in target ? target[k] : k === Symbol.unscopables ? undefined : stub(k)),
    });
    return new Function('scope', `with (scope) { ${source.slice(from, source.indexOf(end, from) + end.length)}; return ${name}; }`)(scope);
}

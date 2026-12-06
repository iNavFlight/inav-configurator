#!/usr/bin/env node
// Every compile error says where it is: the message gives the editor line, and result.diagnostics
// gives the line for the editor to mark.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';

function fail(code) {
    const result = new Transpiler().transpile(code);
    assert.ok(!result.success, 'expected a compile error');
    return result;
}

function lines(result) {
    return result.diagnostics.map(d => d.line);
}

describe('code generation errors give their line', () => {
    for (const [name, code, line] of [
        ['a top-level assignment', 'inav.gvar[0] = 1;\n\ninav.override.throttle = inav.override.vtx.power;', 3],
        ['an assignment in an if body', 'inav.gvar[0] = 1;\nif (inav.rc[1].high) {\n  inav.gvar[1] = 2;\n  inav.gvar[2] = inav.override.throttle;\n}', 4],
        ['an assignment in an else body', 'if (inav.rc[1].high) {\n  inav.gvar[1] = 2;\n} else {\n  inav.gvar[2] = inav.gvar[1] ** 2;\n}', 4],
        ['an assignment in an edge body', 'inav.gvar[0] = 1;\nedge(() => inav.rc[9].high, 0, () => {\n  inav.gvar[1] = 2;\n  inav.gvar[2] = -inav.gvar[1];\n});', 4],
        ['an if condition', 'inav.gvar[0] = 1;\nif (inav.gvar[0] ** 2 > 3) {\n  inav.gvar[1] = 2;\n}', 2],
        ['a let used later', 'let x = inav.gvar[1] ** 2;\ninav.gvar[0] = 1;\ninav.gvar[2] = x;', 1],
    ]) {
        test(name, () => {
            const result = fail(code);
            assert.deepEqual(lines(result), [line], result.error);
            assert.match(result.error, new RegExp(`\\(line ${line}\\)`));
        });
    }

    test('each of several errors gives its own line', () => {
        const result = fail('inav.gvar[0] = inav.gvar[1] ** 2;\ninav.gvar[1] = 1;\ninav.gvar[2] = inav.gvar[1] ** 3;');
        assert.deepEqual(lines(result), [1, 3]);
    });

    test('lines match the editor when the code has its own import', () => {
        const result = fail("import * as inav from 'inav';\ninav.gvar[0] = 1;\ninav.gvar[2] = inav.gvar[1] ** 2;");
        assert.deepEqual(lines(result), [3]);
        assert.match(result.error, /\(line 3\)/);
    });

    test('a diagnostic spans the statement', () => {
        const result = fail('inav.gvar[0] = 1;\nif (inav.rc[1].high) {\n  inav.gvar[2] = inav.override.throttle;\n}');
        assert.deepEqual(result.diagnostics.map(({ line, column, endLine, endColumn }) => ({ line, column, endLine, endColumn })),
            [{ line: 3, column: 3, endLine: 3, endColumn: 41 }]);
    });
});

describe('other errors give their line too', () => {
    test('a semantic error', () => {
        assert.deepEqual(lines(fail('inav.gvar[0] = 1;\ninav.gvar[2] = inav.foo.bar;')), [2]);
    });

    test('a syntax error, with its column', () => {
        const result = fail('inav.gvar[0] = 1;\ninav.gvar[1] = ;');
        assert.deepEqual(result.diagnostics.map(({ line, column }) => ({ line, column })), [{ line: 2, column: 16 }]);
        assert.doesNotMatch(result.error, /\(4:15\)/, 'the message gives the line as the editor numbers it');
    });
});

describe('an unsupported value names the code it could not compile', () => {
    test('an assignment used as a value', () => {
        assert.match(fail('inav.gvar[1] = (inav.gvar[0] = 3) + 1;').error, /inav\.gvar\[0\] = 3/);
    });

    test('a negation used as a number', () => {
        assert.match(fail('inav.gvar[1] = !inav.gvar[0] + 1;').error, /!inav\.gvar\[0\]/);
    });

    for (const code of ['inav.gvar[1] = inav.rc[!1].value;', 'inav.gvar[1] = inav.gvar[!inav.gvar[0]];', 'inav.gvar[!inav.gvar[0]] = 1;']) {
        test(`an unsupported index is not shown as an internal object: ${code}`, () => {
            assert.doesNotMatch(fail(code).error, /object Object/);
        });
    }
});

describe('error reporting', () => {
    test('a bad condition of an if with an else is reported once', () => {
        const result = fail('if (inav.gvar[0] ** 2 > 3) {\n  inav.gvar[1] = 2;\n} else {\n  inav.gvar[1] = 3;\n}');
        assert.deepEqual(lines(result), [1], result.error);
    });

    test('two unknown calls in one statement are each marked', () => {
        const result = fail('inav.gvar[0] = Foo.a(1) + Bar.b(2);');
        assert.deepEqual(result.diagnostics.map(({ column, endColumn }) => ({ column, endColumn })),
            [{ column: 16, endColumn: 24 }, { column: 27, endColumn: 35 }], result.error);
    });
});

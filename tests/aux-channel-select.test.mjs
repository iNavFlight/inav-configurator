import { test } from 'node:test';
import assert from 'node:assert/strict';

import { selectAuxChannel } from '../js/auxChannelSelect.js';

// No DOM in this repo's tests: stand in for the two browser pieces used.
globalThis.Option = class {
    constructor(text, value) {
        this.text = text;
        this.value = String(value);
    }
};

function makeSelect(channelCount) {
    const options = Array.from({ length: channelCount }, (_, i) => new Option('CH ' + (i + 5), i));
    return {
        options,
        value: '',
        add(option) {
            options.push(option);
        },
    };
}

test('a listed channel is selected without adding options', () => {
    const select = makeSelect(4);
    selectAuxChannel(select, 2);
    assert.equal(select.value, '2');
    assert.equal(select.options.length, 4);
});

test('a channel beyond what the receiver reports is kept', () => {
    const select = makeSelect(4);
    selectAuxChannel(select, 7);
    assert.equal(select.value, '7');
    assert.equal(select.options.at(-1).text, 'CH 12');
});

test('a stored channel is kept with no receiver', () => {
    const select = makeSelect(0);
    selectAuxChannel(select, 3);
    assert.equal(select.value, '3');
    assert.equal(select.options.length, 1);
});

test('a stored 255 is kept and labelled as unassigned', () => {
    const select = makeSelect(4);
    selectAuxChannel(select, 255, 'Unassigned (255)');
    assert.equal(select.value, '255');
    assert.equal(select.options.at(-1).text, 'Unassigned (255)');
});

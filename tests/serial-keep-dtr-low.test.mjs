import assert from 'node:assert/strict';
import test from 'node:test';

import { keepDtrLow } from '../js/main/serial_dtr.js';

const ports = [
    { path: 'COM3', vendorId: '0483' },   // STM32 VCP
    { path: 'COM5', vendorId: '10C4' },   // CP210x, as SerialPort.list() reports it on Windows
    { path: 'COM7', vendorId: '1a86' },   // CH340
    { path: 'COM9' },                     // no USB vendor (Bluetooth, legacy port)
];

test('USB-UART bridges keep DTR low, other ports do not', () => {
    assert.equal(keepDtrLow(ports, 'COM5'), true);
    assert.equal(keepDtrLow(ports, 'COM7'), true);
    assert.equal(keepDtrLow(ports, 'COM3'), false);
    assert.equal(keepDtrLow(ports, 'COM9'), false);
});

test('a COM name typed in another case still matches its port', () => {
    assert.equal(keepDtrLow(ports, 'com5'), true);
});

test('a port missing from the list keeps the default DTR', () => {
    assert.equal(keepDtrLow(ports, 'COM12'), false);
    assert.equal(keepDtrLow([], 'COM5'), false);
});

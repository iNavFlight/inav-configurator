#!/usr/bin/env node
/**
 * Build the servo wizard starts with (startBuild, js/servoWizardGenerator.js): the
 * mixer preset picked in the mixer tab sets the airframe, a saved build that already
 * gives this preset stays as it is, equipment (gear, gimbal, free channels, channels)
 * is kept, and the drive is kept only if it fits the preset.
 *
 * Expected values are written by hand from js/model.js: every wizard preset drives one
 * aileron or elevon servo per wing and no flap servo; 8/35 one motor, 27/36 two motors
 * (flying wing), 14/28/29/30 one motor, 26/34/37 two motors (airplane); 29 has a single
 * aileron servo; 35/36 a rudder, 30/37 none.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startBuild, presetAirframe, presetFor, normalizeBuild } from '../js/servoWizardGenerator.js';

// preset id -> [tail, drive, singleAileron], by hand from js/model.js
const AIRFRAMES = {
    8: ['none', 'pusher', false],
    27: ['none', 'twin', false],
    35: ['wingRudder', 'pusher', false],
    36: ['wingRudder', 'twin', false],
    14: ['conventional', 'nose', false],
    26: ['conventional', 'twin', false],
    28: ['vtail', 'nose', false],
    34: ['vtail', 'twin', false],
    29: ['vtail', 'nose', true],
    30: ['noRudder', 'nose', false],
    37: ['noRudder', 'twin', false],
};

// The glider of the W4 SITL run: 2+2 ailerons, flaps, butterfly, V-tail, motor mast,
// plus equipment the preset says nothing about
const GLIDER = normalizeBuild({
    ailerons: 2, flaps: 1, butterfly: true, spoilers: 'center', tail: 'vtail', drive: 'mast',
    gear: true, gimbal: { axes: 2, source: 'rc' }, free: [{ name: 'Licht' }], channels: { gear: 9 },
});

describe('startBuild: preset sets the airframe', () => {
    for (const [id, [tail, drive, single]] of Object.entries(AIRFRAMES)) {
        test(`preset ${id} without a saved build`, () => {
            const b = startBuild(null, +id);
            assert.equal(b.tail, tail);
            assert.equal(b.drive, drive);
            assert.equal(b.singleAileron, single);
            assert.equal(b.ailerons, 1, 'one aileron / elevon servo per wing');
            assert.equal(b.flaps, 0, 'no flap servo');
            assert.equal(presetFor(b), +id, 'the start build gives the picked preset back');
        });
    }

    test('preset id as string (dropdown value) works too', () => {
        assert.equal(startBuild(null, '35').tail, 'wingRudder');
    });
});

describe('startBuild: saved build against the picked preset', () => {
    test('saved glider gives preset 28 (V-tail): picking 28 keeps every detail', () => {
        assert.equal(presetFor(GLIDER), 28);
        assert.deepEqual(startBuild(GLIDER, 28), GLIDER);
    });

    test('saved glider, preset 35 picked: flying wing with rudder, equipment kept', () => {
        const b = startBuild(GLIDER, 35);
        assert.equal(b.tail, 'wingRudder');
        assert.equal(b.ailerons, 1);
        assert.equal(b.flaps, 0);
        assert.equal(b.spoilers, 'none', 'airframe details of the glider are not carried over');
        assert.equal(b.drive, 'pusher', 'no motor mast on a flying wing: it pushes');
        assert.equal(b.gear, true);
        assert.deepEqual(b.gimbal, { axes: 2, source: 'rc' });
        assert.deepEqual(b.free.map((f) => f.name), ['Licht']);
        assert.equal(b.channels.gear, 9);
        assert.equal(presetFor(b), 35);
    });

    test('saved glider, preset 14 picked: the mast fits a one-motor airplane', () => {
        assert.equal(startBuild(GLIDER, 14).drive, 'mast');
    });

    test('twin tractor on a twin preset stays, on a one-motor preset it goes', () => {
        const tractor = normalizeBuild({ tail: 'conventional', drive: 'twinTractor' });
        assert.equal(presetFor(tractor), 26);
        assert.equal(startBuild(tractor, 34).drive, 'twinTractor');
        assert.equal(startBuild(tractor, 36).drive, 'twinTractor');
        assert.equal(startBuild(tractor, 14).drive, 'nose');
    });

    test('saved glider, preset 36 picked: the mast does not fit two motors', () => {
        const b = startBuild(GLIDER, 36);
        assert.equal(b.drive, 'twin');
        assert.equal(presetFor(b), 36);
    });

    test('nose motor does not go onto a flying wing', () => {
        const plane = normalizeBuild({ tail: 'conventional', drive: 'nose' });
        assert.equal(startBuild(plane, 8).drive, 'pusher');
        assert.equal(startBuild(plane, 35).drive, 'pusher');
    });

    test('twin plane, preset 14 picked: back to one nose motor', () => {
        const twin = normalizeBuild({ tail: 'conventional', drive: 'twin' });
        assert.equal(startBuild(twin, 14).drive, 'nose');
    });

    test('glider without motor stays without motor on a one-motor preset', () => {
        const glider = normalizeBuild({ ...GLIDER, drive: 'none' });
        assert.equal(startBuild(glider, 14).drive, 'none');
    });
});

describe('startBuild: presets without an airframe leave the build alone', () => {
    for (const id of [-1, 24, 3, 1, undefined, NaN]) {
        test(`preset ${id}`, () => {
            assert.equal(presetAirframe(id), null);
            assert.deepEqual(startBuild(GLIDER, id), GLIDER);
            assert.deepEqual(startBuild(null, id), normalizeBuild({}));
        });
    }
});

describe('startBuild: the saved build comes back', () => {
    const wing = startBuild(GLIDER, 35);

    test('look at preset 35, back to 28: the saved glider, not a bare V-tail', () => {
        assert.deepEqual(startBuild(wing, 28, GLIDER), GLIDER);
    });

    test('the current build wins over the saved one when both give the preset', () => {
        const edited = normalizeBuild({ ...GLIDER, ailerons: 3 });
        assert.deepEqual(startBuild(edited, 28, GLIDER), edited);
    });

    test('saved build of another preset does not come back', () => {
        const b = startBuild(wing, 14, GLIDER);
        assert.equal(b.tail, 'conventional');
        assert.equal(b.ailerons, 1);
    });
});

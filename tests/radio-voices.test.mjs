#!/usr/bin/env node
/**
 * Voices of the Modes & Radio Wizard (js/radioSetup/voices.js): every bundled voice has a file for every announcement, in the
 * format all EdgeTX radios play, and the announcements of a model and the language of a radio are found.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { VOICES, DEFAULT_VOICE, modelSounds, soundLanguage } from '../js/radioSetup/voices.js';
import { SOUND_FILES, ACRO_SOUND, generatePresetModel } from '../js/radioSetup/presets.js';
import { TEMPLATES } from '../js/radioSetup/templates.js';

const FOLDER = new URL('../resources/radio_voices/', import.meta.url);
const BUNDLED = VOICES.map(({ id }) => id).filter((id) => existsSync(new URL(id, FOLDER)));
const SOUNDS = [...Object.values(SOUND_FILES), ACRO_SOUND];

test('every bundled voice has exactly the announcements of the wizard, names EdgeTX can store', () => {
    assert.ok(BUNDLED.includes(DEFAULT_VOICE));
    BUNDLED.forEach((id) => {
        assert.deepEqual(readdirSync(new URL(`${id}/`, FOLDER)).sort(), SOUNDS.map((sound) => `${id}${sound}.wav`).sort(), id);
        SOUNDS.forEach((sound) => assert.match(`${id}${sound}`, /^[a-z0-9]{3,8}$/));
    });
});

test('files: PCM, 16 bit, mono, 16 kHz', () => {
    BUNDLED.forEach((id) => SOUNDS.forEach((sound) => {
        const wav = readFileSync(new URL(`${id}/${id}${sound}.wav`, FOLDER));
        const at = wav.indexOf('fmt ') + 8;
        assert.deepEqual([wav.readUInt16LE(at), wav.readUInt16LE(at + 2), wav.readUInt32LE(at + 4), wav.readUInt16LE(at + 14)], [1, 1, 16000, 16], `${id}${sound}`);
    }));
});

test('the announcements of a generated model are found, none without a voice', () => {
    const model = (voice) => generatePresetModel({ template: TEMPLATES.horus, preset: 'maidenTuning', voice }).yaml;
    const sounds = modelSounds(model('es'));
    assert.ok(sounds.some(({ voice, file }) => voice === 'es' && file === 'esmanmod.wav'));
    assert.equal(new Set(sounds.map(({ file }) => file)).size, sounds.length);
    assert.deepEqual(modelSounds(model(false)), []);
});

test('language of the radio, English when radio.yml names none', () => {
    assert.equal(soundLanguage('board: x10\r\nttsLanguage: "de"\r\n'), 'de');
    assert.equal(soundLanguage('board: x10\r\n'), 'en');
    assert.equal(soundLanguage('ttsLanguage: "../x"\r\n'), 'en');
});

/**
 * Reading models from the radio's SD card for the comparison: models() and readModel() of
 * js/main/radioSd.js on a card in a temp folder. Both only read.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as realFs from 'node:fs/promises';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync, symlinkSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRadioSd } from '../js/main/radioSd.js';

const MODEL = 'header:\r\n   name: "One"\r\nmixData:\r\n -\r\n   destCh: 0\r\n';
let base;
let card;
let hash;
const file = (...parts) => path.join(card, ...parts);

// Every call that changes a file fails the test.
const readOnly = Object.fromEntries(['writeFile', 'rename', 'unlink', 'mkdir'].map((name) => [name, () => assert.fail(`${name} called`)]));
const sd = (patch = {}) => createRadioSd({ fs: { ...realFs, ...readOnly, ...patch }, platform: 'linux', getBackupRoot: () => path.join(base, 'backups'), run: () => assert.fail('command') });
const read = (name, api = sd(), expectedRadioHash = hash) => api.readModel(card, { file: name, expectedRadioHash });

beforeEach(async () => {
    base = mkdtempSync(path.join(tmpdir(), 'inav-radio-models-'));
    card = path.join(base, 'card');
    mkdirSync(file('RADIO'), { recursive: true });
    mkdirSync(file('MODELS', 'UNUSED'), { recursive: true });
    writeFileSync(file('RADIO', 'radio.yml'), 'board: x10\n');
    writeFileSync(file('MODELS', 'model1.yml'), MODEL);
    writeFileSync(file('MODELS', 'labels.yml'), 'labels:\n');
    writeFileSync(file('MODELS', 'UNUSED', 'model9.yml'), MODEL);
    writeFileSync(path.join(base, 'secret.yml'), 'header:\n   name: "Secret"\n');
    hash = (await sd().inspect(card)).radioHash;
});

afterEach(() => {
    rmSync(base, { recursive: true, force: true }); // test's own temp folder
});

describe('models', () => {
    test('model files with their names, nothing else', async () => {
        writeFileSync(file('MODELS', 'model02.yml'), 'header:\n   name: "<b>Two</b>"\n');
        writeFileSync(file('MODELS', 'model3.yml'), Buffer.alloc(9000, 0));
        symlinkSync(path.join(base, 'secret.yml'), file('MODELS', 'model4.yml'));
        const list = await sd().models(card, { expectedRadioHash: hash });
        assert.deepEqual(list.models, [{ file: 'model02.yml', name: '<b>Two</b>' }, { file: 'model1.yml', name: 'One' }, { file: 'model3.yml', name: null }]);
    });
    test('another card, no card, no hash', async () => {
        assert.equal((await sd().models(card, {})).code, 'CARD_CHANGED');
        writeFileSync(file('RADIO', 'radio.yml'), 'board: tx16s\n');
        assert.equal((await sd().models(card, { expectedRadioHash: hash })).code, 'CARD_CHANGED');
        renameSync(card, card + '-gone');
        assert.equal((await sd().models(card, { expectedRadioHash: hash })).code, 'NOT_FOUND');
        assert.equal((await sd().models('card', { expectedRadioHash: hash })).code, 'NOT_ABSOLUTE');
        assert.equal((await sd().models(base, { expectedRadioHash: hash })).code, 'NOT_EDGETX');
    });
});

describe('readModel', () => {
    test('the text of the file; the card stays as it is', async () => {
        const before = readdirSync(file('MODELS')).join();
        const result = await read('model1.yml');
        assert.deepEqual([result.ok, result.file, result.text], [true, 'model1.yml', MODEL]);
        assert.equal(readdirSync(file('MODELS')).join(), before);
        assert.equal(readFileSync(file('MODELS', 'model1.yml'), 'utf8'), MODEL);
    });
    test('names outside MODELS/model<digits>.yml are refused before anything is opened', async () => {
        const api = sd({ open: () => assert.fail('opened'), readdir: () => assert.fail('listed') });
        for (const name of ['../secret.yml', '../MODELS/model1.yml', 'UNUSED/model9.yml', '/etc/passwd', 'labels.yml', 'model1.yml/', 'model1.yml\u0000', 'model.yml', '', null, ['model1.yml'], undefined]) {
            assert.equal((await read(name, api)).code, 'BAD_TARGET', String(name));
        }
    });
    test('a link is not followed, also when it takes the place of the listed file', async () => {
        symlinkSync(path.join(base, 'secret.yml'), file('MODELS', 'model4.yml'));
        assert.equal((await read('model4.yml')).code, 'MODEL_GONE');
        const swapped = sd({
            open: (p, flags) => {
                rmSync(p);
                symlinkSync(path.join(base, 'secret.yml'), p);
                return realFs.open(p, flags);
            },
        });
        const result = await read('model1.yml', swapped);
        assert.equal(result.ok, false);
        assert.equal(result.text, undefined);
    });
    test('MODELS itself a link: no card', async () => {
        renameSync(file('MODELS'), path.join(base, 'elsewhere'));
        symlinkSync(path.join(base, 'elsewhere'), file('MODELS'));
        assert.equal((await read('model1.yml')).code, 'NOT_EDGETX');
    });
    test('file gone, card pulled or swapped between list and read', async () => {
        assert.equal((await read('model7.yml')).code, 'MODEL_GONE');
        const during = (act) => sd({ open: async (p, flags) => { const fh = await realFs.open(p, flags); act(); return fh; } });
        assert.equal((await read('model1.yml', during(() => writeFileSync(file('RADIO', 'radio.yml'), 'board: tx16s\n')))).code, 'CARD_CHANGED');
        writeFileSync(file('RADIO', 'radio.yml'), 'board: x10\n');
        assert.equal((await read('model1.yml', during(() => renameSync(card, card + '-gone')))).code, 'CARD_GONE');
    });
    test('size limit, whatever stat says', async () => {
        writeFileSync(file('MODELS', 'model5.yml'), Buffer.alloc(512 * 1024, 32));
        assert.equal((await read('model5.yml')).ok, true);
        writeFileSync(file('MODELS', 'model5.yml'), Buffer.alloc(512 * 1024 + 1, 32));
        assert.equal((await read('model5.yml')).code, 'MODEL_TOO_LARGE');
    });
});

test('main process and preload offer exactly these two reading channels', () => {
    const source = (name) => readFileSync(new URL(`../js/main/${name}`, import.meta.url), 'utf8');
    ['radioSdModels', 'radioSdReadModel'].forEach((channel) => {
        assert.equal(source('main.js').split(`ipcMain.handle('${channel}'`).length, 2);
        assert.equal(source('preload.js').split(`ipcRenderer.invoke('${channel}', root, options)`).length, 2);
    });
});

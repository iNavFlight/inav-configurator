#!/usr/bin/env node
/**
 * Backup and restore read the CLI while its output arrives in pieces of any size.
 * The prompt is '# ', and so is the start of every section heading of 'diff all' and
 * the end of the greeting. None of those may be taken for the end of the answer.
 *
 * js/backup_restore.js pulls in the app state, so its source is run against stubs.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../js/backup_restore.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '')
    .replace(/^export default .*$/m, '');

const GREETING = "\r\nEntering CLI Mode, type 'exit' to return, or 'help'\r\n\r\n# ";
const SETTINGS = '\r\n# version\r\n# INAV/MATEKF405 10.0.0 Dec  8 2026 / 12:00:00 (401e0087)\r\n\r\n'
    + '# Outputs [servo]\r\nservo 1 1000 2000 1480 90\r\n\r\n# master\r\nset name = A\r\n\r\n# save configuration\r\nsave\r\n';
// F3 boards up to INAV 5 (CLI_MINIMAL_VERBOSITY)
const F3_SETTINGS = '# INAV/SPRACINGF3 2.6.1 Jan  1 2021 / 12:00:00 (1234abcd)\r\n# GCC-9.3.1\r\ndefaults noreboot\r\n'
    + 'servo 1 1000 2000 1480 90\r\nset name = A\r\n';

/** A board that answers 'diff all' with `settings`. Its CLI output arrives in pieces of the given size. */
function setup(pieceSize, settings = SETTINGS, writeError = null) {
    const files = [];
    const headers = [];
    const logged = [];
    const commands = [];
    const listeners = new Set();
    const pieces = [];
    let inCli = false;
    let running = false;

    function output(text) {
        for (let i = 0; i < text.length; i += pieceSize) {
            pieces.push(text.slice(i, i + pieceSize));
        }
        if (!running) {
            running = true;
            setImmediate(deliver);
        }
    }
    function deliver() {
        const piece = pieces.shift();
        if (piece === undefined) {
            running = false;
            return;
        }
        const data = new TextEncoder().encode(piece).buffer;
        [...listeners].forEach(listener => listener({ data }));
        setImmediate(deliver);
    }

    const connection = {
        addOnReceiveCallback: listener => listeners.add(listener),
        removeOnReceiveCallback: listener => listeners.delete(listener),
        send(buffer, callback) {
            const text = new TextDecoder().decode(buffer);
            if (!inCli) {
                inCli = true;
                output(GREETING);
            } else {
                const command = text.trim();
                commands.push(command);
                const answer = command === 'diff all' ? settings : command === 'bad' ? '### ERROR: Unknown command\r\n' : '';
                output(`${command}\r\n${answer}\r\n# `);
            }
            callback?.();
        },
    };
    const window = { electronAPI: {
        getBackupDir: async () => '',
        listBackups: async () => [],
        showSaveDialog: async () => ({ filePath: 'backup.txt' }),
        writeFile: async (path, content) => {
            if (writeError) return writeError;
            headers.push(content.slice(0, content.indexOf('\n#\n')));
            files.push(content.slice(content.indexOf('\n#\n') + 3).trimEnd());
        },
    } };
    // As after the start of the app: there is no CONFIG before the first connect
    const FC = { CONFIG: null, resetState() { this.CONFIG = {}; } };
    const BackupRestore = new Function('CONFIGURATOR', 'FC', 'GUI', 'i18n', 'window', 'console', `${source}; return BackupRestore;`)(
        { connection }, FC, { log: message => logged.push(message) }, { getMessage: key => key }, window, { log() {}, warn() {}, error() {} });
    return { BackupRestore, connection, files, headers, logged, commands, output };
}

const PIECE_SIZES = Array.from({ length: 80 }, (_, i) => i + 1).concat(1000);

/** The backup before flashing, returns whether the flasher was told that it failed. The flasher goes on at the word CLI and has sent '####', so the rest of that is still to come. */
async function autoBackup({ BackupRestore, connection, output }) {
    connection.send(new ArrayBuffer(0));
    output('###\r\n\r\n# ');
    let failed = false;
    await new Promise(flash => BackupRestore.createOnCliReadyHandler(null, done => { failed = true; done(); })(connection, flash));
    return failed;
}

for (const [board, settings, version] of [['a board', SETTINGS, '10.0.0'], ['an F3 board', F3_SETTINGS, '2.6.1']]) {
    test(`the automatic backup of ${board} holds all settings`, async () => {
        for (const size of PIECE_SIZES) {
            const env = setup(size, settings);
            assert.equal(await autoBackup(env), false, `pieces of ${size}`);
            assert.deepEqual(env.files, [settings.trimEnd()], `pieces of ${size}`);
            assert.match(env.headers[0], new RegExp(`^# Version: ${version}$`, 'm'));
            assert.deepEqual(env.logged, []);
        }
    });

    test(`the backup of ${board} to a file holds all settings`, async () => {
        for (const size of PIECE_SIZES) {
            const { BackupRestore, files, headers } = setup(size, settings);
            BackupRestore._exitCli = async () => {};
            await BackupRestore.performBackupToFile();
            assert.deepEqual(files, [settings.trimEnd()], `pieces of ${size}`);
            assert.match(headers[0], new RegExp(`^# Version: ${version}$`, 'm')); // a restore to a newer version needs it
        }
    });
}

test('an incomplete answer is not saved, and the flasher is told', async (t) => {
    const env = setup(1000, SETTINGS.slice(0, SETTINGS.indexOf('master')));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const finished = autoBackup(env);
    for (let i = 0; i < 20; i++) {
        await new Promise(setImmediate);
    }
    t.mock.timers.tick(15000);
    assert.equal(await finished, true);
    assert.deepEqual(env.files, []);
    assert.deepEqual(env.logged, ['backupRestoreBackupFailed']);
});

test('the flasher is told when the file cannot be written', async () => {
    const env = setup(1000, SETTINGS, 'ENOSPC');
    assert.equal(await autoBackup(env), true);
    assert.deepEqual(env.logged, ['backupRestoreBackupFailed']);
});

test("an error ends the answer to 'diff all'", async () => {
    for (const size of PIECE_SIZES) {
        const { BackupRestore } = setup(size, '### ERROR: Unknown command\r\n');
        await BackupRestore._enterCli();
        assert.match(await BackupRestore._sendCommand('diff all'), /### ERROR: Unknown command\r\n\r\n# $/, `pieces of ${size}`);
    }
});

test('a restore assigns every answer to its own line', async () => {
    for (const size of PIECE_SIZES) {
        const { BackupRestore, commands } = setup(size);
        const { errors } = await BackupRestore.performRestore('set name = A\nbad\nset name = B\nbad\n');
        assert.deepEqual(commands, ['set name = A', 'bad', 'set name = B', 'bad']);
        assert.deepEqual(errors, ['Line 2: bad → ### ERROR: Unknown command', 'Line 4: bad → ### ERROR: Unknown command'], `pieces of ${size}`);
    }
});

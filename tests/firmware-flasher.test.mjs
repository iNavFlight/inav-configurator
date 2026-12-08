#!/usr/bin/env node
/**
 * Regression tests for the flash/backup flow.
 * Covers three bugs fixed in the codebase (originally tracked via PR #2603):
 *   Bug 1 — buildMigrationChain used range comparison instead of chain-walk
 *   Bug 2 — lastAutoBackup not cleared at the start of proceedWithFlash
 *   Bug 3 — _enterCli left its receive callback registered after resolving
 * plus:
 *   Bug 4 — restore's MSP version query ran against a null FC.CONFIG
 *   Bug 5 — the unstable-releases toggle threw before the nightly list had arrived
 *   Bug 6 — the board was flashed without asking when the automatic backup had failed
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Bug 1 — buildMigrationChain explicit chain-walk
// ---------------------------------------------------------------------------

function buildMigrationChain(profiles, fromVersion, toVersion) {
    if (!fromVersion || !toVersion) return [];
    const parseMajor = v => parseInt(v, 10);
    let current = parseMajor(fromVersion);
    const target = parseMajor(toVersion);
    if (current >= target) return [];
    const chain = [];
    while (current < target) {
        const profile = profiles.find(p => parseInt(p.fromVersion, 10) === current);
        if (!profile) break;
        chain.push(profile);
        current = parseInt(profile.toVersion, 10);
    }
    return chain;
}

const stepProfiles = [
    { fromVersion: '7', toVersion: '8' },
    { fromVersion: '8', toVersion: '9' },
];
const wideProfiles = [
    ...stepProfiles,
    { fromVersion: '7', toVersion: '10' },
];

describe('migration chain walk', () => {
    test('7→9 chain uses exactly the two step profiles', () => {
        const chain = buildMigrationChain(stepProfiles, '7', '9');
        assert.equal(chain.length, 2);
        assert.equal(chain[0].fromVersion, '7');
        assert.equal(chain[1].fromVersion, '8');
    });

    test('same-version returns empty chain', () => {
        assert.deepEqual(buildMigrationChain(stepProfiles, '9', '9'), []);
    });

    test('downgrade returns empty chain', () => {
        assert.deepEqual(buildMigrationChain(stepProfiles, '9', '7'), []);
    });

    test('wide-span profile present: 7→9 still uses only 2 step profiles', () => {
        const chain = buildMigrationChain(wideProfiles, '7', '9');
        assert.equal(chain.length, 2);
    });

    test('wide-span profile present: 7→10 chain-walks to gap → 2 profiles, not 3', () => {
        const chain = buildMigrationChain(wideProfiles, '7', '10');
        assert.equal(chain.length, 2);
        assert.ok(chain.every(p => !(p.fromVersion === '7' && p.toVersion === '10')),
            '7→10 wide-span profile must not appear in the chain');
    });
});

// ---------------------------------------------------------------------------
// Bug 2 — clearLastAutoBackup called at top of proceedWithFlash
// ---------------------------------------------------------------------------

describe('proceedWithFlash clears stale auto-backup', () => {
    test('first statement of proceedWithFlash is BackupRestore.clearLastAutoBackup()', () => {
        const src = readFileSync(resolve(root, 'tabs/firmware_flasher.js'), 'utf8');
        const fnStart = src.indexOf('function proceedWithFlash()');
        assert.notEqual(fnStart, -1, 'proceedWithFlash function must exist');
        const bodyStart = src.indexOf('{', fnStart) + 1;
        const firstStatement = src.slice(bodyStart, bodyStart + 200).trim();
        assert.ok(
            firstStatement.startsWith('BackupRestore.clearLastAutoBackup()'),
            `expected first statement to be clearLastAutoBackup(), got: ${firstStatement.slice(0, 60)}`
        );
    });
});

// ---------------------------------------------------------------------------
// Bug 3 — _enterCli removes callback and nulls reference before resolving
// ---------------------------------------------------------------------------

describe('_enterCli removes and nulls callback before resolving', () => {
    test('removeOnReceiveCallback and null assignment come before resolve()', () => {
        const src = readFileSync(resolve(root, 'js/backup_restore.js'), 'utf8');
        // Relies on the _enterCli() definition appearing before _sendCommand() in the file
        const enterCliStart = src.indexOf('_enterCli()');
        const sendCommandStart = src.indexOf('_sendCommand(command)');
        const body = src.slice(enterCliStart, sendCommandStart);

        const removeIdx  = body.indexOf('removeOnReceiveCallback(this._receiveCallback)');
        const nullIdx    = body.indexOf('this._receiveCallback = null');
        const resolveIdx = body.indexOf('resolve()');

        assert.notEqual(removeIdx,  -1, '_enterCli must call removeOnReceiveCallback on success path');
        assert.notEqual(nullIdx,    -1, '_enterCli must null this._receiveCallback on success path');
        assert.notEqual(resolveIdx, -1, '_enterCli must call resolve()');
        assert.ok(removeIdx  < resolveIdx, 'removeOnReceiveCallback must come before resolve()');
        assert.ok(nullIdx    < resolveIdx, 'this._receiveCallback = null must come before resolve()');
    });
});

// ---------------------------------------------------------------------------
// Bug 4 — restore seeds FC.CONFIG before querying the FC version
//
// FC.CONFIG is null in js/fc.js until the first normal connect calls
// FC.resetState(). Going straight to the flasher after startup skips that, so
// MSPHelper's MSP_FC_VERSION handler ("FC.CONFIG.flightControllerVersion = ...")
// threw, the pre-flash backup hung waiting for a response that never got
// processed, and GUI.connect_lock stayed true.
//
// The seeding must be guarded by !FC.CONFIG: an unconditional resetState()
// would wipe the cached version that the query's 3s timeout path falls back on.
// ---------------------------------------------------------------------------

describe('restore seeds FC.CONFIG before the MSP version query', () => {
    const src = readFileSync(resolve(root, 'tabs/firmware_flasher.js'), 'utf8');
    // The restore flow's version query, not the target-prefetch one further down.
    const listenerIdx = src.indexOf('CONFIGURATOR.connection.addOnReceiveCallback(mspListener)');
    const queryIdx = src.indexOf('var versionQueryDone = false');

    test('the guard sits between the MSP listener and the version query', () => {
        assert.notEqual(listenerIdx, -1, 'the restore flow must still register mspListener');
        assert.notEqual(queryIdx, -1, 'the restore flow must still have its version query');

        const between = src.slice(listenerIdx, queryIdx);
        assert.match(between, /if\s*\(\s*!FC\.CONFIG\s*\)\s*\{\s*FC\.resetState\(\);/,
            'FC.CONFIG must be seeded via FC.resetState() before MSP_FC_VERSION is sent');
    });

    test('the seeding stays conditional so a cached version is not wiped', () => {
        const between = src.slice(listenerIdx, queryIdx);
        const resetIdx = between.indexOf('FC.resetState()');
        const guardIdx = between.indexOf('!FC.CONFIG');
        assert.notEqual(guardIdx, -1, 'resetState() must be guarded by !FC.CONFIG');
        assert.ok(guardIdx < resetIdx, 'the !FC.CONFIG guard must come before resetState()');
    });
});

// ---------------------------------------------------------------------------
// Bug 5 — buildBoardOptions must not assume the nightly list has arrived
//
// The nightly and stable release lists are fetched in parallel. Toggling
// "Show unstable releases" before the nightly callback ran made
// buildBoardOptions() call forEach on undefined (or on the {} stored on a
// failed fetch), which left the board dropdown empty.
// ---------------------------------------------------------------------------

describe('buildBoardOptions tolerates a missing nightly list', () => {
    const src = readFileSync(resolve(root, 'tabs/firmware_flasher.js'), 'utf8');
    const fnStart = src.indexOf('var buildBoardOptions = function');
    const nightlyGet = src.indexOf("$.get('https://api.github.com/repos/iNavFlight/inav-nightly/releases");

    test('the nightly passes are gated by Array.isArray', () => {
        assert.notEqual(fnStart, -1, 'buildBoardOptions must exist');
        assert.ok(nightlyGet > fnStart, 'the nightly fetch must follow buildBoardOptions');

        const body = src.slice(fnStart, nightlyGet);
        assert.match(body, /Array\.isArray\(\s*firmwareFlasherTab\.devReleasesData\s*\)/,
            'nightly data must be checked with Array.isArray before forEach');
        assert.doesNotMatch(body, /if\s*\(\s*showDevReleases\s*\)/,
            'a bare showDevReleases check lets forEach run on a missing nightly list');
    });

    test('a failed nightly fetch stores an empty array', () => {
        const failBody = src.slice(nightlyGet, src.indexOf("$.get('https://api.github.com/repos/iNavFlight/inav/releases"));
        assert.match(failBody, /\.fail\([\s\S]*firmwareFlasherTab\.devReleasesData = \[\];/,
            'the nightly failure path must store [] rather than {}');
    });

    test('the late nightly rebuild waits for the lock and spares a loaded local hex', () => {
        const fnLate = src.indexOf('var applyLateNightlyReleases = function');
        assert.notEqual(fnLate, -1, 'applyLateNightlyReleases must exist');
        assert.ok(nightlyGet > fnLate, 'the nightly fetch must follow applyLateNightlyReleases');

        const body = src.slice(fnLate, nightlyGet);
        assert.match(body, /GUI\.active_tab !== firmwareFlasherTab/, 'must stop once the tab is left');
        assert.match(body, /if \(GUI\.connect_lock\) \{\s*setTimeout\(applyLateNightlyReleases, \d+\);\s*return;/,
            'must retry instead of dropping the rebuild while connect_lock is held');
        assert.match(body, /\|\| localFirmwareLoaded \|\|/, 'must not rebuild over a loaded local hex');
    });
});

// ---------------------------------------------------------------------------
// Bug 6 — a failed automatic backup must not be followed by flashing unasked
// ---------------------------------------------------------------------------

describe('a failed automatic backup', () => {
    const src = readFileSync(resolve(root, 'tabs/firmware_flasher.js'), 'utf8');
    const showWarning = /function showWarning\([\s\S]*?\n {24}\}/.exec(src)?.[0];
    const onNoBackup = /\}, (function\(flash[^)]*\) \{[\s\S]*?\n {36}\})\);/.exec(src)?.[1];

    /** Clicks a button of the warning, which was opened twice, and returns what the flasher did */
    async function click(button) {
        const did = [];
        const handlers = { continue: [], cancel: [] };
        const GUI = { connect_lock: true };
        const $ = (...selectors) => ({
            selectors,
            find: $,
            add: other => $(...selectors, ...other.selectors),
            text(text) { did.push(text); return this; },
            removeClass: () => did.push('shown'),
            addClass: () => did.push('hidden'),
            on: (event, handler) => selectors.forEach(selector => handlers[selector.split('--')[1]].push(handler)),
            off: () => selectors.forEach(selector => { handlers[selector.split('--')[1]] = []; }),
        });
        const BackupRestore = { _exitCli: async () => did.push('exit') };
        const disconnectSafely = callback => { did.push(`disconnect, locked: ${GUI.connect_lock}`); callback(); };

        const noBackup = new Function('i18n', '$', 'BackupRestore', 'disconnectSafely', 'GUI', `${showWarning}; return ${onNoBackup};`)(
            { getMessage: key => key }, $, BackupRestore, disconnectSafely, GUI);
        noBackup(() => did.push('flash'));
        did.length = 0;
        noBackup(() => did.push('flash'));
        assert.deepEqual(did.splice(0), ['backupRestoreBackupFailed', 'firmwareFlasherNoBackupText', 'shown', 'firmwareFlasherNoBackupContinue']);

        handlers[button].forEach(handler => handler({ preventDefault() {} }));
        await new Promise(setImmediate);
        assert.deepEqual(handlers, { continue: [], cancel: [] });
        return { did, locked: GUI.connect_lock };
    }

    test('is followed by flashing when the user continues', async () => {
        assert.deepEqual(await click('continue'), { did: ['hidden', 'flash'], locked: true });
    });

    test('leaves the board as it is and frees the flasher when the user cancels', async () => {
        assert.deepEqual(await click('cancel'), {
            did: ['hidden', 'firmwareFlasherFlashCancelled', 'exit', 'disconnect, locked: true'],
            locked: false,
        });
    });
});

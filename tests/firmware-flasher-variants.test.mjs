#!/usr/bin/env node
/**
 * Firmware variants in the flasher: "Firmware only", "Firmware + Servotester"
 * and "Servotester only".
 *
 * File names from the firmware build (inav CMakeLists.txt, SERVO_TESTER):
 *   inav_<version>_<TARGET>.hex
 *   inav-with-servotester_<version>_<TARGET>.hex
 *   inav-servotester-only_<version>_<TARGET>.hex
 * Nightlies append _ci-<date>-<hash>. Targets that cannot run the servo tester
 * get no file of the last two.
 */

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    FIRMWARE_ONLY,
    FIRMWARE_WITH_SERVO_TESTER,
    SERVO_TESTER_ONLY,
    VARIANT_UNSTABLE_ONLY,
    VARIANT_TARGET_UNSUPPORTED,
    VARIANT_NOT_RELEASED,
    parseFilename,
    parseDevFilename,
    listedNightlies,
    missingVariantReason,
} from '../js/firmwareReleases.js';
import { openFlasher, readFlasher } from './helpers/flasherHarness.mjs';

const release = (tag, prerelease, names) => ({
    tag_name: tag,
    name: tag,
    prerelease,
    body: '',
    html_url: '',
    published_at: '2026-12-01T10:00:00Z',
    assets: names.map(name => ({ name, browser_download_url: 'https://download/' + name })),
});
const nightly = (day, names) => ({
    ...release('v10.1.0-202612' + day, true, names.map(name => name.replace('.hex', `_ci-202612${day}-c032abc.hex`))),
    name: `inav-10.1.0-dev-202612${day}-531-c032abc`,
});

// MATEKF405 can run the servo tester, RP2350 cannot
const plainRelease = release('10.0.0', false, ['inav_10.0.0_MATEKF405.hex', 'inav_10.0.0_RP2350.hex', 'inav_10.0.0_OLDBOARD.hex']);
const variantFiles = [
    'inav-servotester-only_10.1.0_MATEKF405.hex',
    'inav-with-servotester_10.1.0_MATEKF405.hex',
    'inav_10.1.0_MATEKF405.hex',
    'inav_10.1.0_RP2350.hex',
];
const variantRelease = release('10.1.0', false, variantFiles);
const variantCandidate = release('10.1.0-rc1', true, variantFiles);

describe('file names', () => {
    test('release files of the three variants', () => {
        assert.deepEqual(parseFilename('inav_10.1.0_MATEKF405.hex'),
            { target_id: 'MATEKF405', target: 'MATEKF405', format: 'hex', variant: 'firmware-only' });
        assert.deepEqual(parseFilename('inav-with-servotester_10.1.0-rc1_TBS-LUCID_H7.hex'),
            { target_id: 'TBS_LUCID_H7', target: 'TBS LUCID H7', format: 'hex', variant: 'with-servotester' });
        assert.deepEqual(parseFilename('inav-servotester-only_10.1.0_MATEKF405.hex'),
            { target_id: 'MATEKF405', target: 'MATEKF405', format: 'hex', variant: 'servotester-only' });
    });

    test('nightly files of the three variants', () => {
        const file = { target_id: 'MATEKF405', target: 'MATEKF405', format: 'hex', version: '10.1.0', major: '10' };
        assert.deepEqual(parseDevFilename('inav_10.1.0_MATEKF405_ci-20261202-c032abc.hex'), { ...file, variant: 'firmware-only' });
        assert.deepEqual(parseDevFilename('inav-with-servotester_10.1.0_MATEKF405_ci-20261202-c032abc.hex'), { ...file, variant: 'with-servotester' });
        assert.deepEqual(parseDevFilename('inav-servotester-only_10.1.0_MATEKF405_ci-20261202-c032abc.hex'), { ...file, variant: 'servotester-only' });
    });

    test('other files are no firmware', () => {
        assert.equal(parseFilename('sitl-resources.zip'), null);
        assert.equal(parseFilename('inav-something-else_10.1.0_MATEKF405.hex'), null);
        assert.equal(parseDevFilename('sitl-resources.zip'), null);
    });
});

test('the newest ten nightlies of each major version are listed', () => {
    const named = (major, number) => ({ name: `inav-${major}.0.0-dev-20261202-${number}-c032abc` });
    const nightlies = [];
    for (let number = 30; number > 18; number--) {
        nightlies.push(named(10, number), named(9, number));
    }
    const listed = listedNightlies(nightlies);
    assert.equal(listed.length, 20);
    assert.deepEqual(listed.slice(-2), [named(10, 21), named(9, 21)]);
});

describe('missingVariantReason', () => {
    const reason = (board, stable, nightlies = [], showUnstable = false, variant = FIRMWARE_WITH_SERVO_TESTER) =>
        missingVariantReason(variant, board, stable, nightlies, showUnstable);

    test('a listed release has the file', () => {
        assert.equal(reason('MATEKF405', [variantRelease, plainRelease]), null);
        assert.equal(reason('MATEKF405', [variantCandidate, plainRelease], [], true), null);
        assert.equal(reason('MATEKF405', [plainRelease], [nightly('02', variantFiles)], true), null);
    });

    test('no release has servo tester files: nothing is said about the board', () => {
        assert.equal(reason('MATEKF405', [plainRelease]), VARIANT_NOT_RELEASED);
        assert.equal(reason('RP2350', [plainRelease]), VARIANT_NOT_RELEASED);
        assert.equal(reason('RP2350', []), VARIANT_NOT_RELEASED);
    });

    test('a release built the board, but its servo tester only for others', () => {
        assert.equal(reason('RP2350', [variantRelease, plainRelease]), VARIANT_TARGET_UNSUPPORTED);
        assert.equal(reason('RP2350', [plainRelease], [nightly('02', variantFiles)]), VARIANT_TARGET_UNSUPPORTED);
    });

    test('a board missing from the releases with servo tester files is not called unsupported', () => {
        assert.equal(reason('OLDBOARD', [variantRelease, plainRelease]), VARIANT_NOT_RELEASED);
    });

    test('a board with one of the two servo tester variants is not called unsupported', () => {
        const onlyOne = release('10.1.0', false, ['inav-servotester-only_10.1.0_MATEKF405.hex', 'inav_10.1.0_MATEKF405.hex']);
        assert.equal(reason('MATEKF405', [onlyOne]), VARIANT_NOT_RELEASED);
        assert.equal(reason('MATEKF405', [onlyOne], [], false, SERVO_TESTER_ONLY), null);
    });

    test('only hidden unstable releases have the file', () => {
        assert.equal(reason('MATEKF405', [variantCandidate, plainRelease]), VARIANT_UNSTABLE_ONLY);
        assert.equal(reason('MATEKF405', [plainRelease], [nightly('02', variantFiles)]), VARIANT_UNSTABLE_ONLY);
    });
});

describe('the flasher tab', () => {
    let flasher;
    const files = () => flasher.versions().slice(1).map(option => option.summary.file);
    const load = () => flasher.element('.load_remote_file').trigger('click');

    beforeEach(async () => {
        flasher = await openFlasher(...readFlasher(new URL('../', import.meta.url)));
    });

    function open(stable, nightlies = []) {
        flasher.answer('inav-nightly', nightlies);
        flasher.answer('/inav/releases', stable);
    }

    test('the version list holds the files of the chosen variant, the board stays', () => {
        open([variantRelease, plainRelease]);
        flasher.choose('board', 'MATEKF405');
        assert.deepEqual(files(), ['inav_10.1.0_MATEKF405.hex', 'inav_10.0.0_MATEKF405.hex']);

        flasher.choose('firmware_variant', FIRMWARE_WITH_SERVO_TESTER);
        assert.equal(flasher.select('board').value, 'MATEKF405');
        assert.deepEqual(files(), ['inav-with-servotester_10.1.0_MATEKF405.hex']);
        assert.equal(flasher.note(), null);

        flasher.choose('firmware_variant', SERVO_TESTER_ONLY);
        assert.deepEqual(files(), ['inav-servotester-only_10.1.0_MATEKF405.hex']);

        flasher.choose('firmware_variant', FIRMWARE_ONLY);
        assert.deepEqual(files(), ['inav_10.1.0_MATEKF405.hex', 'inav_10.0.0_MATEKF405.hex']);
    });

    test('servo tester files add no board to the board list', () => {
        open([release('10.1.0', false, [...variantFiles, 'inav-servotester-only_10.1.0_AAA.hex'])]);
        assert.deepEqual(flasher.select('board').options.map(option => option.value), ['0', 'MATEKF405', 'RP2350']);
        flasher.choose('firmware_variant', SERVO_TESTER_ONLY);
        assert.deepEqual(flasher.select('board').options.map(option => option.value), ['0', 'MATEKF405', 'RP2350']);
    });

    test('a variant chosen while the releases load counts once they are there', () => {
        flasher.choose('firmware_variant', SERVO_TESTER_ONLY);
        assert.deepEqual(flasher.versions(), [{ value: '0', text: 'Loading ...' }]);
        open([variantRelease]);
        flasher.choose('board', 'MATEKF405');
        assert.deepEqual(files(), ['inav-servotester-only_10.1.0_MATEKF405.hex']);
    });

    test('a board without the variant says why instead of showing an empty list', () => {
        open([variantRelease, plainRelease]);
        flasher.choose('firmware_variant', FIRMWARE_WITH_SERVO_TESTER);
        assert.equal(flasher.note(), null);

        flasher.choose('board', 'RP2350');
        assert.match(flasher.note(), /^firmwareFlasherVariantTargetUnsupported\|RP2350\|/);
        assert.deepEqual(flasher.versions(), [{ value: '0', text: 'firmwareFlasherOptionLabelSelectFirmwareVersionFor RP2350' }]);

        flasher.choose('board', 'OLDBOARD');
        assert.match(flasher.note(), /^firmwareFlasherVariantNotReleased\|OLDBOARD\|/);

        flasher.choose('firmware_variant', FIRMWARE_ONLY);
        assert.equal(flasher.note(), null);
        assert.deepEqual(files(), ['inav_10.0.0_OLDBOARD.hex']);
    });

    test('the unstable releases switch keeps board and variant', () => {
        open([variantCandidate, plainRelease]);
        flasher.choose('firmware_variant', SERVO_TESTER_ONLY);
        flasher.choose('board', 'MATEKF405');
        assert.match(flasher.note(), /^firmwareFlasherVariantUnstableOnly\|MATEKF405\|/);

        flasher.toggleUnstable();
        assert.equal(flasher.select('board').value, 'MATEKF405');
        assert.equal(flasher.note(), null);
        assert.deepEqual(files(), ['inav-servotester-only_10.1.0_MATEKF405.hex']);
    });

    for (const showUnstable of [false, true]) {
        test(`nightlies arriving late are taken in, unstable releases ${showUnstable ? 'shown' : 'hidden'}`, () => {
            flasher.answer('/inav/releases', [plainRelease]);
            if (showUnstable) {
                flasher.toggleUnstable();
            }
            flasher.choose('firmware_variant', FIRMWARE_WITH_SERVO_TESTER);
            flasher.choose('board', 'MATEKF405');
            assert.match(flasher.note(), /^firmwareFlasherVariantNotReleased\|/);

            // applyLateNightlyReleases() stops when the tab is not the active one
            flasher.GUI.active_tab = flasher.tab;
            flasher.answer('inav-nightly', [nightly('02', variantFiles)]);
            if (showUnstable) {
                assert.equal(flasher.note(), null);
                assert.deepEqual(files(), ['inav-with-servotester_10.1.0_MATEKF405_ci-20261202-c032abc.hex']);
            } else {
                assert.match(flasher.note(), /^firmwareFlasherVariantUnstableOnly\|/);
                assert.deepEqual(files(), []);
            }
        });
    }

    test('nightlies that arrive after a version was chosen are there for the next variant', () => {
        flasher.answer('/inav/releases', [plainRelease]);
        flasher.toggleUnstable();
        flasher.choose('board', 'MATEKF405');
        flasher.choose('firmware_version', '10.0.0');
        flasher.GUI.active_tab = flasher.tab;
        flasher.answer('inav-nightly', [nightly('02', variantFiles)]);
        flasher.choose('firmware_variant', SERVO_TESTER_ONLY);
        assert.equal(flasher.select('board').value, 'MATEKF405');
        assert.deepEqual(files(), ['inav-servotester-only_10.1.0_MATEKF405_ci-20261202-c032abc.hex']);
    });

    describe('full chip erase', () => {
        async function flashLocal(file) {
            open([variantRelease]);
            flasher.element('.erase_chip').checked = true;
            flasher.answers.localFile = file;
            flasher.element('.load_file').trigger('click');
            await new Promise(resolve => setImmediate(resolve));
            flasher.workers[0].done();
            flasher.element('.flash_firmware').trigger('click');
            return flasher.flashOptions[0];
        }

        test('is skipped for the servo tester only, from a release or a local file', async () => {
            assert.equal((await flashLocal('C:\\hex\\inav-servotester-only_10.1.0_MATEKF405.hex')).erase_chip, undefined);

            flasher.choose('firmware_variant', SERVO_TESTER_ONLY);
            flasher.choose('board', 'MATEKF405');
            flasher.choose('firmware_version', '10.1.0');
            load();
            flasher.answer('servotester-only', 'HEX');
            flasher.workers[1].done();
            flasher.element('.flash_firmware').trigger('click');
            assert.equal(flasher.flashOptions[1].erase_chip, undefined);
        });

        test('is skipped for a local servo tester file without a target in its name', async () => {
            assert.equal((await flashLocal('inav-servotester-only_10.1.0.hex')).erase_chip, undefined);
        });

        for (const confirmed of [true, false]) {
            test(`of settings without a backup is ${confirmed ? 'done after' : 'stopped without'} a yes`, async () => {
                flasher.answers.confirm = confirmed;
                const options = await flashLocal('/tmp/inav_10.1.0_MATEKF405.hex');
                assert.equal(options.erase_chip, true);

                flasher.GUI.connect_lock = true;
                let flashes = 0;
                await options.onCliReady(() => flashes++);
                assert.equal(flashes, confirmed ? 1 : 0);
                assert.deepEqual(flasher.exits, confirmed ? [] : ['exit']);
                assert.equal(flasher.GUI.connect_lock, confirmed);
            });
        }
    });

    test('a failed nightly request takes the note away with the board', () => {
        flasher.answer('/inav/releases', [plainRelease]);
        flasher.choose('firmware_variant', FIRMWARE_WITH_SERVO_TESTER);
        flasher.choose('board', 'MATEKF405');
        assert.notEqual(flasher.note(), null);
        flasher.refuse('inav-nightly');
        assert.equal(flasher.note(), null);
    });

    test('a local file that cannot be read is logged and leaves nothing to flash', async t => {
        const log = t.mock.method(console, 'error', () => {});
        flasher.answers.readError = new Error('EACCES');
        flasher.element('.load_file').trigger('click');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(log.mock.calls[0]?.arguments[1], flasher.answers.readError);
        assert.equal(flasher.canFlash(), false);
    });

    describe('a change of the variant drops the file of the previous one', () => {
        beforeEach(() => {
            open([variantRelease]);
            flasher.choose('firmware_variant', SERVO_TESTER_ONLY);
            flasher.choose('board', 'MATEKF405');
            flasher.choose('firmware_version', '10.1.0');
            load();
        });

        function assertNothingToFlash() {
            assert.equal(flasher.canFlash(), false);
            assert.equal(flasher.select('firmware_version').value, '0');
            flasher.element('.flash_firmware').classes.delete('disabled');
            flasher.element('.flash_firmware').trigger('click');
            assert.deepEqual(flasher.flashed, []);
        }

        test('control: without a change it is flashed', () => {
            flasher.answer('servotester-only', 'HEX');
            flasher.workers[0].done();
            assert.equal(flasher.canFlash(), true);
            flasher.element('.flash_firmware').trigger('click');
            assert.deepEqual(flasher.flashed, ['HEX']);
        });

        test('loaded', () => {
            flasher.answer('servotester-only', 'HEX');
            flasher.workers[0].done();
            flasher.choose('firmware_variant', FIRMWARE_ONLY);
            assertNothingToFlash();
        });

        test('still being parsed', () => {
            flasher.answer('servotester-only', 'HEX');
            flasher.choose('firmware_variant', FIRMWARE_ONLY);
            flasher.workers[0].done();
            assertNothingToFlash();
        });

        test('still downloading', () => {
            flasher.choose('firmware_variant', FIRMWARE_ONLY);
            flasher.answer('servotester-only', 'HEX');
            assert.deepEqual(flasher.workers, []);
            assertNothingToFlash();
        });

        test('a download that fails later leaves the new choice alone', () => {
            flasher.choose('firmware_variant', FIRMWARE_ONLY);
            flasher.refuse('servotester-only');
            assert.equal(flasher.element('.load_remote_file').classes.has('disabled'), true);
            assert.equal(flasher.element('span.progressLabel').content, 'firmwareFlasherLoadFirmwareFile');
        });

        test('while a board is being flashed', () => {
            flasher.answer('servotester-only', 'HEX');
            flasher.workers[0].done();
            flasher.GUI.connect_lock = true;
            flasher.element('span.progressLabel').content = 'Flashing';
            flasher.choose('firmware_variant', FIRMWARE_ONLY);
            assert.equal(flasher.element('span.progressLabel').content, 'Flashing');
            flasher.GUI.connect_lock = false;
            assert.deepEqual(files(), ['inav_10.1.0_MATEKF405.hex']);
            assertNothingToFlash();
        });

        test('a local file, loaded or still being parsed', async () => {
            for (const parsedFirst of [true, false]) {
                flasher.workers.length = 0;
                flasher.element('.load_file').trigger('click');
                await new Promise(resolve => setImmediate(resolve));
                if (parsedFirst) {
                    flasher.workers[0].done();
                    assert.equal(flasher.canFlash(), true);
                }
                flasher.choose('firmware_variant', parsedFirst ? FIRMWARE_ONLY : FIRMWARE_WITH_SERVO_TESTER);
                if (!parsedFirst) {
                    flasher.workers[0].done();
                }
                assertNothingToFlash();
            }
        });
    });
});

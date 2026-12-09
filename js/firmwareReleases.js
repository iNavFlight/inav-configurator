'use strict';

/*
 * Firmware file names in the INAV releases and the build variants they hold:
 * the parts of the firmware flasher that need no DOM, so the tests can load
 * them directly.
 */

export const FIRMWARE_ONLY = 'firmware-only';
export const FIRMWARE_WITH_SERVO_TESTER = 'with-servotester';
export const SERVO_TESTER_ONLY = 'servotester-only';

// The variant is part of the file name prefix. Everything else is the standard firmware.
const VARIANT_PREFIXES = [
    ['inav-with-servotester_', FIRMWARE_WITH_SERVO_TESTER],
    ['inav-servotester-only_', SERVO_TESTER_ONLY],
];

// How many nightlies of one major version the flasher lists
const NIGHTLIES_PER_MAJOR = 10;

// Why a board has no file of a variant, see missingVariantReason()
export const VARIANT_UNSTABLE_ONLY = 'unstable-only';
export const VARIANT_TARGET_UNSUPPORTED = 'target-unsupported';
export const VARIANT_NOT_RELEASED = 'not-released';

// Normalize target names to underscores for consistent dictionary lookups.
// Hyphens supported as workaround for 9.0.0 filename inconsistency.
export function normalizeTargetName(name) {
    if (name == null) return '';
    return String(name).replaceAll('-', '_');
}

// The variant of a file and the name the standard firmware of that build has
export function splitVariant(filename) {
    const [prefix, variant] = VARIANT_PREFIXES.find(([prefix]) => filename.startsWith(prefix)) ?? ['', FIRMWARE_ONLY];
    return { variant, standardName: prefix ? 'inav_' + filename.slice(prefix.length) : filename };
}

export function parseDevFilename(filename) {
    //var targetFromFilenameExpression = /inav_([\d.]+)?_?([^.]+)\.(.*)/;
    // inav_8.0.0_TUNERCF405_dev-20240617-88fb1d0.hex
    // inav_8.0.0_TUNERCF405_ci-20240617-88fb1d0.hex
    const targetFromFilenameExpression = /^inav_(\d+)(\.[\d.]+)_([A-Za-z0-9_-]+)_(ci|dev)-(\d{4})(\d{2})(\d{2})-(\w+)\.(hex)$/;
    const { variant, standardName } = splitVariant(filename);
    const match = targetFromFilenameExpression.exec(standardName);

    if (!match) {
        console.log(filename + " not matched");
        return null;
    }

    const rawMatch = match[3];  // e.g., "TBS-LUCID-H7-WING" or "TBS_LUCID_H7_WING"
    return {
        target_id: normalizeTargetName(rawMatch),
        target: rawMatch.replaceAll("_", " ").replaceAll("-", " "),  // Display: "TBS LUCID H7 WING"
        format: match[9],
        version: match[1]+match[2],
        major: match[1],
        variant
    };
}

export function parseFilename(filename) {
    //var targetFromFilenameExpression = /inav_([\d.]+)?_?([^.]+)\.(.*)/;
    const targetFromFilenameExpression = /^inav_([\d.]+(?:-rc\d+)?)?_?([^\d.][^.]*)\.(.*)/;
    const { variant, standardName } = splitVariant(filename);
    const match = targetFromFilenameExpression.exec(standardName);

    if (!match) {
        return null;
    }

    const rawMatch = match[2];  // e.g., "MATEKF405" or "MATEK-F405"
    return {
        target_id: normalizeTargetName(rawMatch),
        target: rawMatch.replaceAll("_", " ").replaceAll("-", " "),  // Display: "MATEKF405"
        format: match[3],
        variant
    };
}

function getReleaseMajor(releaseName) {
    // "name":"inav-9.0.0-dev-20250124-28-d1ef85e82d8aa5bb8b85e518893c8e4f6ab61d6e"
    const releaseNameExpression = /^inav-(\d+)(\.[\d.]+)-(ci|dev)-(\d{4})(\d{2})(\d{2})-(\d+)-(\w+)$/;
    const match = releaseNameExpression.exec(releaseName);

    if (!match) {
        console.log(releaseName + " not matched");
        return 0;
    }

    return match[1];
}

// The newest nightlies of every major version
export function listedNightlies(nightlyReleases) {
    const majorCount = {};
    return nightlyReleases.filter(release => {
        const major = getReleaseMajor(release.name);
        majorCount[major] = (majorCount[major] ?? 0) + 1;
        return majorCount[major] <= NIGHTLIES_PER_MAJOR;
    });
}

/**
 * Why the version list of a board is empty for a variant.
 *
 * Targets that cannot run the servo tester get no file of either servo tester
 * variant. Only a release that built the board and has such files for other
 * boards shows that; releases without any of them say nothing about the board.
 *
 * @param {string} variant
 * @param {string} targetId
 * @param {object[]} stableReleases releases and release candidates as sent by GitHub
 * @param {object[]} nightlyReleases the same for the nightlies
 * @param {boolean} showUnstable the lists include release candidates and nightlies
 * @returns {string|null} null if a listed release has the file
 */
export function missingVariantReason(variant, targetId, stableReleases, nightlyReleases, showUnstable) {
    const hexFiles = (release, parse) => release.assets.map(asset => parse(asset.name)).filter(file => file?.format === 'hex');
    const releases = [
        ...stableReleases.map(release => ({
            listed: showUnstable || !release.prerelease,
            files: hexFiles(release, parseFilename),
        })),
        ...listedNightlies(nightlyReleases).map(release => ({
            listed: showUnstable,
            files: hexFiles(release, parseDevFilename),
        })),
    ];

    const hasFile = release => release.files.some(file => file.target_id === targetId && file.variant === variant);
    if (releases.some(release => release.listed && hasFile(release))) {
        return null;
    }
    if (releases.some(hasFile)) {
        return VARIANT_UNSTABLE_ONLY;
    }

    const isTesterFile = file => file.variant !== FIRMWARE_ONLY;
    const boardFiles = release => release.files.filter(file => file.target_id === targetId);
    if (!releases.some(release => boardFiles(release).some(isTesterFile))
            && releases.some(release => release.files.some(isTesterFile) && boardFiles(release).length > 0)) {
        return VARIANT_TARGET_UNSUPPORTED;
    }
    return VARIANT_NOT_RELEASED;
}

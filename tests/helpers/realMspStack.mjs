import { dataModule } from './dataModule.mjs';
import { makeHarness } from './harness.mjs';
import { makeMspLoader } from './mspHelperLoader.mjs';

/**
 * Loads the REAL MSP stack - decoder (js/msp.js), queue (js/serial_queue.js),
 * deduplication queue, statistics and MSPHelper's response path - for tests
 * that push frames through it.
 *
 * Import rewriting is done by mspHelperLoader.mjs; this adds the recording stubs.
 *
 * GUI and i18n are recording stubs (GUI.logged, i18n.calls), so a test can
 * check what the user is told. FC is the caller's `fcState` object.
 *
 * Nothing is initialised here: each test does the startup wiring it needs
 * (MSP.init(), mspHelper.init()).
 */
export async function loadRealMspStack(importMetaUrl, testFileName, tmpPrefix, fcState) {
    const { repoRoot, tmpDir, rewriteAndWrite } = makeHarness(importMetaUrl, testFileName, tmpPrefix);
    const { urls, realModuleUrl, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);

    // The FC stub hands out the caller's object; a per-prefix global keeps two
    // stacks in one process apart.
    const fcStateId = '__realMspStackFc_' + tmpPrefix;
    globalThis[fcStateId] = fcState;
    const fcStubUrl = dataModule(`
        const FC = globalThis['${fcStateId}'];
        export default FC;
    `);
    const guiStubUrl = dataModule(`
        const GUI = { logged: [], log(message) { GUI.logged.push(message); } };
        export default GUI;
    `);
    const i18nStubUrl = dataModule(`
        const i18n = { calls: [], getMessage(key, subs) { i18n.calls.push({ key, subs }); return key; } };
        export default i18n;
    `);
    const realMspHelperUrl = loadMspHelper({
        GUI: guiStubUrl, i18n: i18nStubUrl, FC: fcStubUrl, BitHelper: realModuleUrl('js/bitHelper.js'),
    });

    return {
        repoRoot,
        tmpDir,
        FC: fcState,
        mspHelper: (await import(realMspHelperUrl)).default,
        MSPCodes: (await import(urls.mspCodes)).default,
        MSP: (await import(urls.msp)).default,
        mspQueue: (await import(urls.mspQueue)).default,
        mspDeduplicationQueue: (await import(urls.dedup)).default,
        CONFIGURATOR: (await import(urls.configurator)).default,
        GUI: (await import(guiStubUrl)).default,
        i18n: (await import(i18nStubUrl)).default,
        mspWriteOutcome: await import(urls.mspWriteOutcome),
    };
}

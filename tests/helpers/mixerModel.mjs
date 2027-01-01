import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeHarness } from './harness.mjs';

/**
 * Loads js/model.js (the mixer presets) under plain Node. It and
 * js/motorMixRule.js use Vite-style extensionless imports, so both are loaded
 * through rewritten copies (makeHarness). Returns the module's exports, the
 * repo root and allPresets: every preset once, the legacy ones first.
 */
export async function loadMixerModel(importMetaUrl, testFileName, tmpPrefix) {
    const { repoRoot, rewriteAndWrite } = makeHarness(importMetaUrl, testFileName, tmpPrefix);
    const fileUrl = (rel) => pathToFileURL(join(repoRoot, rel)).href;
    const motorMixRuleUrl = rewriteAndWrite('js/motorMixRule.js', [
        [/from '\.\/helpers'/, `from '${fileUrl('js/helpers.js')}'`, 'helpers import'],
    ], 'motorMixRule');
    const modelUrl = rewriteAndWrite('js/model.js', [
        [/from '\.\/motorMixRule'/, `from '${motorMixRuleUrl}'`, 'motorMixRule import'],
        [/from '\.\/servoMixRule'/, `from '${fileUrl('js/servoMixRule.js')}'`, 'servoMixRule import'],
    ], 'model');
    const model = await import(modelUrl);
    const allPresets = model.mixer.getLegacyList().concat(model.mixer.getList().filter((p) => !p.legacy));
    return { mixer: model.mixer, platform: model.platform, PLATFORM: model.PLATFORM, allPresets, repoRoot };
}

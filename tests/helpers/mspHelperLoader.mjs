import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dataModule } from './dataModule.mjs';

/**
 * Loads the real js/msp.js, js/serial_queue.js and js/msp/MSPHelper.js into plain Node by
 * rewriting their Vite-style import specifiers. MSPHelper's own imports default to inert
 * stubs; a test passes real or behaving stand-ins for the ones its code path uses.
 *
 * makeMspLoader(repoRoot, rewriteAndWrite) returns { urls, realModuleUrl, loadMspHelper }.
 * loadMspHelper({ GUI: url, FC: url, ... }) returns the generated MSPHelper module URL.
 */
export function makeMspLoader(repoRoot, rewriteAndWrite) {
    const realModuleUrl = (relPath) => pathToFileURL(join(repoRoot, relPath)).href;

    const urls = {
        mspCodes: realModuleUrl('js/msp/MSPCodes.js'),
        timeouts: realModuleUrl('js/timeouts.js'),
        configurator: realModuleUrl('js/data_storage.js'),
        dedup: realModuleUrl('js/msp/mspDeduplicationQueue.js'),
        statistics: realModuleUrl('js/msp/mspStatistics.js'),
        smoothFilter: realModuleUrl('js/simple_smooth_filter.js'),
        injectedMethods: realModuleUrl('js/injected_methods.js'),
        mspWriteOutcome: realModuleUrl('js/mspWriteOutcome.js'),
    };

    // eventFrequencyAnalyzer and serial_queue start intervals in their IIFEs. `.unref()`
    // changes nothing about whether or how they run - it only stops Node from waiting on
    // them to decide when the process may exit, which would otherwise hang `node --test`.
    urls.eventFrequencyAnalyzer = rewriteAndWrite('js/eventFrequencyAnalyzer.js', [
        [/privateScope\.intervalHandler = setInterval\(publicScope\.analyze, bufferPeriod\);/g, 'privateScope.intervalHandler = setInterval(publicScope.analyze, bufferPeriod).unref();', "analyze setInterval"],
    ], 'eventFrequencyAnalyzer-generated');

    urls.mspQueue = rewriteAndWrite('js/serial_queue.js', [
        [/^import CONFIGURATOR from '\.\/data_storage';$/m, `import CONFIGURATOR from '${urls.configurator}';`, "import CONFIGURATOR"],
        [/^import MSPCodes from '\.\/msp\/MSPCodes';$/m, `import MSPCodes from '${urls.mspCodes}';`, "import MSPCodes"],
        [/^import SimpleSmoothFilter from '\.\/simple_smooth_filter';$/m, `import SimpleSmoothFilter from '${urls.smoothFilter}';`, "import SimpleSmoothFilter"],
        [/^import eventFrequencyAnalyzer from '\.\/eventFrequencyAnalyzer';$/m, `import eventFrequencyAnalyzer from '${urls.eventFrequencyAnalyzer}';`, "import eventFrequencyAnalyzer"],
        [/^import mspDeduplicationQueue from '\.\/msp\/mspDeduplicationQueue';$/m, `import mspDeduplicationQueue from '${urls.dedup}';`, "import mspDeduplicationQueue"],
        [/setInterval\(publicScope\.executor, Math\.round\(1000 \/ privateScope\.handlerFrequency\)\);/, 'setInterval(publicScope.executor, Math.round(1000 / privateScope.handlerFrequency)).unref();', "executor setInterval"],
        [/setInterval\(publicScope\.balancer, Math\.round\(1000 \/ privateScope\.balancerFrequency\)\);/, 'setInterval(publicScope.balancer, Math.round(1000 / privateScope.balancerFrequency)).unref();', "balancer setInterval"],
    ], 'serial_queue-generated');

    urls.msp = rewriteAndWrite('js/msp.js', [
        [/^import MSPCodes from '\.\/msp\/MSPCodes';$/m, `import MSPCodes from '${urls.mspCodes}';`, "import MSPCodes"],
        [/^import mspQueue from '\.\/serial_queue';$/m, `import mspQueue from '${urls.mspQueue}';`, "import mspQueue"],
        [/^import eventFrequencyAnalyzer from '\.\/eventFrequencyAnalyzer';$/m, `import eventFrequencyAnalyzer from '${urls.eventFrequencyAnalyzer}';`, "import eventFrequencyAnalyzer"],
        [/^import timeout from '\.\/timeouts';$/m, `import timeout from '${urls.timeouts}';`, "import timeout"],
        [/^import CONFIGURATOR from '\.\/data_storage';$/m, `import CONFIGURATOR from '${urls.configurator}';`, "import CONFIGURATOR"],
    ], 'msp-generated');

    const inertDefault = dataModule('export default {};');
    const inertFwApproach = dataModule('export const FwApproach = class {};');
    const inertDronecanParse = dataModule('export const parseDronecanAsyncRequestResponse = () => null;');
    const inertServoTester = dataModule('export const parseServoTesterReply = () => null;');
    const inertGeozone = dataModule(`
        export const Geozone = class {};
        export const GeozoneVertex = class {};
        export const GeozoneShapes = {};
    `);

    // [name, the import line in MSPHelper.js, how the import is written with a new URL]
    const mspHelperImports = [
        ['semver', /^import semver from 'semver';$/m, (u) => `import semver from '${u}';`],
        ['jBox', /^import jBox from 'jbox';$/m, (u) => `import jBox from '${u}';`],
        ['injectedMethods', /^import '\.\/\.\.\/injected_methods';$/m, (u) => `import '${u}';`],
        ['GUI', /^import GUI from '\.\/\.\.\/gui';$/m, (u) => `import GUI from '${u}';`],
        ['i18n', /^import i18n from '\.\/\.\.\/localization';$/m, (u) => `import i18n from '${u}';`],
        ['MSP', /^import MSP from '\.\/\.\.\/msp';$/m, (u) => `import MSP from '${u}';`],
        ['MSPCodes', /^import MSPCodes from '\.\/MSPCodes';$/m, (u) => `import MSPCodes from '${u}';`],
        ['FC', /^import FC from '\.\/\.\.\/fc';$/m, (u) => `import FC from '${u}';`],
        ['VTX', /^import VTX from '\.\/\.\.\/vtx';$/m, (u) => `import VTX from '${u}';`],
        ['mspQueue', /^import mspQueue from '\.\/\.\.\/serial_queue';$/m, (u) => `import mspQueue from '${u}';`],
        ['ServoMixRule', /^import ServoMixRule from '\.\/\.\.\/servoMixRule';$/m, (u) => `import ServoMixRule from '${u}';`],
        ['MotorMixRule', /^import MotorMixRule from '\.\/\.\.\/motorMixRule';$/m, (u) => `import MotorMixRule from '${u}';`],
        ['LogicCondition', /^import LogicCondition from '\.\/\.\.\/logicCondition';$/m, (u) => `import LogicCondition from '${u}';`],
        ['BitHelper', /^import BitHelper from '\.\.\/bitHelper';$/m, (u) => `import BitHelper from '${u}';`],
        ['serialPortHelper', /^import serialPortHelper from '\.\/\.\.\/serialPortHelper';$/m, (u) => `import serialPortHelper from '${u}';`],
        ['ProgrammingPid', /^import ProgrammingPid from '\.\/\.\.\/programmingPid';$/m, (u) => `import ProgrammingPid from '${u}';`],
        ['Safehome', /^import Safehome from '\.\/\.\.\/safehome';$/m, (u) => `import Safehome from '${u}';`],
        ['FwApproach', /^import \{ FwApproach \} from '\.\/\.\.\/fwApproach';$/m, (u) => `import { FwApproach } from '${u}';`],
        ['Waypoint', /^import Waypoint from '\.\/\.\.\/waypoint';$/m, (u) => `import Waypoint from '${u}';`],
        ['mspDeduplicationQueue', /^import mspDeduplicationQueue from '\.\/mspDeduplicationQueue';$/m, (u) => `import mspDeduplicationQueue from '${u}';`],
        ['mspStatistics', /^import mspStatistics from '\.\/mspStatistics';$/m, (u) => `import mspStatistics from '${u}';`],
        ['settingsCache', /^import settingsCache from '\.\/\.\.\/settingsCache';$/m, (u) => `import settingsCache from '${u}';`],
        ['Geozone', /^import \{Geozone, GeozoneVertex, GeozoneShapes \} from '\.\/\.\.\/geozone';$/m, (u) => `import { Geozone, GeozoneVertex, GeozoneShapes } from '${u}';`],
        ['mspWriteOutcome', /^import \{ resolveMspWrite, guardMspCallback \} from '\.\/\.\.\/mspWriteOutcome';$/m, (u) => `import { resolveMspWrite, guardMspCallback } from '${u}';`],
        ['dronecanAsyncRequestParse', /^import \{ parseDronecanAsyncRequestResponse \} from '\.\/\.\.\/dronecanAsyncRequestParse';$/m, (u) => `import { parseDronecanAsyncRequestResponse } from '${u}';`],
        ['servoTester', /^import \{ parseServoTesterReply \} from '\.\/\.\.\/servoTester';$/m, (u) => `import { parseServoTesterReply } from '${u}';`],
    ];

    const defaults = {
        mspWriteOutcome: urls.mspWriteOutcome,
        dronecanAsyncRequestParse: inertDronecanParse,
        servoTester: inertServoTester,
        injectedMethods: urls.injectedMethods,
        MSP: urls.msp,
        MSPCodes: urls.mspCodes,
        mspQueue: urls.mspQueue,
        mspDeduplicationQueue: urls.dedup,
        mspStatistics: urls.statistics,
        FwApproach: inertFwApproach,
        Geozone: inertGeozone,
    };

    function loadMspHelper(stubs) {
        const unknown = Object.keys(stubs).filter((name) => !mspHelperImports.some(([n]) => n === name));
        if (unknown.length) {
            throw new Error(`mspHelperLoader: MSPHelper.js has no import named ${unknown.join(', ')}`);
        }
        const chosen = { ...defaults, ...stubs };
        return rewriteAndWrite('js/msp/MSPHelper.js', mspHelperImports.map(([name, regex, write]) =>
            [regex, write(chosen[name] ?? inertDefault), `import ${name}`]
        ), 'MSPHelper-generated');
    }

    return { urls, realModuleUrl, loadMspHelper };
}

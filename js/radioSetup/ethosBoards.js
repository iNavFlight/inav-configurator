'use strict';

// Ethos firmware targets of the Ethos rows (radios.js ETHOS_RADIOS) and their WebSimulator: the radio firmware built as
// WebAssembly, one release asset per target and region, that turns a model JSON into the model file the radio loads
// (https://raw.githubusercontent.com/FrSkyRC/ethos-tools/main/simulation/wasm_simulator.md). Pure data plus lookups; no
// DOM, no file system, nothing downloaded here (js/main/ethosSim.js does that).
//
// Per target:
//   row          the ETHOS_RADIOS row it belongs to
//   region       of its asset <TARGET>-<REGION>-WebSimulator.zip (FCC where the release has it, else EU)
//   zipBytes, zipSha256   size and SHA-256 of that asset; a download that differs is refused
//   glueSha256, wasmSha256  SHA-256 of the simulator's two files <TARGET>_<REGION>.js and .wasm inside it
//   sources      the source table measured in that simulator, null = not measured: no model is made with it
//     switches        name -> [member of the categories switch / switch_position, kind 3POS / 2POS / TOGGLE]
//     analogs         firmware name -> member of the category analog (sticks, knobs, sliders)
//     analogIndex     member -> index of setAnalogPosition() in the simulator (the stick order differs)
//     keys            radios.js key of a knob or slider -> [firmware name, 'measured' | 'assumed' | 'unclear']
// A switch position is the member 3 * <switch member> + p of the category switch_position, p = 0 up (released),
// 1 middle, 2 down (pressed); a 2-position switch and a push button use 0 and 2. setSwitchPosition() takes the switch
// member as index and -100 / 0 / 100 for up / middle / down.
// Measured with the 26.2.1 simulators of every target (names through Lua system.getSource, members and kinds through
// mixes and the simulator's inputs), not on the radios themselves. The members depend on the target, not only on the
// row: the XE RS has four external stick inputs before L1, L2 and the side sliders. Switches a target does not configure
// and the external inputs are no elements of the wizard and stand in no table.

import { deepFreeze } from './util.js';

export const ETHOS_RELEASE = '26.2.1';
export const ETHOS_ASSET_BASE = 'https://github.com/FrSkyRC/ETHOS-Feedback-Community/releases/download';
export const ETHOS_MIN_FIRMWARE = '26.2';

function target(row, region, zipBytes, zipSha256, glueSha256, wasmSha256, sources = null) {
    return { row, region, zipBytes, zipSha256, glueSha256, wasmSha256, sources };
}

const SOURCES_X18 = {
    switches: { SA: [0, '3POS'], SB: [1, '3POS'], SC: [2, '3POS'], SD: [3, '3POS'], SE: [4, '3POS'], SF: [5, '2POS'], SG: [6, '3POS'], SH: [7, 'TOGGLE'], SI: [8, 'TOGGLE'], SJ: [9, 'TOGGLE'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, 'Slider left': 6, 'Slider right': 7 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], SL1: ['Slider left', 'assumed'], SL2: ['Slider right', 'assumed'] },
};

const SOURCES_X20PRO = {
    switches: { SA: [0, '3POS'], SB: [1, '3POS'], SC: [2, '3POS'], SD: [3, '3POS'], SE: [4, '3POS'], SF: [5, '2POS'], SG: [6, '3POS'], SH: [7, 'TOGGLE'], SI: [8, 'TOGGLE'], SJ: [9, 'TOGGLE'], SK: [10, '2POS'], SL: [11, '2POS'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, Ext1: 6, Ext2: 7, S3: 8, 'Slider left': 9, 'Slider right': 10 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], SL1: ['Slider left', 'assumed'], SL2: ['Slider right', 'assumed'], SL3: ['S3', 'assumed'] },
};

// The X20 Pro AW: SG a 2-position switch
const SOURCES_X20PROAW = {
    switches: { SA: [0, '3POS'], SB: [1, '3POS'], SC: [2, '3POS'], SD: [3, '3POS'], SE: [4, '3POS'], SF: [5, '2POS'], SG: [6, '2POS'], SH: [7, 'TOGGLE'], SI: [8, 'TOGGLE'], SJ: [9, 'TOGGLE'], SK: [10, '2POS'], SL: [11, '2POS'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, Ext1: 6, Ext2: 7, S3: 8, 'Slider left': 9, 'Slider right': 10 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], SL1: ['Slider left', 'assumed'], SL2: ['Slider right', 'assumed'], SL3: ['S3', 'assumed'] },
};

const SOURCES_X20 = {
    switches: { SA: [0, '3POS'], SB: [1, '3POS'], SC: [2, '3POS'], SD: [3, '3POS'], SE: [4, '3POS'], SF: [5, '2POS'], SG: [6, '3POS'], SH: [7, 'TOGGLE'], SI: [8, 'TOGGLE'], SJ: [9, 'TOGGLE'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, S3: 6, 'Slider left': 7, 'Slider right': 8 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], SL1: ['Slider left', 'assumed'], SL2: ['Slider right', 'assumed'], SL3: ['S3', 'assumed'] },
};

// The X20R and the KAVAN V20
const SOURCES_X20R = {
    switches: { SA: [0, '3POS'], SB: [1, '3POS'], SC: [2, '3POS'], SD: [3, '3POS'], SE: [4, '3POS'], SF: [5, '2POS'], SG: [6, '3POS'], SH: [7, 'TOGGLE'], SI: [8, 'TOGGLE'], SJ: [9, 'TOGGLE'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, Ext1: 6, Ext2: 7, S3: 8, 'Slider left': 9, 'Slider right': 10 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], SL1: ['Slider left', 'assumed'], SL2: ['Slider right', 'assumed'], SL3: ['S3', 'assumed'] },
};

const SOURCES_XE = {
    switches: { SA: [0, '3POS'], SB: [1, '2POS'], SD: [3, '3POS'], SE: [4, '3POS'], SH: [7, '2POS'], SI: [8, '3POS'], SK: [10, '3POS'], SL: [11, '3POS'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, S3: 6, S4: 7, Ext1: 8, Ext2: 9, L1: 10, L2: 11, 'Slider left': 12, 'Slider right': 13 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11, 12: 12, 13: 13 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], P3: ['S3', 'assumed'], P4: ['S4', 'assumed'], SL1: ['L1', 'assumed'], SL2: ['L2', 'assumed'], SL3: ['Slider left', 'assumed'], SL4: ['Slider right', 'assumed'] },
};

// The XE RS: four external stick inputs before L1, L2 and the side sliders
const SOURCES_XERS = {
    switches: { SA: [0, '3POS'], SB: [1, '2POS'], SD: [3, '3POS'], SE: [4, '3POS'], SH: [7, '2POS'], SI: [8, '3POS'], SK: [10, '3POS'], SL: [11, '3POS'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, S3: 6, S4: 7, Ext1: 8, Ext2: 9, 'Ext L. H. Stick': 10, 'Ext L. V. Stick': 11, 'Ext R. H. Stick': 12, 'Ext R. V. Stick': 13, L1: 14, L2: 15, 'Slider left': 16, 'Slider right': 17 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11, 12: 12, 13: 13, 14: 14, 15: 15, 16: 16, 17: 17 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], P3: ['S3', 'assumed'], P4: ['S4', 'assumed'], SL1: ['L1', 'assumed'], SL2: ['L2', 'assumed'], SL3: ['Slider left', 'assumed'], SL4: ['Slider right', 'assumed'] },
};

const SOURCES_TWXLITE = {
    switches: { SA: [0, '3POS'], SB: [1, '3POS'], SC: [2, '2POS'], SD: [3, '2POS'], SE: [4, 'TOGGLE'], SF: [5, 'TOGGLE'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, 'Slider left': 4, 'Slider right': 5 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5 },
    keys: { SL1: ['Slider left', 'assumed'], SL2: ['Slider right', 'assumed'] },
};

const SOURCES_X14 = {
    switches: { SA: [0, '3POS'], SB: [1, '3POS'], SC: [2, '3POS'], SD: [3, '3POS'], SE: [4, 'TOGGLE'], SF: [5, '2POS'], SG: [6, 'TOGGLE'], SH: [7, 'TOGGLE'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, Ext1: 6, Ext2: 7, 'Slider left': 8, 'Slider right': 9 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], SL1: ['Slider left', 'assumed'], SL2: ['Slider right', 'assumed'] },
};

// The KAVAN V15: SE a 2-position switch, SF a push button (the X14 the other way round)
const SOURCES_V15 = {
    switches: { SA: [0, '3POS'], SB: [1, '3POS'], SC: [2, '3POS'], SD: [3, '3POS'], SE: [4, '2POS'], SF: [5, 'TOGGLE'], SG: [6, 'TOGGLE'], SH: [7, 'TOGGLE'] },
    analogs: { Rudder: 0, Elevator: 1, Throttle: 2, Aileron: 3, S1: 4, S2: 5, Ext1: 6, Ext2: 7, 'Slider left': 8, 'Slider right': 9 },
    analogIndex: { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9 },
    keys: { P1: ['S1', 'assumed'], P2: ['S2', 'assumed'], SL1: ['Slider left', 'assumed'], SL2: ['Slider right', 'assumed'] },
};

export const ETHOS_BOARDS = deepFreeze({
    X18: target('x18', 'FCC', 7796883, '0a6c870b673015581c525805862f2aec4ca08bf5ee2007e372fcda10bbbc7241',
        '02df1496b834df5ed63ae31962e8e3c56264b23d17b29a65f1efec314b26b188', '4a623e0bb1289ead157e83050e8d13ae1066859651ddb59bd7627875d5c0416b', SOURCES_X18),
    X18S: target('x18', 'FCC', 7797021, '9d0b2733095751e11771ddabdf726a85d79339e4403260ae50a5503d3185265b',
        'a001eca328feb27b4b48106e87e8a97be98b67b99b9756c2b3a08a6abdb25308', '6d45e4743754795b8cf6c66406e5bc347cd3aae3b6f98823c4c6fda7e0311645', SOURCES_X18),
    X18R: target('x18', 'FCC', 9536636, 'd0ce6ecb90a1b087de5b2c45d94325f185be2efc7c7577d56702552d57d0b735',
        '3d3e3dc5520a835b71005457d3c5c50abdaffaa485a8eee43a48b29668eae159', '0cc0afaa6457480f7f1fcbdb1d12d45eaad37374b339b388d62c2f544bced8bb', SOURCES_X18),
    X18RS: target('x18', 'FCC', 9536581, '6a4a75e002d7b1456a7aa825318fd631478851c2ac3cea81b29f0275cc47b586',
        'b059b6d916f61aa8676ec1e87ace4c45ea77e9ac6293ac5332af015d0595463c', 'a921cee0de6f0357cce65547b420c40b72fcfc7b1f01ccbf5e6874df3ccca04e', SOURCES_X18),
    X20PRO: target('x20pro', 'FCC', 9131077, '62ce51d69607e376e2b8630aaf01576a9e454332433460235e992dcd085c95b7',
        'bd89aa8e02fc80a2de3b5e06e95091aff72e55643f4cd3ff288eb2ff786b6c74', '25c8c47396b61de87800cd7b8db00a3f0976076cc0d1fc7abca8664d5d8119b8', SOURCES_X20PRO),
    X20PROAW: target('x20proaw', 'FCC', 9132553, '3d4b2643b2ce713d3f5aac511b3e4922052e3e5b30af01ef355412911b661cf2',
        'a45967fb17c2608ae8239a5c83fa0c8976d0914d2df6c1fa6a3bf68e5f31136e', '3872cf14666d033c0942fb42b7678a9b4edba327783cc815586ae8e1d4cc9b18', SOURCES_X20PROAW),
    X20: target('x20', 'FCC', 9091278, 'f90f0e588ce54efb0594cf33c25e4e64fac9fb4a40dbcc0267fa0a1dc3f437c4',
        '134dd55439026df4f0b962eab631f79bdadedc6ddb021227fc9aa9861ccb322c', '7d9cad2f71d86bdc200051e28e9ef1755ed3d91592c81ab94ce05866ad1293be', SOURCES_X20),
    X20S: target('x20', 'FCC', 9089555, '06bb29957774eb82f938db47e0e27ec2f5c7d83e8c4167ef079b93ace48cfe77',
        'f4a1c3f956ccd00f35a8ba1d8e09d3bd3f57762b060fa8b77f81df727c1a0c3d', '7d9090c8a28f3b01dba569e0cdc31aad065ef0229312ff70d64fee11da11f9d3', SOURCES_X20),
    X20HD: target('x20', 'FCC', 9102718, '4aef03bb7945bfa5ddd21a1a75240b97ba745eb972e5d003bc2a727430b13d3d',
        '3f47e19959a3b29183cff62b69dd8d31f3534ffee9564269c996e6ebf82738e6', 'b2e961266360e28537c0ce2b42c6b7d09780deaf2bdb3e8891b84cf7156a7338', SOURCES_X20),
    X20SHD: target('x20', 'FCC', 9099149, 'be00a2329debf8ae2fdf2018dade01f001c0cc665c4f02af835f202bfd0f3ee5',
        'f956e8fbc4d00926f98d7455d3a5c9b2a9a0c94389b0aad3cf93fd74d4c63455', '811273cc8a9c17ef20a335cf66eee8dfd2f49022167908e1890cafe73a0128a7', SOURCES_X20),
    X20R: target('x20r', 'FCC', 9128362, '27431007856364e0d2ff281a8a9fb2bd28d513b54e9dea7fc57b5f81b4d4f9b9',
        'e3c138af145c252a089aa7edce8df01368f15004931f0f2a155f11b4ae0375b6', 'f9d9ca3d46ccb4bb2f52f6d2e6532801233faa62ad2db391b41ff2aa208a5146', SOURCES_X20R),
    X20RS: target('x20r', 'FCC', 9135962, 'a86bcb733eee93d173420f0b7a5e609f92281e8fb1d063bcbb057e255716dffc',
        'cd3aa0403163a71fcab5800dd770634a92461e90e0cd6c27a99d28fce3749ba6', '6cb43cbafcc9d66f956489500e1b46601482ee468a59d11c8f94b6493b52b65e', SOURCES_X20R),
    XE: target('xe', 'FCC', 9181401, '560052d122cb9c35bd851a3eb3871186e2426334db925aae4141864121ffd3f5',
        '710c238d63c04adb23818c860bb32295f6bcfbff9aff9157fa31c2907db8d294', '610dda87515e30ad78b5d94a4895ff22e4ebf72eb25cf1d9815682bb48f133f9', SOURCES_XE),
    XES: target('xe', 'FCC', 9176034, '160044a7ec19bdbbf9047172466e4c6b0b1de02c7b8aaa17feec185322673efb',
        '276cc4706478147cfe68b228e2fb4a4965cd89f57851b48c749b68adbcdc0c5f', '43c6c857c86c6ae994673827b1f735f9e2e000a05e9d63d91495256744e733b8', SOURCES_XE),
    XERS: target('xe', 'FCC', 9196475, 'b25f03e7c8ad11ac2c5c0d21656d1fa1af3a522b9722b4d9eaa4ea85b121695c',
        'ae5ea3c551f43645bcf272e1ce89580670386659b48f7f12def4d2bf3e944044', '16eefc32159ce18707ed27c31bbbc0b3c9f8b18f1b773147192620e9c97aa036', SOURCES_XERS),
    XERSHD: target('xe', 'FCC', 9208162, '9b819d88a2f9bf74fe75538f5104d938f71aaa5178c5007a662e10e2b7400899',
        'df6b25a9ef20ca8f85ce39b4416e7ce5c845383fd776918053f97841d3599ff9', '10db81842693db72084d0a7a5f9815521d9a407d0792871d87c5867dff993c7f', SOURCES_XERS),
    TWXLITE: target('twxlite', 'FCC', 7760281, 'aefe4054c5cf782c8c104b8d668d98e8a8bd2999544a620b61a22edbe7ec2c7e',
        '614cb4f6098d9dfe6db2e0a313fd3ed9f357804c2554f20e70429c7dc2d8eaaa', 'db31ddf11bbaed5f7a1ec23ab728fbaf440f82f3a13c0c4fae2ccf73dc4aedff', SOURCES_TWXLITE),
    TWXLITES: target('twxlite', 'FCC', 7777933, '8b5c132dd35222f9a136a4718358c0eacc837d504f2d6f3a46ae437ab4608023',
        '3dfbb87828f580f454e5320b10fd74e4f1f6186e4bd904fd46c325042811ca81', '4f7a3679447c8336e2060466fe6c0a2ed2bcb43d84d7cd683a6ac721ce9e8ccf', SOURCES_TWXLITE),
    TWXLITERII: target('twxlite', 'FCC', 9520946, 'e8731304a58206430073c171fd59d7d287930f5a1c06b9a3a019ef57a6b714c8',
        '996ce0e715b67a5ca8bad6fa968330d4c7c5c301100221b3a3570f24ca0b1b8a', '8e5fcfe634942ca38228d4e221ff4432481700aef62ccd93c83d9c616948c9b8', SOURCES_TWXLITE),
    TWXLITEP: target('twxlite', 'EU', 7770678, '59a5aee81b837e617294a01350cdd8d97cbda42e20d5dfdd61a5e0fd732bbc46',
        '20c52f656a0ceb14594d3e9f4dc1b82e94b0d995a211160bec3f11db0af4fed2', '818043dee339a03ac21f020905f537ffbdc5f53fc52bed4627d7e6a7ca84bd41', SOURCES_TWXLITE),
    X14: target('x14', 'FCC', 8122755, 'b9162d0dadb38f602c3169237e08604d7e4aeaa6b402f81c7f24fd902e977d2a',
        '4f8d8b243c0460bb6d4f5916fbb8c2d146c7d0f9e8ee88550adea334d50f5a83', '72e41a4e5b79b318f23b61a246931b30def6f7daa63e126cf559e981052ee339', SOURCES_X14),
    X14S: target('x14', 'FCC', 8152835, '7010ebe681fd761180c885316fc7bc113d8c51f5d7ddd7d22386afe56277f5d4',
        'e584e2e12cc4cbc1c3faa60c0226e97f6b69f3b4b5c172bb05f193922e29152f', 'fbdea29243c2ebcdaac3a67d14ccef89595cecea0c5a54ee8d2721370b781403', SOURCES_X14),
    X14RS: target('x14', 'FCC', 8213437, 'd8c285954f8815ed712f0581530060b459a7eb7739ee7d13a4633845882843d1',
        'ddab3cc21dce54cac918573159ce148297570e6593fd3e10ae4c40536d4af808', 'e2dfcc36841b36859e2eee029ab75959597ba6c7f8dc198b9c206235413136fb', SOURCES_X14),
    T14: target('x14', 'FCC', 8124383, '6566d9ec4283f1a434723ea14b66662d90a7a70a556ec74d5952fbb48587451f',
        '5b70350304ab6ffc68849b8788f0389e3602663c0a72b800a36445aa0f9167f4', '93e5cd708788cc5e3d979f52ab17ecf7f64b66dac91981fa89e6a0a80db64c3b', SOURCES_X14),
    V15: target('kavan_v15', 'FCC', 8153392, '6b90fead15c5f23b3f4ab56584c5907b19765cc6eba3b0a13a6c0716b3c9350c',
        'b3be2164890bf2976346e71bd6b37cfdb87ac64d35db2d4e36b00f4ccd61572e', 'ffc89c907f6828c5af0d19d9f6fd3468a316c869b90bdce017be1727dfd7a698', SOURCES_V15),
    V20: target('kavan_v20', 'FCC', 9103413, '683b9ab548826dfe65cb780dad3081e05e62632c5ae22dd5cca22aa24520ea9e',
        'e94dc4bb959ece49baeaabe72f2aae84e8e8735f8ffbf9c754551d3a5ef8cb95', 'bbd9d9d6958f2475a7f202e7e760e98a9ff9ea77444ede3f654a7e6ec21ce54e', SOURCES_X20R),
    V20PRO: target('kavan_v20', 'FCC', 9106627, '7daec7ad7db4b4d2be4dd2d943a41e25c40f55d0c542e66da16835b28e89e5af',
        '109a216f268e1effbb163e8a94725cf652685275880381dc949e2b84d7d9692f', 'df15fc32e72ed2e7fd159102e1880b312287d0a7dcf46dcfea73e5928f4aa0d3', SOURCES_X20R),
});

const TARGET_NAME = /^[A-Z0-9]+$/;

export function ethosBoard(name) {
    return TARGET_NAME.test(String(name)) && Object.hasOwn(ETHOS_BOARDS, name) ? ETHOS_BOARDS[name] : null;
}

// Fixed download address of a target's simulator; null for a target not in the table
export function ethosAssetUrl(name) {
    const board = ethosBoard(name);
    return board ? `${ETHOS_ASSET_BASE}/${ETHOS_RELEASE}/${name}-${board.region}-WebSimulator.zip` : null;
}

// The two files of the asset: <TARGET>_<REGION>.js and .wasm
export function ethosSimulatorFiles(name) {
    const board = ethosBoard(name);
    if (!board) return null;
    const stem = `${name}_${board.region}`;
    return { glue: `${stem}.js`, wasm: `${stem}.wasm` };
}

// Targets of a row: usable (a measured source table) in table order, and the rest. A model file is made for one target
// (measured with the 26.2.1 simulators: the same model JSON gives X20 and X20S files that differ in a header byte),
// so the pilot picks the exact target whenever a row has more than one.
export function ethosRowTargets(rowId) {
    const all = Object.keys(ETHOS_BOARDS).filter((name) => ETHOS_BOARDS[name].row === rowId);
    const usable = all.filter((name) => ETHOS_BOARDS[name].sources);
    return { all, usable, missing: all.filter((name) => !ETHOS_BOARDS[name].sources) };
}

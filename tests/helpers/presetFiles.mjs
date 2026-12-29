// Builders of hand-written EdgeTX preset files (tests/radio-setup-presets.test.mjs). Hand-written, not made with the
// generator.

export const crlf = (lines) => lines.join('\r\n') + '\r\n';
export const mix = (ch, src, weight, extra = []) => [' -', `   destCh: ${ch}`, `   srcRaw: "${src}"`, ...extra.filter((e) => e.startsWith('   mltpx')), `   weight: ${weight}`, ...extra.filter((e) => e.startsWith('   swtch'))];
export const repl = (ch, weight, sw) => mix(ch, 'MAX', weight, ['   mltpx: REPL', `   swtch: "${sw}"`]);
export const lim = (ch, name) => [`   ${ch}:`, `      name: "${name}"`];

// Button chain of the Pocket (IFWG stage 2, L23-L35): safe = L24 = (SA not Down AND throttle down (L6), AND switch not
// armed (L12)) AND no re-arm window (L17); release after <= 1.5 s reset timer 1, a tone at 1.5 / 3.0 / 4.5 / 6.0 s,
// release within 1.5-3.0 s OSD menu (0.5 s), 3.0-4.5 s save (1 s), 4.5-6.0 s mission (1 s), the override on
// AND(window, safe). Override values per channel of AETR: menu A 0 E 100 T 0 R -100, save 100 -100 -100 -100, mission
// 100 100 -100 0.
export const lsLine = (i, func, def, andsw, duration) => [`   ${i}:`, `      func: ${func}`, `      def: "${def}"`,
    ...(andsw ? [`      andsw: "${andsw}"`] : []), ...(duration ? [`      duration: ${duration}`] : [])];
export const fnLine = (i, swtch, func, def) => [`   ${i}:`, `      swtch: "${swtch}"`, `      func: ${func}`, `      def: "${def}"`];
export const POCKET_CHAIN_LS = (b) => [
    ...lsLine(22, 'FUNC_AND', '!SA2,L6', '!L12'), ...lsLine(23, 'FUNC_AND', 'L23,!L17'),
    ...lsLine(24, 'FUNC_EDGE', `${b},0,15`, 'L24'),
    ...lsLine(25, 'FUNC_EDGE', `${b},15,<`, 'L24'), ...lsLine(26, 'FUNC_EDGE', `${b},15,30`, 'L24', 5), ...lsLine(27, 'FUNC_AND', 'L27,L24'),
    ...lsLine(28, 'FUNC_EDGE', `${b},30,<`, 'L24'), ...lsLine(29, 'FUNC_EDGE', `${b},30,45`, 'L24', 10), ...lsLine(30, 'FUNC_AND', 'L30,L24'),
    ...lsLine(31, 'FUNC_EDGE', `${b},45,<`, 'L24'), ...lsLine(32, 'FUNC_EDGE', `${b},45,60`, 'L24', 10), ...lsLine(33, 'FUNC_AND', 'L33,L24'),
    ...lsLine(34, 'FUNC_EDGE', `${b},60,<`, 'L24'),
];
export const POCKET_CHAIN_FN = [
    ...fnLine(0, 'L25', 'RESET', 'Tmr1,1'),
    ...fnLine(1, 'L26', 'PLAY_SOUND', 'Bp1,1,1x'),
    ...fnLine(2, 'L28', 'OVERRIDE_CHANNEL', '0,0,1'), ...fnLine(3, 'L28', 'OVERRIDE_CHANNEL', '1,100,1'),
    ...fnLine(4, 'L28', 'OVERRIDE_CHANNEL', '2,0,1'), ...fnLine(5, 'L28', 'OVERRIDE_CHANNEL', '3,-100,1'),
    ...fnLine(6, 'L29', 'PLAY_SOUND', 'Bp2,1,1x'),
    ...fnLine(7, 'L31', 'OVERRIDE_CHANNEL', '0,100,1'), ...fnLine(8, 'L31', 'OVERRIDE_CHANNEL', '1,-100,1'),
    ...fnLine(9, 'L31', 'OVERRIDE_CHANNEL', '2,-100,1'), ...fnLine(10, 'L31', 'OVERRIDE_CHANNEL', '3,-100,1'),
    ...fnLine(11, 'L32', 'PLAY_SOUND', 'Bp3,1,1x'),
    ...fnLine(12, 'L34', 'OVERRIDE_CHANNEL', '0,100,1'), ...fnLine(13, 'L34', 'OVERRIDE_CHANNEL', '1,100,1'),
    ...fnLine(14, 'L34', 'OVERRIDE_CHANNEL', '2,-100,1'), ...fnLine(15, 'L34', 'OVERRIDE_CHANNEL', '3,0,1'),
    ...fnLine(16, 'L35', 'PLAY_SOUND', 'Wrn1,1,1x'),
];

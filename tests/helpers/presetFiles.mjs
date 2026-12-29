// Builders of hand-written EdgeTX preset files (tests/radio-setup-presets.test.mjs). Hand-written, not made with the
// generator.

export const crlf = (lines) => lines.join('\r\n') + '\r\n';
export const mix = (ch, src, weight, extra = []) => [' -', `   destCh: ${ch}`, `   srcRaw: "${src}"`, ...extra.filter((e) => e.startsWith('   mltpx')), `   weight: ${weight}`, ...extra.filter((e) => e.startsWith('   swtch'))];
export const repl = (ch, weight, sw) => mix(ch, 'MAX', weight, ['   mltpx: REPL', `   swtch: "${sw}"`]);
export const lim = (ch, name) => [`   ${ch}:`, `      name: "${name}"`];

// Button chain of the Pocket (IFWG stage 2, L20-L32): safe = L21 = (SA not Down AND throttle down (L6), AND switch not
// armed (L12)) AND no re-arm window (L7); release after <= 1.5 s reset timer 1, a tone at 1.5 / 3.0 / 4.5 / 6.0 s,
// release within 1.5-3.0 s OSD menu (0.5 s), 3.0-4.5 s save (1 s), 4.5-6.0 s mission (1 s), the override on
// AND(window, safe). Override values per channel of AETR: menu A 0 E 100 T 0 R -100, save 100 -100 -100 -100, mission
// 100 100 -100 0.
export const lsLine = (i, func, def, andsw, duration) => [`   ${i}:`, `      func: ${func}`, `      def: "${def}"`,
    ...(andsw ? [`      andsw: "${andsw}"`] : []), ...(duration ? [`      duration: ${duration}`] : [])];
export const fnLine = (i, swtch, func, def) => [`   ${i}:`, `      swtch: "${swtch}"`, `      func: ${func}`, `      def: "${def}"`];
export const POCKET_CHAIN_LS = (b) => [
    ...lsLine(19, 'FUNC_AND', '!SA2,L6', '!L12'), ...lsLine(20, 'FUNC_AND', 'L20,!L7'),
    ...lsLine(21, 'FUNC_EDGE', `${b},0,15`, 'L21'),
    ...lsLine(22, 'FUNC_EDGE', `${b},15,<`, 'L21'), ...lsLine(23, 'FUNC_EDGE', `${b},15,30`, 'L21', 5), ...lsLine(24, 'FUNC_AND', 'L24,L21'),
    ...lsLine(25, 'FUNC_EDGE', `${b},30,<`, 'L21'), ...lsLine(26, 'FUNC_EDGE', `${b},30,45`, 'L21', 10), ...lsLine(27, 'FUNC_AND', 'L27,L21'),
    ...lsLine(28, 'FUNC_EDGE', `${b},45,<`, 'L21'), ...lsLine(29, 'FUNC_EDGE', `${b},45,60`, 'L21', 10), ...lsLine(30, 'FUNC_AND', 'L30,L21'),
    ...lsLine(31, 'FUNC_EDGE', `${b},60,<`, 'L21'),
];
export const POCKET_CHAIN_FN = [
    ...fnLine(0, 'L22', 'RESET', 'Tmr1,1'),
    ...fnLine(1, 'L23', 'PLAY_SOUND', 'Bp1,1,1x'),
    ...fnLine(2, 'L25', 'OVERRIDE_CHANNEL', '0,0,1'), ...fnLine(3, 'L25', 'OVERRIDE_CHANNEL', '1,100,1'),
    ...fnLine(4, 'L25', 'OVERRIDE_CHANNEL', '2,0,1'), ...fnLine(5, 'L25', 'OVERRIDE_CHANNEL', '3,-100,1'),
    ...fnLine(6, 'L26', 'PLAY_SOUND', 'Bp2,1,1x'),
    ...fnLine(7, 'L28', 'OVERRIDE_CHANNEL', '0,100,1'), ...fnLine(8, 'L28', 'OVERRIDE_CHANNEL', '1,-100,1'),
    ...fnLine(9, 'L28', 'OVERRIDE_CHANNEL', '2,-100,1'), ...fnLine(10, 'L28', 'OVERRIDE_CHANNEL', '3,-100,1'),
    ...fnLine(11, 'L29', 'PLAY_SOUND', 'Bp3,1,1x'),
    ...fnLine(12, 'L31', 'OVERRIDE_CHANNEL', '0,100,1'), ...fnLine(13, 'L31', 'OVERRIDE_CHANNEL', '1,100,1'),
    ...fnLine(14, 'L31', 'OVERRIDE_CHANNEL', '2,-100,1'), ...fnLine(15, 'L31', 'OVERRIDE_CHANNEL', '3,0,1'),
    ...fnLine(16, 'L32', 'PLAY_SOUND', 'Wrn1,1,1x'),
];

/**
 * Helpers for the basic functions of the wizard's models (js/radioSetup/edgetxBasics.js):
 *   withoutBasics(yaml)  the same model text without them
 *   simulate(yaml, ...)  a small replica of the EdgeTX logical switch semantics, written from
 *                        EdgeTX v2.12.6 radio/src/switches.cpp and mixer.cpp, NOT from
 *                        the generator: memories per flight mode, 10 ms passes, logical switches in number order, STICKY memory changed only
 *                        in the 100 ms tick from the results of the last pass, power on with every memory 0.
 */
import { parseEdgetxYaml } from '../../js/radioSetup/edgetxRead.js';

const BASIC_BLOCKS = ['timers', 'flightModeData', 'switchWarning'];

// Removes the blocks above, the basic logical switches (they come last: from the first "Thr,-98", which no other
// logical switch of the generators uses), the arm announcements (the last special functions, "armed" / "disarm"),
// and the two "REPL" lines of the arm lock behind the ARM switch line. Empty logicalSw / customFn blocks go as well.
export function withoutBasics(yaml) {
    const eol = yaml.includes('\r\n') ? '\r\n' : '\n';
    const lines = yaml.split(eol).slice(0, -1);       // the text ends with eol
    // top-level blocks: [name, [lines]]
    const blocks = [];
    for (const l of lines) {
        if (/^\S/.test(l)) blocks.push([l.replace(/:.*$/, ''), [l]]);
        else blocks[blocks.length - 1][1].push(l);
    }
    // entries "   <n>:" of an index map, each with its lines
    const entries = (body) => body.slice(1).reduce((list, l) => {
        if (/^ {3}\d+:$/.test(l)) list.push([l]);
        else list[list.length - 1].push(l);
        return list;
    }, []);
    const out = [];
    for (const [name, body] of blocks) {
        if (BASIC_BLOCKS.includes(name)) continue;
        if (name === 'logicalSw' || name === 'customFn') {
            let list = entries(body);
            if (name === 'logicalSw') {
                const first = list.findIndex((e) => e.includes('      def: "Thr,-98"'));
                if (first >= 0) list = list.slice(0, first);
            } else {
                list = list.filter((e) => !e.some((l) => /^ {6}def: "(armed|disarm),/.test(l)));
            }
            if (list.length) out.push(body[0], ...list.flat());
            continue;
        }
        out.push(...body);
    }
    const text = out.join(eol) + eol;
    // the lock lines on destCh 4: srcRaw MAX, weight, swtch the ARM position; srcRaw the ARM switch, weight 100, swtch "L.."
    return text.replace(new RegExp(` -${eol} {3}destCh: 4${eol} {3}srcRaw: "MAX"${eol} {3}mltpx: REPL${eol} {3}weight: -?\\d+${eol} {3}swtch: "S\\w\\d"${eol}`
        + ` -${eol} {3}destCh: 4${eol} {3}srcRaw: "S\\w"${eol} {3}mltpx: REPL${eol} {3}weight: 100${eol} {3}swtch: "L\\d+"${eol}`), '');
}

const RESX = 1024;
const pct = (p) => Math.round((p * RESX) / 100);           // calc100toRESX for the numbers used here

// simulate(yaml, { restore: [L numbers] restored as set after an unexpected shutdown, period: ms between two mixer runs })
// A run reads the inputs and sends the channels; the logical switches and special functions only follow in a run in which
// the 10 ms clock has moved on (mixer_task.cpp:228-251, mixer.cpp:774-775, 1229), 4 ms without an RF module and as fast as the
// module asks (mixer_scheduler.h:28-32). Default 10: every run is a pass.
// Returns a runner: step(env) runs one mixer run (and the 100 ms tick behind it when due) and returns
// { ls: [bool per L1..], ch: [mixer value per channel], out: [value sent per channel, overrides applied], ch5,
//   fm: active flight mode, timer: seconds, gv: [global variables], sounds: [PLAY_SOUND / PLAY_TRACK names started
//   in this pass], overrides: { channel index: % } }.
// env = { switches: { SF: 'up' | 'mid' | 'down' }, Thr: throttle stick %, knobs: { P1: % }, trims: { TrimThrUp:
// true } }; a switch not named is Up, a knob not named at -40 % (the step of the default OSD layout of the presets),
// a trim button not named released.
// IFWG stage 2, from EdgeTX v2.12.6:
//   EDGE "<sw>,t1,t2|<|-" (yaml_datastructs_funcs.cpp:2240-2256): in the 100 ms tick (switches.cpp:1084-1106) the
//     memory is false, then with the switch on: true when "<" and the time held == t1, the time + 1; with it off:
//     true when the time held > t1 and (no t2 or <= t2), the time 0. The AND switch does not touch the memory
//     (switches.cpp:494-497), only the result; a duration then holds the result as for every function
//     (switches.cpp:624-659, no delay for EDGE).
//   special functions after the mixer, every 10 ms (mixer.cpp:1230-1243, functions.cpp:160-310): OVERRIDE_CHANNEL
//     replaces the output of the channel by calc100toRESX(value), ahead of the limits (mixer.cpp:267-274), and is
//     gone in the pass its switch goes off; ADJUST_GVAR Cst sets the value while on, IncDec adds its step once when
//     its switch comes on and stays inside the variable's min / max (functions.cpp:280-301); RESET Tmr1 sets the
//     timer to 0; PLAY_SOUND / PLAY_TRACK start when their switch comes on.
//   a global variable as source of a value comparison compares as it is, without the % scaling (switches.cpp:556-557);
//   the trim buttons are switches whatever the trim mode (switches.cpp:718-721); flight mode: the lowest number
//   (1..8) with a true switch, else 0.
// Mixer (mixer.cpp:877-1081, simplified to what the generators write): per channel the lines in order, a line whose
// switch is off is skipped, the first active line sets, REPL replaces, else adds; source value x weight / 100;
// sources: a switch (-1024 / 0 / 1024, 2-pos Up / Down = -1024 / 1024), MAX 1024, Thr the stick, other sticks 0.
const POS = { up: 0, mid: 1, down: 2 };
export function simulate(yaml, { restore = [], period = 10 } = {}) {
    const model = parseEdgetxYaml(yaml);
    const lsMap = model.get('logicalSw') || new Map();
    const count = Math.max(0, ...[...lsMap.keys()].map(Number).map((i) => i + 1));
    const defs = Array.from({ length: count }, (_, i) => {
        const e = lsMap.get(String(i));
        if (!e) return { func: 'FUNC_NONE' };
        const [a, b] = String(e.get('def')).split(',');
        return { func: e.get('func'), a, b, andsw: e.get('andsw') || null, delay: Number(e.get('delay') || 0), duration: Number(e.get('duration') || 0) };
    });
    // delay / duration context (switches.cpp:624-659): timerState START / DELAY / ENABLE, timer in 0.1 s ticks
    //   state:  lsw[].state, results of the last pass
    //   sticky: STICKY lastValue { state, last }; power on 0/0 (logicalSwitchesReset), restored: state = lsState, last 0
    //   edge:   EDGE memory { state, duration } (ls_stay_struct), power on 0
    // one set per flight mode (lswFm); restored only in that of flight mode 0 (switches.cpp:475-483, mixerCurrentFlightMode
    // is 0 then)
    const memory = (restored) => ({
        ctx: defs.map(() => ({ timerState: 'START', timer: 0 })),
        state: new Array(count).fill(false),
        sticky: defs.map((d, i) => (d.func === 'FUNC_STICKY' ? { state: restored.includes(i + 1) ? 1 : 0, last: 0 } : null)),
        edge: defs.map((d) => (d.func === 'FUNC_EDGE' ? { state: false, duration: 0 } : null)),
    });
    defs.forEach((d, i) => {
        if (d.func !== 'FUNC_EDGE') return;
        const parts = String(lsMap.get(String(i)).get('def')).split(',');
        d.t1 = Number(parts[1]);
        d.t2 = parts[2] === '<' ? '<' : parts[2] === '-' ? null : Number(parts[2]);
    });
    const fnMap = model.get('customFn') || new Map();
    const functions = [...fnMap.keys()].map(Number).sort((a, b) => a - b).map((k) => {
        const f = fnMap.get(String(k));
        return { swtch: f.get('swtch'), func: f.get('func'), def: String(f.get('def')).split(',') };
    });
    let fnActive = functions.map(() => false);           // functionsContext.activeSwitches of the last evaluation
    // global variables: values (flight mode 0 for all, none of the generators writes values per flight mode), min / max
    const gvarMap = model.get('gvars') || new Map();
    const gvars = new Array(9).fill(0);
    const gvarLimits = Array.from({ length: 9 }, (_, i) => {
        const g = gvarMap.get(String(i));
        return g ? [Number(g.get('min') ?? 0) - 1024, 1024 - Number(g.get('max') ?? 0)] : [-1024, 1024];
    });
    const mixes = model.get('mixData').map((m) => ({
        ch: Number(m.get('destCh')), src: m.get('srcRaw'), weight: Number(m.get('weight') ?? 100),
        repl: m.get('mltpx') === 'REPL', swtch: m.get('swtch') || null,
    }));
    const fms = model.get('flightModeData') || new Map();
    const modes = [1, 2, 3, 4, 5, 6, 7, 8].filter((i) => fms.has(String(i)) && fms.get(String(i)).has('swtch'));
    const lswFm = Object.fromEntries([0, ...modes].map((i) => [i, memory(i === 0 ? restore : [])]));
    let { ctx, state, sticky, edge } = lswFm[0];          // of the active flight mode
    let lastFm = null;                                    // lastFlightMode, 255 at power on
    const timer = (model.get('timers') || new Map()).get('0');
    let clock = 10 - period;                              // ms; the first run computes everything
    let tenths = 0;                                       // 10 ms steps since the last tick (s_cnt_100ms)
    let seconds = 0;
    let last = { overrides: {}, sounds: [] };
    let exChans = [];                                     // ex_chans: the mixer values of the last run

    const position = (env, name) => POS[(env.switches || {})[name] || 'up'];
    const sw = (name, env) => {
        if (name === 'ON') return true;
        if (name.startsWith('!')) return !sw(name.slice(1), env);
        if (/^Trim(Rud|Ele|Thr|Ail)(Left|Right|Down|Up)$/.test(name)) return Boolean((env.trims || {})[name]);
        const l = /^L(\d+)$/.exec(name);
        if (l) return state[Number(l[1]) - 1];
        // a button of the GX12's group, SW12..SW62: env.group = the lit one, 1..6 (default 1)
        const button = /^SW([1-6])2$/.exec(name);
        if (button) return (env.group ?? 1) === Number(button[1]);
        const s = /^(S[A-Z])([0-2])$/.exec(name);
        if (s) return position(env, s[1]) === Number(s[2]);
        throw new Error(`simulate: unknown switch ${name}`);
    };
    const switchValue = (env, name) => {
        const p = position(env, name);
        const pos = (env.switches || {})[name] || 'up';
        if (pos === 'mid') return 0;
        return p === 0 ? -RESX : RESX;
    };
    const sourceValue = (src, env) => {
        if (src === 'MAX') return RESX;
        if (src === 'Thr') return pct(env.Thr);
        if (['Ail', 'Ele', 'Rud'].includes(src)) return 0;
        if (/^S[A-Z]$/.test(src)) return switchValue(env, src);
        // the GX12's six front buttons (one source, -100 % button 1 ... +100 % button 6): % from env.GR1, default
        // button 1; no logical switch of the lock reads it
        if (src === 'GR1') return pct(env.GR1 ?? -100);
        if (/^(P|SL|EXT)\d$/.test(src)) return pct((env.knobs || {})[src] ?? -40);
        throw new Error(`simulate: unknown source ${src}`);
    };
    const value = (src, env) => {
        if (src === 'Thr') return pct(env.Thr);
        const c = /^ch\((\d+)\)$/.exec(src);
        if (c) return exChans[Number(c[1])] ?? 0;
        if (/^(P|SL|EXT)\d$/.test(src)) return pct((env.knobs || {})[src] ?? -40);
        throw new Error(`simulate: no value for ${src}`);
    };
    // value comparison: a global variable as it is, everything else against the % value scaled to 1024
    const compare = (d, env) => {
        const g = /^gv\((\d)\)$/.exec(d.a);
        const x = g ? gvars[Number(g[1])] : value(d.a, env);
        const y = g ? Number(d.b) : pct(Number(d.b));
        return d.func === 'FUNC_VPOS' ? x > y : x < y;
    };

    function evalPass(env) {
        defs.forEach((d, i) => {
            let r = false;
            if (d.func === 'FUNC_NONE' || (d.andsw && !sw(d.andsw, env))) r = false;
            else if (d.func === 'FUNC_AND') r = sw(d.a, env) && sw(d.b, env);
            else if (d.func === 'FUNC_OR') r = sw(d.a, env) || sw(d.b, env);
            else if (d.func === 'FUNC_STICKY') r = sticky[i].state === 1;
            else if (d.func === 'FUNC_EDGE') r = edge[i].state;
            else if (d.func === 'FUNC_VNEG' || d.func === 'FUNC_VPOS') r = compare(d, env);
            else throw new Error(`simulate: ${d.func}`);
            if (d.delay || d.duration) r = durationAndDelay(d, ctx[i], sticky[i], r);
            state[i] = r;            // in number order: a higher one sees this pass's result
        });
    }

    function durationAndDelay(d, c, stickyMemory, result) {
        if (result) {
            if (c.timerState === 'START') {
                c.timerState = 'DELAY';
                c.timer = d.delay;
            }
            if (c.timerState === 'DELAY') {
                if (c.timer) return false;
                c.timerState = 'ENABLE';
                c.timer = d.duration;
            }
            const on = d.duration === 0 || c.timer > 0;
            if (!on && stickyMemory) stickyMemory.state = 0;
            return on;
        }
        if (c.timerState === 'ENABLE' && d.duration > 0 && c.timer > 0) return true;
        c.timerState = 'START';
        c.timer = 0;
        return false;
    }

    function mix(env) {
        const ch = [];
        mixes.forEach((m, k) => {
            const first = k === 0 || mixes[k - 1].ch !== m.ch;
            if (first) ch[m.ch] = 0;
            if (m.swtch && !sw(m.swtch, env)) return;
            const v = (sourceValue(m.src, env) * m.weight) / 100;
            ch[m.ch] = m.repl ? v : ch[m.ch] + v;
        });
        return ch;
    }

    // mixer.cpp:1170-1193: the flight mode comes first in a run, from the switches as they are now and the logical switches of
    // the last pass; a change (no fade) copies them all to the new one, the first run after power on copies nothing
    function flightMode(env) {
        const fm = modes.find((i) => sw(fms.get(String(i)).get('swtch'), env)) || 0;
        if (fm !== lastFm) {
            if (lastFm !== null) lswFm[fm] = structuredClone(lswFm[lastFm]);
            ({ ctx, state, sticky, edge } = lswFm[fm]);
            lastFm = fm;
        }
        return fm;
    }

    // switches.cpp:1059-1112, the memories of every flight mode, from the results in the active one
    function tick(env) {
        Object.values(lswFm).forEach((memories) => tickOf(memories, env));
    }
    function tickOf(memories, env) {
        defs.forEach((d, i) => {
            if (d.func === 'FUNC_EDGE') {
                const m = memories.edge[i];
                m.state = false;
                if (sw(d.a, env)) {
                    if (d.t2 === '<' && m.duration === d.t1) m.state = true;
                    if (m.duration < 1000) m.duration++;
                } else {
                    // "<" never fires on release: its upper end is t1 - 1 (switches.cpp:1101, v3 = -1)
                    if (d.t2 !== '<' && m.duration > d.t1 && (d.t2 === null || m.duration <= d.t2)) m.state = true;
                    m.duration = 0;
                }
                return;
            }
            if (d.func !== 'FUNC_STICKY') return;
            const m = memories.sticky[i];
            const before = m.last;
            const now = sw(m.state ? d.b : d.a, env) ? 1 : 0;
            if (now !== before) {
                m.last ^= 1;
                if (!before) m.state = m.state ? 0 : 1;
            }
        });
        memories.ctx.forEach((c) => { if (c.timer) c.timer--; });
    }

    // the special functions in their order; returns { overrides, sounds }
    function evalFunctions(env) {
        const overrides = {};
        const sounds = [];
        const now = functions.map((f) => sw(f.swtch, env));
        functions.forEach((f, k) => {
            if (!now[k]) return;
            const rising = !fnActive[k];
            if (f.func === 'OVERRIDE_CHANNEL') overrides[Number(f.def[0])] = Number(f.def[1]);
            else if (f.func === 'RESET' && f.def[0] === 'Tmr1') seconds = 0;
            else if (f.func === 'PLAY_SOUND' || f.func === 'PLAY_TRACK') { if (rising) sounds.push(f.def[0]); }
            else if (f.func === 'ADJUST_GVAR') {
                const g = Number(f.def[0]);
                const [lo, hi] = gvarLimits[g];
                if (f.def[1] === 'Cst') gvars[g] = Number(f.def[2]);
                else if (f.def[1] === 'IncDec') { if (rising) gvars[g] = Math.min(hi, Math.max(lo, gvars[g] + Number(f.def[2]))); }
                else throw new Error(`simulate: ADJUST_GVAR ${f.def[1]}`);
            } else throw new Error(`simulate: ${f.func}`);
        });
        fnActive = now;
        return { overrides, sounds };
    }

    return {
        step(env) {
            const before = clock;
            clock += period;
            const steps = Math.floor(clock / 10) - Math.floor(before / 10);     // tick10ms
            const fm = flightMode(env);
            if (steps) evalPass(env);
            const ch = mix(env);
            last = steps ? evalFunctions(env) : { ...last, sounds: [] };
            const { overrides, sounds } = last;
            const out = ch.map((v, i) => (i in overrides ? pct(overrides[i]) : v));
            tenths += steps;
            if (tenths >= 10) {
                tenths -= 10;
                tick(env);
            }
            if (Math.floor(clock / 1000) > Math.floor(before / 1000) && timer && sw(timer.get('swtch'), env)) seconds++;
            exChans = ch;            // the next pass sees the values of this run (before the limits and overrides)
            return { ls: state.slice(), ch, out, ch5: ch[4], fm, timer: seconds, gv: gvars.slice(), sounds, overrides };
        },
        // n passes with the same input, the result of the last one
        hold(env, n) {
            let r;
            for (let i = 0; i < n; i++) r = this.step(env);
            return r;
        },
    };
}

// --- hand-written expected text of the basic functions, for the golden files ---------------------------------
// Written from the lock design in the header of edgetxBasics.js, not produced with the generator. For a model
// without tuning modes: base = index of the first basic logical switch (behind those the model had before),
// on = the ARM switch position (e.g. 'SF2'), manual / rth = the def of the window test on the MANUAL / RTH channel.
const lsEntry = (i, func, def, duration, delay) => [`   ${i}:`, `      func: ${func}`, `      def: "${def}"`, ...(delay ? [`      delay: ${delay}`] : []), ...(duration ? [`      duration: ${duration}`] : [])];
export function goldenLogical({ base = 0, on, manual, rth }) {
    const L = (k) => `L${base + k}`;              // L1 = the first basic one
    const lines = [
        ['FUNC_VNEG', 'Thr,-98'],                 // 1  throttle down
        ['FUNC_STICKY', `${L(9)},${L(10)}`],      // 2  flown
        ['FUNC_OR', `!${on},${L(4)}`],            // 3  switch off, or primed already
        ['FUNC_AND', `${L(3)},${L(1)}`],          // 4  primed: goes with the throttle
        ['FUNC_OR', `${L(4)},${L(2)}`],           // 5  primed or the re-arm window
        ['FUNC_OR', `${L(5)},${L(7)}`],           // 6  ... or armed already
        ['FUNC_AND', `${L(6)},${on}`],            // 7  armed
        ['FUNC_VPOS', 'Thr,-80'],                 // 8  throttle above 10 %
        ['FUNC_AND', `${L(7)},${L(8)}`, 0, 2],    // 9  airborne, 0.2 s
        ['FUNC_OR', `!${L(7)},${L(4)}`, 0, 50],   // 10 not armed in flight for 5 s
        ['FUNC_AND', `${L(2)},${L(7)}`],          // 11 flying -> timer
        manual,                                   // 12 MANUAL window
        rth,                                      // 13 RTH window
        ['FUNC_OR', `!${L(12)},${L(13)}`],        // 14 MANUAL does not fly (RTH beats MANUAL)
    ];
    return lines.flatMap(([func, def, duration, delay], k) => lsEntry(base + k, func, def, duration, delay));
}
// The same for ARM on a button pair (the GX12 core; edgetxBasics.js "ARM on a pair of push buttons"):
// pressed = the two pressed positions ('SA2', 'SG2'). 16 logical switches; the timer on L10, the stabilised flight mode
// on L16, CH5 MAX -100 and one line MAX REPL +100 on L7 (goldenPairLines).
export function goldenPairLogical({ base = 0, pressed: [a, b], manual, rth }) {
    const L = (k) => `L${base + k}`;
    const lines = [
        ['FUNC_VNEG', 'Thr,-98'],                 // 1  throttle down
        ['FUNC_AND', `${a},${b}`],                // 2  both pressed
        ['FUNC_AND', `!${L(2)},${L(1)}`],         // 3  ready: released, throttle down
        ['FUNC_STICKY', `${L(3)},!${L(1)}`],      // 4  primed, reset by throttle up
        ['FUNC_OR', `${L(4)},${L(13)}`],          // 5  primed or the re-arm window (rescue, 13)
        ['FUNC_AND', `${L(2)},${L(5)}`],          // 6  go
        ['FUNC_STICKY', `${L(6)},${L(2)}`],       // 7  armed: set by go, reset by the next press
        ['FUNC_VPOS', 'Thr,-80'],                 // 8  throttle above 10 %
        ['FUNC_AND', `${L(7)},${L(8)}`],          // 9
        ['FUNC_STICKY', `${L(9)},!${L(7)}`],      // 10 flying -> timer
        ['FUNC_AND', `${L(10)},!${L(7)}`, 50],    // 11 fell
        ['FUNC_AND', `!${L(2)},${L(11)}`],        // 12 quick: released inside the window
        ['FUNC_STICKY', `${L(12)},!${L(11)}`],    // 13 rescue
        manual,                                   // 14 MANUAL window
        rth,                                      // 15 RTH window
        ['FUNC_OR', `!${L(14)},${L(15)}`],        // 16 MANUAL does not fly
    ];
    return lines.flatMap(([func, def, duration], k) => lsEntry(base + k, func, def, duration));
}
export const goldenPairLines = (base = 0) => [' -', '   destCh: 4', '   srcRaw: "MAX"', '   weight: -100',
    ' -', '   destCh: 4', '   srcRaw: "MAX"', '   mltpx: REPL', '   weight: 100', `   swtch: "L${base + 7}"`];
export const goldenPairTimer = (name, base = 0) => ['timers:', '   0:', `      swtch: "L${base + 10}"`, '      mode: ON', `      name: "${name}"`];
export const goldenPairFlightModes = (name, base = 0) => ['flightModeData:', '   0:', '      name: "Manual"', '   1:', '      trim:',
    ...[0, 1, 2, 3].flatMap((t) => [`         ${t}:`, '            mode: 31']), `      name: "${name}"`, `      swtch: "L${base + 16}"`];
// on = the ARM switch position ('SF2'): the disarm value in it, the switch itself while armed
export const goldenLockLines = (on, weight, base = 0) => [' -', '   destCh: 4', '   srcRaw: "MAX"', '   mltpx: REPL', `   weight: ${weight}`, `   swtch: "${on}"`,
    ' -', '   destCh: 4', `   srcRaw: "${on.slice(0, 2)}"`, '   mltpx: REPL', '   weight: 100', `   swtch: "L${base + 7}"`];
export const goldenTimer = (name, base = 0) => ['timers:', '   0:', `      swtch: "L${base + 11}"`, '      mode: ON', `      name: "${name}"`];
export const goldenFlightModes = (name, base = 0) => ['flightModeData:', '   0:', '      name: "Manual"', '   1:', '      trim:',
    ...[0, 1, 2, 3].flatMap((t) => [`         ${t}:`, '            mode: 31']), `      name: "${name}"`, `      swtch: "L${base + 14}"`];
export const goldenWarnings = (list) => ['switchWarning:', ...list.flatMap(([sw, pos]) => [`   ${sw}:`, `      pos: ${pos}`])];

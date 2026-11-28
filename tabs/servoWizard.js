'use strict';

/*
 * Servo wizard (Mixer tab, fixed wing): describe the build, then every servo
 * output is driven to 1750 us in turn and the user clicks the surface that
 * moved and its direction on the avatar. From that the wizard writes the
 * servo mixer, the servo reversing and optional motor lock logic conditions.
 *
 * Works with the existing MSP commands, no firmware change:
 *   rate 0 + middle per MSP2_INAV_SET_SERVO_CONFIG (RAM only), see js/servoWizardSession.js.
 *
 * Flow: build -> [provisional mixer, save, reboot] -> safety -> identify ->
 *       review -> control (final mixer in RAM, user checks with the radio) ->
 *       apply (save, reboot).
 * A backup of mixer, servo config and logic conditions is kept in the
 * configurator store until the run has finished or was restored.
 */

import MSP from './../js/msp';
import MSPCodes from './../js/msp/MSPCodes';
import mspHelper from './../js/msp/MSPHelper';
import MSPChainerClass from './../js/msp/MSPchainer';
import FC from './../js/fc';
import GUI from './../js/gui';
import i18n from './../js/localization';
import store from './../js/store';
import jBox from 'jbox';
import ServoMixRule from './../js/servoMixRule';
import BitHelper from './../js/bitHelper';
import { PLATFORM } from './../js/model';
import {
    generate, buildMixer, checkAssignment, controlChecks, provisionalMixer, planMotorLock,
    normalizeBuild, DIFFERENTIAL, TAIL, SPOILER, DRIVE, GIMBAL_SOURCE, SW_LIMITS,
} from './../js/servoWizardGenerator';
import { renderAvatar } from './../js/servoWizardAvatar';
import { ServoWizardSession, needsProvisionalMixer, isProvisionalMixer, makeBackup, resumePlan } from './../js/servoWizardSession';

// Mixer preset recorded on the FC. It only selects image and 3D model; the wizard writes
// its own rules. "Custom Airplane" (24) is disabled and legacy (js/model.js:594), so the
// closest enabled preset is used: Airplane (14) or Airplane V-tail (28).
const PRESET_AIRPLANE = 14;
const PRESET_AIRPLANE_VTAIL = 28;
const presetFor = (build) => (build.tail === TAIL.VTAIL ? PRESET_AIRPLANE_VTAIL : PRESET_AIRPLANE);
const STORE_RUN = 'servoWizardRun';
const STORE_BUILDS = 'servoWizardBuilds';
const ARMED_BIT = 2;                 // js/gui.js:183
const SERVO_PROTOCOL_SBUS = ['SBUS', 'SBUS_PWM'];

const DIRECTIONS = {
    flap: [[1, 'servoWizardDirUp'], [-1, 'servoWizardDirDown']],
    side: [[1, 'servoWizardDirRight'], [-1, 'servoWizardDirLeft']],
    ext: [[1, 'servoWizardDirOut'], [-1, 'servoWizardDirIn']],
    tilt: [[1, 'servoWizardDirUp'], [-1, 'servoWizardDirDown']],
    pan: [[1, 'servoWizardDirRight'], [-1, 'servoWizardDirLeft']],
    roll: [[1, 'servoWizardDirRight'], [-1, 'servoWizardDirLeft']],
    free: [[1, 'servoWizardDirFollows'], [-1, 'servoWizardDirReversed']],
};

const PAGES = ['build', 'safety', 'identify', 'review', 'control', 'apply'];

const W = {
    ctx: null,
    modal: null,
    page: 'build',
    build: null,
    gen: null,
    assignment: [],
    pos: 0,
    selected: null,
    session: null,
    watchdog: null,
    checks: {},
    ctrl: null,
    mixer: null,
    lc: null,
    sbus: false,
    servoProtocol: null,
    modeRanges: [],
    throttleIdle: undefined,
    provisionalSaved: false,
    busy: false,
    error: null,
};

function t(key, params) {
    const m = i18n.getMessage(key, params);
    return m === false ? key : m;
}

function esc(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fcKey() {
    const uid = FC.CONFIG && FC.CONFIG.uid ? FC.CONFIG.uid.join('-') : 'unknown';
    return `${FC.CONFIG.boardIdentifier || 'fc'}-${uid}`;
}

function loadSavedBuild() {
    const e = savedEntry();
    return e ? e.build : null;
}

function saveBuild(build, result) {
    const all = store.get(STORE_BUILDS, {}) || {};
    const prev = all[fcKey()] || {};
    all[fcKey()] = { build, result: result || prev.result || null };
    store.set(STORE_BUILDS, all);
}

function savedEntry() {
    const all = store.get(STORE_BUILDS, {}) || {};
    const e = all[fcKey()];
    // older entries held only the build
    return e && e.build ? e : (e ? { build: e, result: null } : null);
}

/* ---------------- FC access ---------------- */

function readServoRulesPlain() {
    return FC.SERVO_RULES.get().map((r) => ({
        target: r.getTarget(), input: r.getInput(), rate: r.getRate(), speed: r.getSpeed(), condition: r.getConditionId(),
    }));
}

function readLogicConditionsPlain() {
    return FC.LOGIC_CONDITIONS.get().map((c) => ({
        enabled: c.getEnabled(), activatorId: c.getActivatorId(), operation: c.getOperation(),
        operandAType: c.getOperandAType(), operandAValue: c.getOperandAValue(),
        operandBType: c.getOperandBType(), operandBValue: c.getOperandBValue(), flags: c.getFlags(),
    }));
}

function servoConfigPayload(index, cfg) {
    return [
        index,
        BitHelper.lowByte(cfg.min), BitHelper.highByte(cfg.min),
        BitHelper.lowByte(cfg.max), BitHelper.highByte(cfg.max),
        BitHelper.lowByte(cfg.middle), BitHelper.highByte(cfg.middle),
        BitHelper.lowByte(cfg.rate),
    ];
}

const fcIo = {
    readServoConfig: async () => {
        await MSP.promise(MSPCodes.MSP2_INAV_SERVO_CONFIG);
        return FC.SERVO_CONFIG.map((c) => ({ min: c.min, max: c.max, middle: c.middle, rate: c.rate }));
    },
    writeServoConfig: (index, cfg) => MSP.promise(MSPCodes.MSP2_INAV_SET_SERVO_CONFIG, servoConfigPayload(index, cfg)),
    isArmed: async () => {
        await MSP.promise(MSPCodes.MSPV2_INAV_STATUS);
        return BitHelper.bit_check(FC.CONFIG.armingFlags, ARMED_BIT);
    },
};

function logicConditionPayload(c) {
    const b = [c.index, c.enabled ? 1 : 0, c.activatorId & 0xff, c.operation, c.operandAType];
    for (let i = 0; i < 4; i++) b.push(BitHelper.specificByte(c.operandAValue, i));
    b.push(c.operandBType);
    for (let i = 0; i < 4; i++) b.push(BitHelper.specificByte(c.operandBValue, i));
    b.push(c.flags);
    return b;
}

function putServoRules(rules) {
    FC.SERVO_RULES.flush();
    rules.forEach((r) => FC.SERVO_RULES.put(new ServoMixRule(r.target, r.input, r.rate, r.speed || 0, r.condition ?? -1)));
    FC.SERVO_RULES.cleanup();
    FC.SERVO_RULES.inflate(); // trailing rate-0 rules end the list on the FC (servos.c:170)
}

function runChain(steps) {
    return new Promise((resolve) => {
        const chainer = new MSPChainerClass();
        chainer.setChain(steps);
        chainer.setExitPoint(resolve);
        chainer.execute();
    });
}

// Servo outputs the FC offers next to the motors, and the pad of each servo position
function servoOutputs(count) {
    const isMR = false;
    const motors = FC.motorsUseTimers() ? FC.MOTOR_RULES.getNumberOfConfiguredMotors() : 0;
    const indexes = Array.from({ length: SW_LIMITS.MAX_SERVOS }, (_, i) => i + 1);
    const table = FC.OUTPUT_MAPPING.getOutputTable(isMR, motors, indexes);
    const pads = [];
    table.forEach((label, i) => {
        const m = /^Servo (\d+)$/.exec(label);
        if (m) pads[+m[1]] = i + 1;
    });
    // No output information (e.g. SITL): unknown, not zero
    const known = FC.OUTPUT_MAPPING.getOutputCount() > 0;
    const available = known ? pads.filter(Boolean).length : undefined;
    const positions = Array.from({ length: count }, (_, p) => {
        const servo = p + 1;
        if (pads[servo]) return { servo, label: `S${pads[servo]}` };
        if (!known) return { servo, label: '?' };
        return { servo, label: W.sbus ? `SBUS ${servo}` : '–' };
    });
    return { available, known, positions };
}

/* ---------------- run state (survives reboot and restart) ---------------- */

function saveRun(phase) {
    store.set(STORE_RUN, { fc: fcKey(), phase, build: W.build, backup: W.backup, provisionalSaved: W.provisionalSaved, date: new Date().toISOString() });
}

function clearRun() {
    store.delete(STORE_RUN);
}

/* ---------------- rendering ---------------- */

function avatar(stateFn) {
    const state = {};
    if (stateFn) W.gen.surfaces.forEach((s) => { state[s.id] = stateFn(s) || {}; });
    return renderAvatar(W.gen.surfaces, { state, title: t('servoWizardAvatarTitle') });
}

// Display name of an option channel function from the generator ('gear', 'free2', ...)
function functionName(f) {
    const free = /^free(\d+)$/.exec(f);
    if (free) {
        const entry = W.build && W.build.free[+free[1] - 1];
        return (entry && entry.name) || t('servoWizardRole_free');
    }
    return t('servoWizardChannel_' + f);
}

// HTML: i18next escapes the inserted values (escapeValue is on), so the result is not escaped again
function problemText(p) {
    const key = 'servoWizardProblem_' + p.code;
    const list = p.positions || (p.functions || []).map(functionName);
    const params = [p.count ?? p.missing ?? p.channel ?? p.needed ?? '', p.limit ?? p.free ?? p.mode ?? '', list.join(', ')];
    return t(key, params);
}

function progressBar() {
    const idx = PAGES.indexOf(W.page);
    return `<div class="servo-wizard-steps">${PAGES.map((p, i) =>
        `<span class="servo-wizard-step ${i < idx ? 'is-done' : ''} ${i === idx ? 'is-active' : ''}">${i + 1}. ${t('servoWizardPage_' + p)}</span>`).join('')}</div>`;
}

function render() {
    const $root = $('#servoWizardContent .servo-wizard');
    if (!$root.length) return;
    let body = '';
    switch (W.page) {
        case 'build': body = pageBuild(); break;
        case 'reboot': body = pageReboot(); break;
        case 'safety': body = pageSafety(); break;
        case 'identify': body = pageIdentify(); break;
        case 'review': body = pageReview(); break;
        case 'control': body = pageControl(); break;
        case 'apply': body = pageApply(); break;
        case 'interrupted': body = pageInterrupted(); break;
        default: body = '';
    }
    $root.html(`${progressBar()}${W.error ? `<p class="servo-wizard-error">${esc(W.error)}</p>` : ''}${body}`);
    bind($root);
}

function opt(value, current, label) {
    return `<option value="${value}" ${String(value) === String(current) ? 'selected' : ''}>${esc(label)}</option>`;
}

function pageBuild() {
    const b = W.build;
    W.gen = generate(b, { servoOutputs: servoOutputs(0).available, sbus: W.sbus, modeRanges: W.modeRanges, throttleIdle: W.throttleIdle });
    const g = W.gen;
    const nonEmpty = FC.SERVO_RULES.get().some((r) => r.isUsed());
    const errors = g.problems.filter((p) => p.severity === 'error');
    const warnings = g.problems.filter((p) => p.severity !== 'error');
    const factors = b.aileronFactors.map((f, i) => `<input type="number" class="servo-wizard-factor" data-factor="${i}" value="${f}" min="10" max="100">`).join(' ');
    const channelRows = Object.entries(g.build.channels).map(([k, ch]) =>
        `<label class="servo-wizard-row">${t('servoWizardChannel_' + k)} <input type="number" data-channel="${k}" value="${ch}" min="5" max="24"></label>`).join('')
        + g.build.free.map((f, i) =>
        `<label class="servo-wizard-row">${esc(f.name || t('servoWizardRole_free'))} <input type="number" data-free-channel="${i}" value="${f.channel}" min="5" max="24"></label>`).join('');
    return `
    <div class="servo-wizard-columns">
      <div class="servo-wizard-form">
        <fieldset><legend>${t('servoWizardWing')}</legend>
          <label class="servo-wizard-row">${t('servoWizardAilerons')} <select data-field="ailerons">${[0, 1, 2, 3, 4].map((v) => opt(v, b.ailerons, v)).join('')}</select></label>
          ${b.ailerons ? `<label class="servo-wizard-row">${t('servoWizardAileronFactors')} <span>${factors}</span></label>` : ''}
          <label class="servo-wizard-row">${t('servoWizardDifferential')} <select data-field="differential">${opt(DIFFERENTIAL.RULES, b.differential, t('servoWizardDiffRules'))}${opt(DIFFERENTIAL.ENDPOINTS, b.differential, t('servoWizardDiffEndpoints'))}</select></label>
          <label class="servo-wizard-row">${t('servoWizardFlaps')} <select data-field="flaps">${[0, 1, 2].map((v) => opt(v, b.flaps, v)).join('')}</select></label>
          ${b.flaps ? `<label class="servo-wizard-row">${t('servoWizardButterfly')} <input type="checkbox" data-field="butterfly" ${b.butterfly ? 'checked' : ''}></label>
          <label class="servo-wizard-row">${t('servoWizardCamberFlaps')} <input type="checkbox" data-field="camberFlaps" ${b.camberFlaps ? 'checked' : ''}></label>` : ''}
          ${b.ailerons ? `<label class="servo-wizard-row">${t('servoWizardCamberAilerons')} <input type="checkbox" data-field="camberAilerons" ${b.camberAilerons ? 'checked' : ''}></label>` : ''}
          <label class="servo-wizard-row">${t('servoWizardSpoilers')} <select data-field="spoilers">${opt(SPOILER.NONE, b.spoilers, t('servoWizardSpoilerNone'))}${opt(SPOILER.WING, b.spoilers, t('servoWizardSpoilerWing'))}${opt(SPOILER.CENTER, b.spoilers, t('servoWizardSpoilerCenter'))}</select></label>
        </fieldset>
        <fieldset><legend>${t('servoWizardTailDrive')}</legend>
          <label class="servo-wizard-row">${t('servoWizardTail')} <select data-field="tail">${opt(TAIL.CONVENTIONAL, b.tail, t('servoWizardTailConventional'))}${opt(TAIL.VTAIL, b.tail, t('servoWizardTailV'))}</select></label>
          <label class="servo-wizard-row">${t('servoWizardDrive')} <select data-field="drive">${opt(DRIVE.NONE, b.drive, t('servoWizardDriveNone'))}${opt(DRIVE.NOSE, b.drive, t('servoWizardDriveNose'))}${opt(DRIVE.MAST, b.drive, t('servoWizardDriveMast'))}${opt(DRIVE.EDF, b.drive, t('servoWizardDriveEdf'))}</select></label>
          ${(b.drive === DRIVE.MAST || b.drive === DRIVE.EDF) ? `<label class="servo-wizard-row">${t('servoWizardMotorLock')} <input type="checkbox" data-field="motorLock" ${b.motorLock ? 'checked' : ''}></label><p class="servo-wizard-note">${t('servoWizardMotorLockNote')}</p>` : ''}
        </fieldset>
        <fieldset><legend>${t('servoWizardOptions')}</legend>
          <label class="servo-wizard-row">${t('servoWizardGear')} <input type="checkbox" data-field="gear" ${b.gear ? 'checked' : ''}></label>
          <label class="servo-wizard-row">${t('servoWizardGimbal')} <select data-field="gimbalAxes">${opt(0, b.gimbal.axes, t('servoWizardGimbalNone'))}${opt(2, b.gimbal.axes, t('servoWizardGimbal2'))}${opt(3, b.gimbal.axes, t('servoWizardGimbal3'))}</select></label>
          ${b.gimbal.axes ? `<label class="servo-wizard-row">${t('servoWizardGimbalSource')} <select data-field="gimbalSource">${opt(GIMBAL_SOURCE.HEADTRACKER, b.gimbal.source, t('servoWizardGimbalHeadtracker'))}${opt(GIMBAL_SOURCE.STABILIZE, b.gimbal.source, t('servoWizardGimbalStabilize'))}${opt(GIMBAL_SOURCE.RC, b.gimbal.source, t('servoWizardGimbalRc'))}</select></label>` : ''}
          <label class="servo-wizard-row">${t('servoWizardFree')} <input type="text" data-field="free" value="${esc(b.free.map((f) => f.name).join(', '))}"></label>
        </fieldset>
        ${channelRows ? `<fieldset><legend>${t('servoWizardChannels')}</legend>${channelRows}</fieldset>` : ''}
      </div>
      <div class="servo-wizard-side">
        <div class="servo-wizard-avatar-box">${avatar()}</div>
        <div class="servo-wizard-budget">
          <span>${t('servoWizardBudgetServos')}</span><span class="${g.servoCount <= SW_LIMITS.MAX_SERVOS ? 'is-ok' : 'is-bad'}">${g.servoCount} / ${SW_LIMITS.MAX_SERVOS}</span>
          <span>${t('servoWizardBudgetRules')}</span><span class="${g.ruleCount <= SW_LIMITS.MAX_RULES ? 'is-ok' : 'is-bad'}">${g.ruleCount} / ${SW_LIMITS.MAX_RULES}</span>
          <span>${t('servoWizardBudgetOutputs')}</span><span class="${g.outputs.missing ? 'is-bad' : 'is-ok'}">${g.outputs.pwm} PWM${g.outputs.sbus ? ` + ${g.outputs.sbus} SBUS` : ''}${g.outputs.missing ? ` (${t('servoWizardMissing', [g.outputs.missing])})` : ''}</span>
        </div>
        <p class="servo-wizard-note">${t('servoWizardSbusState', [W.servoProtocol || '?'])}</p>
        ${servoOutputs(0).known ? '' : `<p class="servo-wizard-warning">${t('servoWizardOutputsUnknown')}</p>`}
        ${errors.map((p) => `<p class="servo-wizard-error">${problemText(p)}${(p.suggestions || []).map((s) => `<br>→ ${esc(t('servoWizardSuggest_' + s.code))}`).join('')}</p>`).join('')}
        ${warnings.map((p) => `<p class="servo-wizard-warning">${problemText(p)}</p>`).join('')}
        ${nonEmpty ? `<p class="servo-wizard-warning">${t('servoWizardReplacesMixer')}</p>` : ''}
      </div>
    </div>
    <div class="servo-wizard-buttons">
      <a class="modal__button modal__button--main ${g.ok ? '' : 'is-disabled'}" data-action="build-next">${t('servoWizardNext')}</a>
    </div>`;
}

function pageReboot() {
    return `<p>${t('servoWizardRebootIntro', [W.gen.servoCount])}</p>
    <div class="servo-wizard-buttons">
      <a class="modal__button" data-action="back-build">${t('servoWizardBack')}</a>
      <a class="modal__button modal__button--main" data-action="write-provisional">${t('servoWizardWriteProvisional')}</a>
    </div>`;
}

function pageSafety() {
    const out = servoOutputs(W.gen.servoCount);
    return `<p>${t('servoWizardSafetyIntro')}</p>
    <label class="servo-wizard-row servo-wizard-check"><input type="checkbox" data-safety="prop"> ${t('servoWizardSafetyProp')}</label>
    <label class="servo-wizard-row servo-wizard-check"><input type="checkbox" data-safety="disarmed"> ${t('servoWizardSafetyDisarmed')}</label>
    <p>${t('servoWizardSafetyOutputs')}</p>
    <p class="servo-wizard-outputs">${out.positions.map((p) => `<span>Servo ${p.servo}: ${esc(p.label)}</span>`).join('')}</p>
    <p class="servo-wizard-note">${t('servoWizardSafetyRam')}</p>
    <div class="servo-wizard-buttons">
      <a class="modal__button" data-action="abort">${t('servoWizardAbortRestore')}</a>
      <a class="modal__button modal__button--main is-disabled" data-action="start">${t('servoWizardStart')}</a>
    </div>`;
}

function pageIdentify() {
    const n = W.gen.servoCount;
    const out = servoOutputs(n).positions[W.pos];
    const sel = W.selected && W.gen.surfaces.find((s) => s.id === W.selected);
    const assignedBy = {};
    W.assignment.forEach((a, p) => { if (a) assignedBy[a.surface] = p; });
    const bar = Array.from({ length: n }, (_, p) => {
        const a = W.assignment[p];
        const cls = p === W.pos ? 'is-active' : (a !== undefined ? 'is-done' : '');
        return `<span class="servo-wizard-progress-step ${cls}" data-goto="${p}">${p + 1}</span>`;
    }).join('');
    return `
    <p class="servo-wizard-prompt">${t('servoWizardIdentifyPrompt', [W.pos + 1, out ? out.label : '', n])}</p>
    <div class="servo-wizard-progress">${bar}</div>
    <div class="servo-wizard-columns">
      <div class="servo-wizard-avatar-box is-clickable">${avatar((s) => ({
        selected: s.id === W.selected,
        assigned: assignedBy[s.id] !== undefined,
        label: assignedBy[s.id] !== undefined ? `${assignedBy[s.id] + 1}` : '',
      }))}</div>
      <div class="servo-wizard-side">
        ${sel ? `<p>${t('servoWizardWhichDirection', [surfaceName(sel)])}</p>
          <div class="servo-wizard-dirs">${DIRECTIONS[sel.kind].map(([v, key]) => `<a class="modal__button modal__button--main" data-dir="${v}">${t(key)}</a>`).join('')}</div>`
        : `<p>${t('servoWizardClickSurface')}</p>`}
        <div class="servo-wizard-buttons">
          <a class="modal__button" data-action="nothing">${t('servoWizardNothingMoved')}</a>
          <a class="modal__button" data-action="again">${t('servoWizardAgain')}</a>
          ${W.pos > 0 ? `<a class="modal__button" data-action="prev">${t('servoWizardPrevious')}</a>` : ''}
        </div>
      </div>
    </div>
    <div class="servo-wizard-buttons">
      <a class="modal__button modal__button--warning" data-action="abort">${t('servoWizardEmergencyStop')}</a>
    </div>`;
}

function surfaceName(s) {
    if (s.role === 'free') return s.name || t('servoWizardRole_free');
    let name = t('servoWizardRole_' + (s.role === 'gimbal' ? 'gimbal_' + s.kind : s.role));
    if (s.segment && (s.role === 'aileron' || s.role === 'flap')) name += ` ${s.segment}`;
    if (s.side) name += ` ${t(s.side === 'L' ? 'servoWizardLeft' : 'servoWizardRight')}`;
    return name;
}

function pageReview() {
    const problems = checkAssignment(W.gen.surfaces, W.assignment);
    const errors = problems.filter((p) => p.severity === 'error');
    const byId = Object.fromEntries(W.gen.surfaces.map((s) => [s.id, s]));
    const out = servoOutputs(W.gen.servoCount).positions;
    const rows = W.assignment.map((a, p) => {
        const s = a && byId[a.surface];
        const dir = s ? t(DIRECTIONS[s.kind].find((d) => d[0] === a.measured)[1]) : '–';
        return `<tr><td>${p + 1}</td><td>${esc(out[p].label)}</td><td>${s ? esc(surfaceName(s)) : t('servoWizardUnused')}</td><td>${dir}</td><td>${s ? t(a.measured > 0 ? 'servoWizardNormal' : 'servoWizardReversed') : ''}</td></tr>`;
    }).join('');
    const names = (p) => esc(p.surface ? surfaceName(byId[p.surface] || { role: 'free', name: p.surface }) : `#${p.position + 1}`);
    return `
    <table class="servo-wizard-table"><tr><th>Servo</th><th>${t('servoWizardOutput')}</th><th>${t('servoWizardSurface')}</th><th>${t('servoWizardAt1750')}</th><th>${t('servoWizardServoRate')}</th></tr>${rows}</table>
    ${errors.length ? `<p class="servo-wizard-error">${t('servoWizardReviewBlocked')}</p><ul>${errors.map((p) => `<li>${t('servoWizardProblem_' + p.code, [names(p)])}</li>`).join('')}</ul>`
        : `<p class="servo-wizard-ok">${t('servoWizardReviewOk')}</p>`}
    <div class="servo-wizard-buttons">
      <a class="modal__button" data-action="redo">${t('servoWizardRedo')}</a>
      <a class="modal__button modal__button--warning" data-action="abort">${t('servoWizardAbortRestore')}</a>
      <a class="modal__button modal__button--main ${errors.length ? 'is-disabled' : ''}" data-action="to-control">${t('servoWizardToControl')}</a>
    </div>`;
}

function pageControl() {
    const checks = controlChecks(W.gen);
    const cur = checks.find((c) => c.id === W.ctrl);
    const allOk = checks.every((c) => W.checks[c.id]);
    return `
    <p>${t('servoWizardControlIntro')}</p>
    <div class="servo-wizard-columns">
      <div class="servo-wizard-avatar-box">${avatar((s) => ({ deflection: cur ? cur.expected[s.id] : 0 }))}</div>
      <div class="servo-wizard-side">
        ${checks.map((c) => `<label class="servo-wizard-row"><a class="modal__button ${W.ctrl === c.id ? 'modal__button--main' : ''}" data-check="${c.id}">${t('servoWizardCheck_' + c.id)}</a>
          <span>${t('servoWizardCorrect')} <input type="checkbox" data-ok="${c.id}" ${W.checks[c.id] ? 'checked' : ''}></span></label>`).join('')}
        ${W.lc && W.lc.conditions.length ? `<p class="servo-wizard-note">${t('servoWizardControlMotorLock')}</p>` : ''}
      </div>
    </div>
    <div class="servo-wizard-buttons">
      <a class="modal__button" data-action="redo">${t('servoWizardRedo')}</a>
      <a class="modal__button modal__button--warning" data-action="abort">${t('servoWizardAbortRestore')}</a>
      <a class="modal__button modal__button--main ${allOk ? '' : 'is-disabled'}" data-action="to-apply">${t('servoWizardNext')}</a>
    </div>`;
}

function pageApply() {
    const lcCount = W.lc ? W.lc.conditions.length : 0;
    const cleared = W.lc ? W.lc.clears.map((c) => c.index) : [];
    return `
    <p>${t('servoWizardApplySummary', [W.gen.servoCount, W.mixer.rules.length, lcCount])}</p>
    ${lcCount ? `<p class="servo-wizard-note">${t('servoWizardApplyLogic', [W.lc.conditions.map((c) => c.index).join(', ')])}</p>` : ''}
    ${cleared.length ? `<p class="servo-wizard-note">${t('servoWizardApplyLogicCleared', [cleared.join(', ')])}</p>` : ''}
    <p class="servo-wizard-note">${t('servoWizardApplyNote')}</p>
    <div class="servo-wizard-buttons">
      <a class="modal__button modal__button--warning" data-action="abort">${t('servoWizardAbortRestore')}</a>
      <a class="modal__button modal__button--main" data-action="apply">${t('servoWizardApply')}</a>
    </div>`;
}

function pageInterrupted() {
    return `<p>${t('servoWizardInterrupted')}</p>
    <div class="servo-wizard-buttons">
      <a class="modal__button modal__button--warning" data-action="abort">${t('servoWizardAbortRestore')}</a>
      <a class="modal__button modal__button--main" data-action="resume">${t('servoWizardResume')}</a>
    </div>`;
}

/* ---------------- actions ---------------- */

function bind($root) {
    $root.find('[data-field]').on('change', function () {
        const f = $(this).data('field');
        const b = W.build;
        if (f === 'free') {
            const names = $(this).val().split(',').map((s) => s.trim()).filter(Boolean);
            b.free = names.map((name, i) => ({ name, channel: (b.free[i] || {}).channel }));
        } else if (f === 'gimbalAxes') {
            b.gimbal = { ...b.gimbal, axes: +$(this).val() };
        } else if (f === 'gimbalSource') {
            b.gimbal = { ...b.gimbal, source: $(this).val() };
        } else if (this.type === 'checkbox') {
            b[f] = this.checked;
        } else if (['ailerons', 'flaps'].includes(f)) {
            b[f] = +$(this).val();
            if (f === 'flaps' && b.flaps > 0) { b.butterfly = true; b.camberFlaps = true; }
        } else {
            b[f] = $(this).val();
        }
        W.build = normalizeBuild(b);
        render();
    });
    $root.find('[data-factor]').on('change', function () {
        W.build.aileronFactors[+$(this).data('factor')] = +$(this).val();
        W.build = normalizeBuild(W.build);
        render();
    });
    $root.find('[data-channel]').on('change', function () {
        W.build.channels = { ...W.build.channels, [$(this).data('channel')]: +$(this).val() };
        W.build = normalizeBuild(W.build);
        render();
    });
    $root.find('[data-free-channel]').on('change', function () {
        const i = +$(this).data('free-channel');
        W.build.free = W.build.free.map((f, j) => (j === i ? { ...f, channel: +$(this).val() } : f));
        W.build = normalizeBuild(W.build);
        render();
    });
    $root.find('[data-safety]').on('change', () => {
        const ok = $root.find('[data-safety]').toArray().every((el) => el.checked);
        $root.find('[data-action="start"]').toggleClass('is-disabled', !ok);
    });
    $root.find('.servo-wizard-avatar-box.is-clickable').on('click', '[data-surface]', function () {
        W.selected = $(this).attr('data-surface');
        render();
    });
    $root.find('[data-dir]').on('click', function () {
        W.assignment[W.pos] = { surface: W.selected, measured: +$(this).data('dir') };
        nextPosition();
    });
    $root.find('[data-goto]').on('click', function () {
        if (W.busy) return;
        gotoPosition(+$(this).data('goto'));
    });
    $root.find('[data-check]').on('click', function () {
        W.ctrl = $(this).data('check');
        render();
    });
    $root.find('[data-ok]').on('change', function () {
        W.checks[$(this).data('ok')] = this.checked;
        render();
    });
    $root.find('[data-action]').on('click', function () {
        if ($(this).hasClass('is-disabled') || W.busy) return;
        const action = ACTIONS[$(this).data('action')];
        if (action) guarded(action);
    });
}

async function guarded(fn) {
    W.busy = true;
    W.error = null;
    try {
        await fn();
    } catch (e) {
        console.error('servo wizard', e);
        W.error = t('servoWizardErrorGeneric', [e && e.message ? e.message : String(e)]);
    } finally {
        W.busy = false;
        render();
    }
}

async function loadState() {
    await runChain([
        mspHelper.loadMixerConfig,
        mspHelper.loadServoMixRules,
        mspHelper.loadServoConfiguration,
        mspHelper.loadLogicConditions,
        mspHelper.loadOutputMappingExt,
    ]);
    try {
        const s = await mspHelper.getSetting('servo_protocol');
        W.servoProtocol = s && s.setting && s.setting.table ? s.setting.table.values[s.value] : null;
    } catch (e) {
        W.servoProtocol = null;
    }
    W.sbus = SERVO_PROTOCOL_SBUS.includes(W.servoProtocol);
    try {
        const s = await mspHelper.getSetting('throttle_idle');
        W.throttleIdle = s ? Number(s.value) : undefined;
    } catch (e) {
        W.throttleIdle = undefined;
    }
    // Mode ranges, to warn about option channels that also switch a mode (S7)
    try {
        await MSP.promise(MSPCodes.MSP_MODE_RANGES);
        await MSP.promise(MSPCodes.MSP_BOXIDS);
        FC.generateAuxConfig();
        W.modeRanges = (FC.MODE_RANGES || [])
            .filter((m) => m.range.start < m.range.end) // unused slots have start == end
            .map((m) => ({
                channel: m.auxChannelIndex + 5,
                permanentId: m.id,
                name: FC.AUX_CONFIG[FC.AUX_CONFIG_IDS.indexOf(m.id)] || `#${m.id}`,
            }));
    } catch (e) {
        W.modeRanges = [];
    }
}

function currentFcPlain() {
    return {
        mixer: { ...FC.MIXER_CONFIG },
        servoRules: readServoRulesPlain(),
        servoConfig: FC.SERVO_CONFIG.map((c) => ({ ...c })),
        logicConditions: readLogicConditionsPlain(),
    };
}

async function beginSession() {
    W.session = new ServoWizardSession(fcIo, { count: W.gen.servoCount });
    try {
        await W.session.begin();
    } catch (e) {
        if (e.message === 'ARMED') throw new Error(t('servoWizardArmed'));
        if (e.message === 'LEFTOVER') throw new Error(t('servoWizardLeftover'));
        throw e;
    }
}

const ACTIONS = {
    'build-next': async () => {
        saveBuild(W.build);
        W.backup = makeBackup(currentFcPlain());
        const saved = readServoRulesPlain();
        // Servo outputs and the FLAPERON mode (hasFlaps) only change at boot: MSP2_INAV_SET_MIXER
        // writes mixerConfig, but the state flags read currentMixerConfig, copied at boot
        // (fc_msp.c:3732-3744, mixer.c:206-209, mixer_profile.c:130).
        const mixerChanges = FC.MIXER_CONFIG.platformType != PLATFORM.AIRPLANE || !!FC.MIXER_CONFIG.hasFlaps !== W.gen.build.butterfly;
        if (needsProvisionalMixer(saved, W.gen.servoCount) || mixerChanges) {
            W.page = 'reboot';
        } else {
            saveRun('safety');
            W.page = 'safety';
        }
    },
    'back-build': async () => { W.page = 'build'; },
    'write-provisional': async () => {
        W.provisionalSaved = true;
        saveRun('safety');
        FC.MIXER_CONFIG.platformType = PLATFORM.AIRPLANE;
        FC.MIXER_CONFIG.appliedMixerPreset = presetFor(W.build);
        FC.MIXER_CONFIG.hasFlaps = W.gen.build.butterfly;
        putServoRules(provisionalMixer(W.gen.servoCount));
        await runChain([mspHelper.saveMixerConfig, mspHelper.sendServoMixer, mspHelper.saveToEeprom]);
        closeModal();
        W.ctx.reboot();
    },
    start: async () => {
        await beginSession();
        saveRun('identify');
        W.assignment = [];
        W.selected = null;
        W.page = 'identify';
        startWatchdog();
        await gotoPosition(0, true);
    },
    nothing: async () => { W.assignment[W.pos] = null; await nextPosition(); },
    again: async () => {
        await W.session.center();
        await new Promise((r) => setTimeout(r, 500));
        await W.session.drive(W.pos);
    },
    prev: async () => { await gotoPosition(W.pos - 1); },
    redo: async () => {
        W.assignment = [];
        W.checks = {};
        if (!W.session || !W.session.active) {
            await beginSession();
            startWatchdog();
        }
        W.page = 'identify';
        await gotoPosition(0, true);
    },
    'to-control': async () => {
        // Back to the saved servo config first, then the final mixer in RAM
        stopWatchdog();
        const identical = await W.session.restore();
        if (!identical) throw new Error(t('servoWizardRestoreMismatch'));
        const cfgByIndex = {};
        FC.SERVO_CONFIG.forEach((c, i) => { cfgByIndex[i] = c; });
        W.mixer = buildMixer(W.gen, W.assignment.slice(0, W.gen.servoCount), { servoConfig: cfgByIndex });
        const prev = savedEntry();
        W.lc = planMotorLock(W.build, readLogicConditionsPlain(), prev && prev.result ? prev.result.lc : null);
        if (W.lc.problems.length) throw new Error(problemText(W.lc.problems[0]));
        await writeFinalToRam();
        W.checks = {};
        W.ctrl = null;
        W.page = 'control';
    },
    'to-apply': async () => { W.page = 'apply'; },
    apply: async () => {
        FC.MIXER_CONFIG.platformType = PLATFORM.AIRPLANE;
        FC.MIXER_CONFIG.appliedMixerPreset = presetFor(W.build);
        FC.MIXER_CONFIG.hasFlaps = W.gen.build.butterfly;
        await runChain([mspHelper.saveMixerConfig, mspHelper.saveToEeprom]);
        W.applied = true;
        const labels = {};
        W.assignment.forEach((a, p) => { if (a) labels[a.surface] = `S${p + 1}`; });
        saveBuild(W.build, { labels, rules: W.mixer.rules.map((r) => [r.target, r.input, r.rate]), lc: W.lc.conditions });
        clearRun();
        closeModal();
        W.ctx.reboot();
    },
    abort: async () => { await abortAndRestore(); },
    resume: async () => { W.page = 'safety'; },
};

async function writeFinalToRam() {
    // hasFlaps takes effect after the next boot only (see build-next); set here so the saved value matches
    FC.MIXER_CONFIG.platformType = PLATFORM.AIRPLANE;
    FC.MIXER_CONFIG.appliedMixerPreset = presetFor(W.build);
    FC.MIXER_CONFIG.hasFlaps = W.gen.build.butterfly;
    await runChain([mspHelper.saveMixerConfig]);
    putServoRules(W.mixer.rules);
    W.mixer.servos.forEach((s) => {
        FC.SERVO_CONFIG[s.index] = { ...FC.SERVO_CONFIG[s.index], min: s.min, max: s.max, middle: s.middle, rate: s.rate };
    });
    await runChain([mspHelper.sendServoMixer]);
    for (const s of W.mixer.servos) {
        await fcIo.writeServoConfig(s.index, FC.SERVO_CONFIG[s.index]);
    }
    for (const c of [...W.lc.conditions, ...W.lc.clears]) {
        await MSP.promise(MSPCodes.MSP2_INAV_SET_LOGIC_CONDITIONS, logicConditionPayload(c));
    }
}

async function restoreBackupToFc() {
    const b = W.backup;
    if (!b) return;
    Object.assign(FC.MIXER_CONFIG, b.mixer);
    putServoRules(b.servoRules.filter((r) => r.rate !== 0));
    await runChain([mspHelper.saveMixerConfig, mspHelper.sendServoMixer]);
    for (let i = 0; i < b.servoConfig.length; i++) {
        await fcIo.writeServoConfig(i, b.servoConfig[i]);
    }
    const touched = W.lc ? [...W.lc.conditions, ...W.lc.clears].map((c) => c.index) : [];
    for (const i of touched) {
        await MSP.promise(MSPCodes.MSP2_INAV_SET_LOGIC_CONDITIONS, logicConditionPayload({ index: i, ...b.logicConditions[i] }));
    }
}

async function abortAndRestore() {
    stopWatchdog();
    if (W.session && W.session.active) await W.session.restore();
    await restoreBackupToFc();
    const reboot = W.provisionalSaved;
    if (reboot) await runChain([mspHelper.saveToEeprom]);
    clearRun();
    W.provisionalSaved = false;
    closeModal();
    GUI.log(t('servoWizardRestored'));
    if (reboot) W.ctx.reboot();
}

async function gotoPosition(p, force) {
    if (p < 0 || p >= W.gen.servoCount) return;
    W.pos = p;
    W.selected = null;
    await W.session.drive(p);
    if (!force) render();
}

async function nextPosition() {
    if (W.pos + 1 < W.gen.servoCount) {
        await gotoPosition(W.pos + 1, true);
    } else {
        await W.session.center();
        W.page = 'review';
    }
    render();
}

function startWatchdog() {
    stopWatchdog();
    W.watchdog = setInterval(async () => {
        if (W.busy || !W.session) return;
        try {
            if (await W.session.watchdog() === 'aborted') {
                stopWatchdog();
                W.error = t('servoWizardArmedAbort');
                W.page = 'review';
                render();
            }
        } catch (e) { /* connection problems are handled by the configurator */ }
    }, 500);
}

function stopWatchdog() {
    if (W.watchdog) clearInterval(W.watchdog);
    W.watchdog = null;
}

function closeModal() {
    if (W.modal) W.modal.close();
}

function onModalClose() {
    stopWatchdog();
    // Closing the window in the middle of a run restores the RAM state.
    if (W.session && W.session.active) {
        W.session.restore();
    }
    if ((W.page === 'control' || W.page === 'apply') && !W.applied && !W.busy) {
        restoreBackupToFc().then(() => GUI.log(t('servoWizardRestored')));
    }
    // Nothing was saved on the FC: no interrupted run to offer next time
    if (!W.provisionalSaved && !W.busy) clearRun();
}

async function open(page) {
    W.error = null;
    W.page = page || 'build';
    if (!W.build) W.build = normalizeBuild(loadSavedBuild() || {});
    if (!W.modal) {
        W.modal = new jBox('Modal', {
            width: 960,
            height: 680,
            closeButton: 'title',
            animation: false,
            title: t('servoWizardTitle'),
            content: $('#servoWizardContent'),
            onClose: onModalClose,
        });
    }
    W.modal.open();
    W.applied = false;
    $('#servoWizardContent').removeClass('is-hidden');
    await guarded(async () => {
        await loadState();
        W.gen = generate(W.build, { servoOutputs: servoOutputs(0).available, sbus: W.sbus, modeRanges: W.modeRanges, throttleIdle: W.throttleIdle });
    });
}

/* ---------------- entry points for the mixer tab ---------------- */

const servoWizard = {
    // ctx: { reboot }
    init(ctx) {
        W.ctx = ctx;
        W.modal = null;
        W.session = null;
        $('#servo-wizard-button').off('click').on('click', (e) => {
            e.preventDefault();
            open('build');
        });
        servoWizard.updateVisibility();
    },

    updateVisibility() {
        $('#servo-wizard-gui_box').toggleClass('is-hidden', FC.MIXER_CONFIG.platformType != PLATFORM.AIRPLANE);
    },

    // After the provisional reboot, or after a configurator restart in the middle of a run
    async resume() {
        const run = store.get(STORE_RUN, null);
        const rules = readServoRulesPlain();
        const forThisFc = run && run.fc === fcKey();
        const servoConfig = forThisFc ? await fcIo.readServoConfig() : [];
        const plan = resumePlan({ run, fcKey: fcKey(), rules, servoConfig });
        if (plan.warnProvisional) GUI.log(t('servoWizardProvisionalNoBackup'));
        if (!plan.page) return;
        if (plan.restoreServoConfig) {
            // FC still powered since the interruption: give the sticks back first (RAM only)
            for (let i = 0; i < run.backup.servoConfig.length; i++) {
                await fcIo.writeServoConfig(i, run.backup.servoConfig[i]);
            }
            await fcIo.readServoConfig();
            GUI.log(t('servoWizardRamRestored'));
        }
        W.build = normalizeBuild(run.build);
        W.backup = run.backup;
        W.provisionalSaved = !!run.provisionalSaved;
        open(plan.page);
    },

    // Avatar with servo numbers in place of the preset image, if the saved rules
    // still match the build the wizard wrote. Returns SVG or null.
    previewSvg() {
        const e = savedEntry();
        if (!e || !e.result || FC.MIXER_CONFIG.appliedMixerPreset !== presetFor(normalizeBuild(e.build))) return null;
        // Only while the FC still has exactly the rules the wizard wrote
        const onFc = [];
        for (const r of readServoRulesPlain()) {
            if (!r.rate) break;
            onFc.push([r.target, r.input, r.rate]);
        }
        if (JSON.stringify(onFc) !== JSON.stringify(e.result.rules)) return null;
        const gen = generate(e.build);
        const state = {};
        gen.surfaces.forEach((s) => { state[s.id] = { label: e.result.labels[s.id] || '' }; });
        return renderAvatar(gen.surfaces, { state, title: t('servoWizardAvatarTitle') });
    },

    cleanup() {
        stopWatchdog();
        if (W.session && W.session.active) W.session.restore();
        W.modal = null;
    },
};

// For the connect flow: an interrupted run for this FC is waiting (S2). The FC may still
// have the wizard's RAM state, so the mixer tab opens first and resumes it.
export function servoWizardRunPending() {
    const run = store.get(STORE_RUN, null);
    return !!run && run.fc === fcKey();
}

export default servoWizard;

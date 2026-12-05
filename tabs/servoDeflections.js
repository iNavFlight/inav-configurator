'use strict';

/*
 * Throws Wizard (Mixer tab, box "Mixer preset"): for a mixer the servo wizard
 * wrote, one box per control surface (both sides together: the throws are the same on both
 * sides, the rest is trim), each value in % of the servo's half travel, as everywhere in
 * the configurator (js/servoDeflections.js). Every slider has its own lock; on opening all
 * are locked and only one can be unlocked at a time (two sliders of one surface would ask
 * its servos for two positions at once). The unlocked slider holds the servos of its surface
 * at its position (rate 0, middle = position, RAM only, as the servo wizard's
 * identification), so the throw can be measured on the airplane. "Save" writes the mixer that reaches all values
 * and saves it to EEPROM. Can be opened any time later, to set the throws found in flight.
 * The button stays greyed until the servo wizard has run (its rules are on the FC).
 *
 * Safety: nothing is driven while the FC is armed; while servos are held a watchdog reads
 * the status every second and releases them when the FC is armed or does not answer.
 * A servo is held from where it stands (read from the FC) and released back there before
 * its config is restored (ServoHolder, js/servoDeflections.js). Leaving the page, the tab
 * or the connection releases first and waits for a running save (cleanup,
 * holdsConnection); "back" refuses while a servo could not be released.
 */

import FC from './../js/fc';
import GUI from './../js/gui';
import i18n from './../js/localization';
import { PLATFORM } from './../js/model';
import { generate } from './../js/servoWizardGenerator';
import { deflectionGroups, planGroups, holdTargets, surfaceDeflections, ServoHolder } from './../js/servoDeflections';
import { createServoWizardViewer } from './../js/servoWizardViewer';
import servoWizard from './servoWizard';

const WATCHDOG_MS = 1000;
const FLAPERON_OFFSET_DEFAULT = 200; // settings.yaml flaperon_throw_offset

const D = {
    shown: false,
    loading: false,
    working: false,
    error: null,
    note: null,
    src: null,          // servoWizard.deflectionSource()
    fc: null,           // input of js/servoDeflections.js
    groups: [],
    targets: {},        // { groupKey: { fn: % } }
    unlocked: null,     // { key, fn }: the one unlocked slider
    holder: null,       // ServoHolder: the held servos
    saving: null,       // promise of a running save (cleanup waits for it)
    closing: false,     // leaving the page, the tab or the connection: no new hold
    watchdog: null,
    watchBusy: false,
    viewer: null,
    ctx: null,
};

const t = (key, params) => i18n.getMessage(key, params);
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $view = () => $('#servo-deflections-view');

function fnLabel(group, fnId) {
    if (fnId === 'brake') return t(group.role === 'flap' ? 'servoDeflectionsFn_brakeFlap' : 'servoDeflectionsFn_brakeAileron');
    return t('servoDeflectionsFn_' + fnId);
}

// "Aileron 1", "Camber flap", "Elevator", ... (segment number only with more than one)
function groupName(group) {
    const name = t('servoDeflectionsGroup_' + group.role);
    const several = D.groups.filter((g) => g.role === group.role).length > 1;
    return several && group.segment ? `${name} ${group.segment}` : name;
}

/* ---------------- page ---------------- */

const isUnlocked = (key, fn) => !!D.unlocked && D.unlocked.key === key && D.unlocked.fn === fn;

function sliderRow(group, f) {
    const value = D.targets[group.key][f.id];
    const id = `servo-deflections-${group.key}-${f.id}`;
    const open = isUnlocked(group.key, f.id);
    return `<div class="servo-deflections-fn ${open ? 'is-selected' : ''}">
      <label for="${id}">${esc(fnLabel(group, f.id))}</label>
      <input type="range" class="servo-deflections-slider" id="${id}" min="0" max="100" step="1" value="${value}"
        data-group="${group.key}" data-fn="${f.id}" ${open && !D.working ? '' : 'disabled'}>
      <output class="servo-deflections-value" for="${id}">${value} %</output>
      <label class="servo-deflections-lock"><input type="checkbox" data-lock-group="${group.key}" data-lock-fn="${f.id}" ${open ? '' : 'checked'} ${D.working ? 'disabled' : ''}> ${t('servoDeflectionsLock')}</label>
    </div>`;
}

function groupBox(group) {
    const differs = group.functions.some((f) => f.differs);
    const servos = group.servos.map((s) => `S${s}`).join(' / ');
    return `<div class="servo-wizard-box servo-deflections-box config-section gui_box grey" data-group="${group.key}">
      <div class="gui_box_titlebar"><div class="spacer_box_title">
        ${esc(groupName(group))} <span class="servo-deflections-servo">${servos}</span>
      </div></div>
      <div class="spacer_box">
        ${group.functions.map((f) => sliderRow(group, f)).join('')}
        ${differs ? `<p class="servo-wizard-note">${t('servoDeflectionsSidesDiffer')}</p>` : ''}
      </div>
    </div>`;
}

function box(title, body) {
    return `<div class="servo-wizard-box config-section gui_box grey is-active">
      <div class="gui_box_titlebar"><div class="spacer_box_title">${title}</div></div>
      <div class="spacer_box">${body}</div>
    </div>`;
}

function problemText(p) {
    const group = p.surface ? D.groups.find((g) => g.surfaces.includes(p.surface)) : null;
    const where = group ? `${groupName(group)}${p.fn ? `, ${fnLabel(group, p.fn)}` : ''}` : '';
    return t('servoDeflectionsProblem_' + p.code, [where, p.value ?? p.count ?? '', p.limit ?? '']);
}

function render() {
    const $v = $view();
    if (!D.shown || !$v.length) return;
    $v.toggleClass('is-working', D.working);
    $v.find('[data-action="leave"]').toggleClass('is-disabled', D.working || D.closing);
    const $boxes = $v.find('.servo-wizard-boxes');
    if (D.loading || !D.fc) {
        $boxes.html(`${D.error ? `<p class="servo-wizard-error">${esc(D.error)}</p>` : ''}<p class="servo-wizard-note">${t(D.loading ? 'servoWizardLoading' : 'servoDeflectionsNoBuild')}</p>`);
        return;
    }
    const plan = planGroups(D.fc, D.targets, D.src.ref);
    let html = '';
    if (D.error) html += `<p class="servo-wizard-error">${esc(D.error)}</p>`;
    if (D.note) html += `<p class="servo-wizard-status note note_spacer">${esc(D.note)}</p>`;
    html += `<p>${t('servoDeflectionsIntro')}</p>`;
    html += D.groups.map(groupBox).join('');
    html += box(t('servoDeflectionsSaveTitle'), `
        ${plan.problems.map((p) => `<p class="servo-wizard-warning note note_spacer">${problemText(p)}</p>`).join('')}
        <div class="servo-wizard-buttons">
          <a class="modal__button modal__button--main ${plan.problems.length || D.working ? 'is-disabled' : ''}" data-action="save">${t('servoDeflectionsSave')}</a>
        </div>
        <p class="servo-wizard-note">${t('servoDeflectionsSaveNote')}</p>`);
    $boxes.html(html);
    updateModel();
}

function updateModel() {
    if (!D.viewer || !D.src) return;
    // the unlocked slider's surfaces at its position (the servos follow on the FC; SITL has none)
    const deflections = D.unlocked
        ? surfaceDeflections(D.fc, D.unlocked.key, D.unlocked.fn, D.targets[D.unlocked.key][D.unlocked.fn], D.src.ref) : {};
    // marked (pulsing): only the surfaces that move (roll: one side), not the whole pair
    D.viewer.show(D.src.build, { labels: D.src.labels || {}, marked: Object.keys(deflections), deflections, animate: true, pick: true });
}

/* ---------------- servos ---------------- */

const errorText = (e) => (e && e.message ? e.message : String(e));

// Held servos through the servo wizard's MSP calls, recorded for a lost connection
function holder() {
    if (!D.holder) {
        D.holder = new ServoHolder({
            isArmed: () => servoWizard.fc.isArmed(),
            readOutputs: () => servoWizard.fc.readServoOutputs(),
            writeServoConfig: (index, cfg) => servoWizard.fc.writeServoConfig(index, cfg),
            noteHold: (index, orig) => servoWizard.fc.noteHold(index, orig),
            clearHold: (index) => servoWizard.fc.clearHold(index),
        }, {
            onError: (e) => {
                D.error = errorText(e);
                D.unlocked = null;
                render();
            },
        });
    }
    return D.holder;
}
const isHeld = () => !!D.holder && D.holder.held;

/*
 * The unlocked slider's surface goes to targets [{ index, us }], slowly; every other held
 * servo goes slowly back to where it stood and is released there. The first hold checks
 * that the FC is not armed; nothing is held without the servo positions from the FC.
 */
async function requestHold(targets) {
    if (D.closing || D.working || !D.shown || !D.fc) return;
    const result = await holder().hold(targets, D.fc.servoConfig);
    if (result === 'held') {
        startWatchdog();
        return;
    }
    if (result === 'cancelled' || result === 'busy') return;
    // refused: every slider locked, so nothing may stay held either
    D.error = t({ armed: 'servoWizardPoseArmed', lost: 'servoWizardPoseLost', noOutput: 'servoDeflectionsNoOutput' }[result]);
    D.unlocked = null;
    render();
    releaseAll().catch((e) => {
        D.error = t('servoDeflectionsReleaseFailed', [errorText(e)]);
        render();
    });
}

// Every held servo back and released; rejects if one could not be released (it stays held)
async function releaseAll() {
    try {
        await holder().release();
    } finally {
        if (!isHeld()) stopWatchdog();
    }
}

function startWatchdog() {
    if (D.watchdog) return;
    D.watchdog = setInterval(async () => {
        if (D.watchBusy) return;
        if (!isHeld()) {
            stopWatchdog();
            return;
        }
        D.watchBusy = true;
        let state;
        try {
            state = await holder().watchdog();
        } finally {
            D.watchBusy = false;
        }
        if (state === 'ok' || state === 'idle') return;
        D.error = t({ released: 'servoWizardPoseArmedReleased', lost: 'servoWizardPoseLost', failed: 'servoWizardWatchdogFailed' }[state]);
        D.unlocked = null;
        render();
    }, WATCHDOG_MS);
}

function stopWatchdog() {
    if (D.watchdog) clearInterval(D.watchdog);
    D.watchdog = null;
}

/* ---------------- flow ---------------- */

async function load() {
    D.loading = true;
    D.error = null;
    render();
    try {
        // leftovers of an interrupted session first: a held config must never be read as the original
        await servoWizard.fc.recovered();
        D.src = servoWizard.deflectionSource();
        if (!D.src) throw new Error(t('servoDeflectionsNoBuild'));
        const mix = await servoWizard.fc.loadMixer();
        const cfg = await servoWizard.fc.readServoConfig();
        let offset = FLAPERON_OFFSET_DEFAULT;
        try { offset = (await servoWizard.fc.getSetting('flaperon_throw_offset')) ?? offset; } catch (e) { /* default */ }
        const servoConfig = {};
        Object.values(D.src.servos).forEach((i) => { servoConfig[i] = { ...cfg[i] }; });
        D.fc = { generated: generate(D.src.build), servoOf: D.src.servos, servoConfig, rules: mix.rules,
            logicConditions: mix.logicConditions, flaperonOffset: +offset, ruleConditions: D.src.ruleConditions };
        D.groups = deflectionGroups(D.fc, D.src.ref);
        D.targets = Object.fromEntries(D.groups.map((g) => [g.key, Object.fromEntries(g.functions.map((f) => [f.id, f.value]))]));
    } catch (e) {
        D.fc = null;
        D.error = errorText(e);
    } finally {
        D.loading = false;
        render();
    }
}

/*
 * Save: every servo released first (nothing is written while one is held), then the rules
 * and servo configs (servoWizard.writeDeflections, which writes its backup back on an error).
 * While it runs, the tab change and the disconnect wait (holdsConnection, cleanup) and
 * "back" is disabled.
 */
function save() {
    if (D.working || D.closing) return D.saving;
    const plan = planGroups(D.fc, D.targets, D.src.ref);
    if (plan.problems.length) return D.saving;
    D.working = true;
    D.error = null;
    D.note = null;
    holder().cancel();
    D.unlocked = null;
    render();
    D.saving = (async () => {
        try {
            await releaseAll();
            await servoWizard.writeDeflections(plan, plan.ref, { rules: D.fc.rules, servoConfig: D.fc.servoConfig });
            GUI.log(t('servoDeflectionsSaved'));
            if (!D.closing) await load();
            D.note = t('servoDeflectionsSaved');
        } catch (e) {
            D.error = errorText(e);
            // the reload shows the FC as it is now
            if (!D.closing) await load().catch(() => {});
        } finally {
            D.working = false;
            D.saving = null;
            render();
        }
    })();
    return D.saving;
}

/*
 * One slider unlocked at a time: unlocking one locks every other at once (the page shows it
 * right away); its surface then goes slowly to that slider's value, servos of other
 * surfaces slowly back to where they stood. Locking it releases its servos. Any change of
 * the lock voids a hold still waiting for the FC's answer.
 */
function setUnlocked(next) {
    holder().cancel();
    D.unlocked = next;
    render();
    if (!next) return releaseAll();
    return requestHold(holdTargets(D.fc, next.key, next.fn, D.targets[next.key][next.fn], D.src.ref));
}

function show() {
    $('.tab-mixer').addClass('servo-wizard-active');
    $view().removeClass('is-hidden');
    $('#content').scrollTop(0);
    D.shown = true;
    D.closing = false;
    holder().cancel();
    D.unlocked = null;   // every slider locked on opening
    D.note = null;
    const stage = $view().find('.servo-wizard-stage').empty()[0];
    D.viewer = stage ? createServoWizardViewer(stage, { onPick: pickSurface }) : null;
    // MANUAL in the background while the page is open (stick inputs give the full throws)
    servoWizard.fc.manual(true).catch((e) => console.error('throws wizard', e));
    load();
}

// A click on the model scrolls to that surface's box
function pickSurface(id) {
    const group = D.groups.find((g) => g.surfaces.includes(id));
    if (!group) return;
    const el = $view().find(`.servo-deflections-box[data-group="${group.key}"]`)[0];
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function hide() {
    D.shown = false;
    D.unlocked = null;
    if (D.viewer) D.viewer.dispose();
    D.viewer = null;
    $view().addClass('is-hidden').removeClass('is-working');
    $view().find('.servo-wizard-stage').empty();
    $('.tab-mixer').removeClass('servo-wizard-active');
    if (D.ctx && D.ctx.refresh) D.ctx.refresh();
    return servoWizard.fc.manual(false);
}

// Back to the mixer: not while saving, and not while a servo could not be released
async function leave() {
    if (D.working || D.closing) return;
    D.closing = true;
    holder().cancel();
    D.unlocked = null;
    render();
    try {
        await releaseAll();
    } catch (e) {
        D.closing = false;
        D.error = t('servoDeflectionsReleaseFailed', [errorText(e)]);
        render();
        return;
    }
    try {
        await hide();
    } catch (e) {
        D.error = errorText(e);
        render();
    } finally {
        D.closing = false;
    }
}

function bind() {
    const $v = $view();
    $v.off('.servoDeflections');
    $v.on('input.servoDeflections', '.servo-deflections-slider', function () {
        const key = this.dataset.group;
        const fn = this.dataset.fn;
        if (!isUnlocked(key, fn)) return;
        const pct = +this.value;
        D.targets[key][fn] = pct;
        D.error = null;
        $(this).siblings('output').text(`${pct} %`);
        updateModel();
        requestHold(holdTargets(D.fc, key, fn, pct, D.src.ref)).catch((e) => console.error('throws wizard', e));
    });
    // the end of a drag: the save box shows the problems of the new values
    $v.on('change.servoDeflections', '.servo-deflections-slider', () => render());
    $v.on('change.servoDeflections', '[data-lock-group]', function () {
        const next = this.checked ? null : { key: this.dataset.lockGroup, fn: this.dataset.lockFn };
        setUnlocked(next).catch((e) => {
            D.error = t('servoDeflectionsReleaseFailed', [errorText(e)]);
            render();
        });
    });
    $v.on('click.servoDeflections', '[data-action]', function (e) {
        e.preventDefault();
        if (this.classList.contains('is-disabled')) return;
        const a = this.dataset.action;
        if (a === 'leave') leave().catch((err) => console.error('throws wizard', err));
        if (a === 'save') save();
    });
}

const servoDeflections = {
    // Mixer tab load: refresh redraws the mixer table after a save
    init(ctx) {
        D.ctx = ctx || null;
        // a new tab load: holds of an earlier one are the recovery record's (servoWizard.init)
        stopWatchdog();
        D.holder = null;
        D.saving = null;
        D.working = false;
        D.closing = false;
        bind();
        $('#servo-deflections-button').off('click').on('click', (e) => {
            e.preventDefault();
            if ($('#servo-deflections-button').hasClass('disabled')) return;
            if (!servoWizard.deflectionSource()) {
                GUI.log(t('servoDeflectionsNoBuild'));
                this.updateVisibility();
                return;
            }
            show();
        });
        this.updateVisibility();
    },

    // Airplanes only; greyed until the servo wizard has run (its rules are on the FC)
    updateVisibility() {
        const airplane = FC.MIXER_CONFIG.platformType == PLATFORM.AIRPLANE;
        // the configurator's greyed button (src/css/main.css .default_btn a.disabled)
        $('#servo-deflections-open').toggleClass('is-hidden', !airplane);
        $('#servo-deflections-button').toggleClass('disabled', airplane && !servoWizard.deflectionSource());
    },

    // Held servos and a running save are RAM state: the disconnect waits for cleanup()
    holdsConnection() {
        return isHeld() || D.working;
    },

    /*
     * Tab change, disconnect: a running save ends first (on an error it writes its backup
     * back), then every servo is released. If a release fails the recovery record stays and
     * the next connection to this FC undoes it (servoWizard recovery).
     */
    cleanup(callback) {
        const done = () => {
            // nothing may write to the FC after this tab (or to the next FC after a disconnect):
            // a servo still held is left to its recovery record
            stopWatchdog();
            if (isHeld()) D.holder = null;
            const off = D.shown ? hide() : Promise.resolve();
            off.catch(() => {}).finally(() => {
                D.closing = false;
                if (callback) callback();
            });
        };
        D.closing = true;
        holder().cancel();
        D.unlocked = null;
        // The tab change cannot be refused (GUI.tab_switch_cleanup goes on after the callback):
        // a failed slow release falls back to the original configs at once; if that fails too,
        // the recovery record stays and the next connection or mixer tab load undoes it.
        Promise.resolve(D.saving).catch(() => {})
            .then(() => releaseAll())
            .catch(() => holder().releaseNow())
            .catch((e) => GUI.log(t('servoDeflectionsReleaseFailed', [errorText(e)])))
            .finally(done);
    },
};

export default servoDeflections;

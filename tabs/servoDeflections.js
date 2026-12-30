'use strict';

/*
 * Throws Wizard (Mixer tab, box "Mixer preset"): for a build of the servo wizard, one box per
 * control surface, left and right on their own, with its two endpoints (up / down, left / right,
 * retracted / extended) and its neutral point: the servo's min, max and middle in us, as on the
 * Outputs tab, each with a slider and a number field. No value changes another one
 * (js/servoDeflections.js). Every value is locked until its button frees it; on opening all
 * are locked and only one can be unlocked at a time (two values of one surface would ask its
 * servo for two positions at once). The unlocked value holds its servo there (rate 0, middle =
 * position, RAM only, as the servo wizard's identification), so the throw can be measured on
 * the airplane.
 * Flaps and ailerons also have their camber (speed, thermal) and butterfly positions as values,
 * the servo output in that switch position (js/servoDeflections.js).
 * "Save" writes the changed servos and the rates of the position rules that changed, and saves
 * them to EEPROM; servo rate and every other rule stay as they are (the rule weights are set on
 * the Mixer tab). Can be opened any time later, to set the throws found in flight.
 * The button stays greyed until the servo wizard has run (its rules are on the FC).
 *
 * Safety: nothing is driven while the FC is armed; while servos are held or unsaved a
 * watchdog reads the status every second and puts the loaded values back when the FC is armed
 * or does not answer. It also shows when MANUAL is not on.
 * A servo is held from where it stands (read from the FC); locking releases it where it stands
 * with the values set on the page, which stay in RAM unsaved until "Save" (ServoHolder,
 * js/servoDeflections.js). Leaving the page, the tab or the connection puts the values as
 * loaded back, slowly, and waits for a running save (cleanup, holdsConnection); arming or no
 * answer puts them back at once; "back" refuses while a servo could not be released.
 */

import FC from './../js/fc';
import GUI from './../js/gui';
import i18n from './../js/localization';
import { PLATFORM } from './../js/model';
import { generateBuild, isTilt } from './../js/vtolBuild.js';
import { isPositionRule } from './../js/servoWizardGenerator';
import { servoBoxes, limitValue, sliderRange, changedServos, beyondAutotrim, surfaceDeflection, ServoHolder,
    isPosition, positionRules, loadedPositions, positionAt, setPosition, changedRules, positionMemory } from './../js/servoDeflections';
import { createServoWizardViewer } from './../js/servoWizardViewer';
import servoWizard from './servoWizard';

const WATCHDOG_MS = 1000;

const D = {
    shown: false,
    loading: false,
    working: false,
    error: null,
    note: null,
    src: null,          // servoWizard.deflectionSource()
    boxes: [],          // servoBoxes(): one per control surface
    loaded: null,       // { servo index: config } as on the FC
    edited: {},         // the same with the values set on the page
    positions: {},      // positionRules(): the camber and butterfly rules as loaded
    outputs: {},        // { servo index: { role: us } }: the positions as set on the page
    unlocked: null,     // { index, field }: the one unlocked value
    holder: null,       // ServoHolder: the held servos
    saving: null,       // promise of a running save (cleanup waits for it)
    closing: false,     // leaving the page, the tab or the connection: no new hold
    watchdog: null,
    watchBusy: false,
    viewer: null,
    tips: null,         // jBox tooltips of the help icons
    ctx: null,
};

const t = (key, params) => i18n.getMessage(key, params);
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $view = () => $('#servo-deflections-view');
const errorText = (e) => (e && e.message ? e.message : String(e));
// Calls that are not awaited handle their own errors; anything that still escapes is logged
const logError = (e) => console.error('throws wizard', e);

/* ---------------- page ---------------- */

const isUnlocked = (index, field) => D.unlocked?.index === index && D.unlocked.field === field;
// A value as it is now: an endpoint or the middle as edited, a position where the servo goes
// with the edited servo config
const valueOf = (index, field) => (isPosition(field)
    ? positionAt(D.edited[index], D.outputs[index][field], D.positions[index][field]).us : D.edited[index][field]);
const changedPositions = () => changedRules(D.positions, D.edited, D.outputs);

// Help of a value: neutral point, camber or butterfly position; the others are endpoints
const ROW_HELP = { neutral: 'servoDeflectionsNeutralHelp', camberSpeed: 'servoDeflectionsCamberHelp',
    camberThermal: 'servoDeflectionsCamberHelp', butterfly: 'servoDeflectionsButterflyHelp' };

// A value: its button takes the servo there and frees the slider, a second click locks it again
const valueRow = ({ index }, { id, field }) => positionRow({ label: t('servoDeflectionsFn_' + id), open: isUnlocked(index, field), disabled: D.working,
    value: `data-servo="${index}" data-field="${field}"`, set: `data-set-servo="${index}" data-set-field="${field}"`,
    help: t(ROW_HELP[id] || 'servoDeflectionsEndHelp') });

// Button, slider and number of one position in us; value, set: data attributes of the inputs and of the button
function positionRow({ label, open, disabled, value, set, help }) {
    const input = `${value} aria-label="${label}" ${open && !disabled ? '' : 'disabled'}`;
    return `<div class="servo-deflections-fn ${open ? 'is-selected' : ''}">
      <a class="modal__button ${open ? 'modal__button--main' : ''} ${disabled ? 'is-disabled' : ''}" ${set}>${label}</a>
      <input type="range" class="servo-deflections-slider" step="1" ${input}>
      <div class="servo-wizard-outputs"><input type="number" class="servo-deflections-value" min="500" max="2500" step="1" ${input}>
        ${servoWizard.helpIcon(help)}</div>
    </div>`;
}

function surfaceBox(b) {
    return `<div class="servo-wizard-box servo-deflections-box config-section gui_box grey" data-box="${b.index}">
      <div class="gui_box_titlebar"><div class="spacer_box_title">
        ${esc(servoWizard.surfaceName(b.surface))} <span class="servo-deflections-servo">S${b.index}</span>
      </div></div>
      <div class="spacer_box">
        ${b.rows.map((row) => valueRow(b, row)).join('')}
        ${warningP('servo-deflections-autotrim', t('servoDeflectionsAutotrim'))}
      </div>
    </div>`;
}

// The wizards' warning note; cls names it for the toggles that show or hide it in place
const warningP = (cls, html, shown = true) =>
    `<p class="servo-wizard-warning note note_spacer ${cls}" ${shown ? '' : 'style="display: none"'}>${html}</p>`;

function box(title, body) {
    return `<div class="servo-wizard-box config-section gui_box grey is-active">
      <div class="gui_box_titlebar"><div class="spacer_box_title">${title}</div></div>
      <div class="spacer_box">${body}</div>
    </div>`;
}

const errorHtml = () => (D.error ? `<p class="servo-wizard-error">${esc(D.error)}</p>` : '');

function disposeTips() {
    if (D.tips) D.tips.destroy();
    D.tips = null;
}

function render() {
    const $v = $view();
    if (!D.shown || !$v.length) return;
    $v.toggleClass('is-working', D.working);
    $v.find('[data-action="leave"]').toggleClass('is-disabled', D.working || D.closing);
    const $boxes = $v.find('.servo-wizard-boxes');
    if (D.loading || !D.loaded) {
        $boxes.html(`${errorHtml()}<p class="servo-wizard-note">${t(D.loading ? 'servoWizardLoading' : 'servoDeflectionsNoBuild')}</p>`);
        return;
    }
    let html = errorHtml();
    if (D.note) html += `<p class="servo-wizard-status note note_spacer">${esc(D.note)}</p>`;
    html += `<p>${t('servoDeflectionsIntro')}</p>`;
    html += warningP('servo-deflections-manual', t('servoWizardManualOff'), servoWizard.fc.manualOff());
    html += D.boxes.map(surfaceBox).join('');
    html += box(t('servoDeflectionsSaveTitle'), `
        ${warningP('servo-deflections-unsaved', t('servoDeflectionsUnsaved'))}
        <div class="servo-wizard-buttons">
          <a class="modal__button modal__button--main" data-action="save">${t('servoDeflectionsSave')}</a>
        </div>
        <p class="servo-wizard-note">${t('servoDeflectionsSaveNote')}</p>`);
    disposeTips();
    $boxes.html(html);
    D.tips = servoWizard.attachTips($boxes);
    D.boxes.forEach((b) => updateBox(b));
    updateModel();
}

/*
 * The values of a box as they are now, in place: a render would end a drag and take the focus
 * from the field. dragged: the slider in use, whose range stays until it is let go.
 */
function updateBox(b, dragged) {
    const cfg = D.edited[b.index];
    const $b = $view().find(`[data-box="${b.index}"]`);
    if (!dragged) $b.find('.servo-deflections-slider').attr(sliderRange(cfg));
    $b.find('[data-field]').each(function () { this.value = valueOf(b.index, this.dataset.field); });
    $b.find('.servo-deflections-autotrim').toggle(beyondAutotrim(b.surface, cfg));
    const changed = changedServos(D.loaded, D.edited).length > 0 || changedPositions().length > 0;
    $view().find('[data-action="save"]').toggleClass('is-disabled', !changed || D.working);
    $view().find('.servo-deflections-unsaved').toggle(changed);
}

function updateModel() {
    if (!D.viewer || !D.src) return;
    // the unlocked value's surface at its position (the servo follows on the FC; SITL has none)
    const b = D.unlocked && D.boxes.find((x) => x.index === D.unlocked.index);
    const deflections = b ? { [b.surface.id]: surfaceDeflection(D.edited[b.index], D.unlocked.field, valueOf(b.index, D.unlocked.field)) } : {};
    D.viewer.show(D.src.build, { labels: D.src.labels || {}, marked: Object.keys(deflections), deflections, animate: true, pick: true });
}

/* ---------------- servos ---------------- */

// Held servos through the servo wizard's MSP calls, recorded for a lost connection
const newHolder = (onError) => new ServoHolder({ ...servoWizard.fc, readOutputs: servoWizard.fc.readServoOutputs }, { onError });

function holder() {
    D.holder ??= newHolder((e) => {
        D.error = errorText(e);
        D.unlocked = null;
        render();
    });
    return D.holder;
}
// Held servos, or configs left in RAM unsaved after a lock (ServoHolder.dirty)
const isHeld = () => !!D.holder && D.holder.dirty;

/*
 * The servo of the unlocked value goes there, slowly; every other held servo goes slowly to
 * where it stands with the values set on the page and is released there with them (a changed
 * neutral point is its neutral point from then on). The first hold checks that the FC is not
 * armed; nothing is held without the servo positions from the FC.
 */
async function holdUnlocked() {
    if (D.closing || D.working || !D.shown || !D.unlocked) return;
    const { index, field } = D.unlocked;
    const result = await holder().hold([{ index, us: valueOf(index, field) }], D.loaded, D.edited);
    if (['held', 'cancelled', 'busy'].includes(result)) return;
    // refused: every value locked, so nothing may stay held either
    D.error = t({ armed: 'servoWizardPoseArmed', lost: 'servoWizardPoseLost', noOutput: 'servoDeflectionsNoOutput' }[result]);
    D.unlocked = null;
    render();
    holder().release().catch(releaseFailed);
}

// A servo could not be released: said on the page
function releaseFailed(e) {
    // errorHtml escapes it
    D.error = t('servoDeflectionsReleaseFailed', { 1: errorText(e), interpolation: { escapeValue: false } });
    render();
}

// While the page is open: MANUAL on the FC (shown if not), and while servos are held or
// unsaved, the arming status (released at once when armed or not answering)
async function watchdogTick() {
    // in place: a render would end a drag
    $view().find('.servo-deflections-manual').toggle(servoWizard.fc.manualTick());
    if (D.watchBusy || !isHeld()) return;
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
}

function startWatchdog() {
    if (D.watchdog) return;
    D.watchdog = setInterval(() => {
        watchdogTick().catch(logError);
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
        const cfg = await servoWizard.fc.readServoConfig();
        D.loaded = Object.fromEntries(Object.values(D.src.servos).map((i) => [i, { ...cfg[i] }]));
        D.edited = structuredClone(D.loaded);
        // tilt servos have their positions in the servo wizard
        const surfaces = generateBuild(D.src.build).surfaces.filter((s) => !isTilt(s));
        // the FC's servo rules only for a build with camber or butterfly positions (the read
        // replaces the Mixer tab's copy of the rules)
        const withPositions = surfaces.some((s) => s.rules.some((r) => isPositionRule(s, r)));
        const fcRules = withPositions ? await servoWizard.fc.readServoRules() : [];
        D.positions = positionRules(surfaces, D.src.servos, fcRules, D.src.lcRules);
        D.outputs = loadedPositions(D.positions, D.loaded);
        D.boxes = servoBoxes(surfaces, D.src.servos, D.loaded, D.positions);
    } catch (e) {
        D.loaded = null;
        D.error = errorText(e);
    } finally {
        D.loading = false;
        render();
    }
}

/*
 * Save: every servo released first (nothing is written while one is held), then the servo
 * configs the user changed and the position rules whose rate changed (servoWizard.writeDeflections,
 * which writes configs and rates as loaded back on an error). No other servo rule is written.
 * While it runs, the tab change and the disconnect wait (holdsConnection, cleanup) and
 * "back" is disabled.
 */
function save() {
    if (D.working || D.closing) return D.saving;
    const servos = changedServos(D.loaded, D.edited);
    const ruleWrites = changedPositions();
    if (!servos.length && !ruleWrites.length) return D.saving;
    const memory = positionMemory(D.positions, D.edited, D.outputs);
    D.working = true;
    D.error = null;
    D.note = null;
    holder().cancel();
    D.unlocked = null;
    render();
    D.saving = servoWizard.fc.writing(async () => {
        try {
            await holder().release();
            // RAM already has the values set on the page: they are written and saved as they are
            // (no jump). They stay recorded as unsaved until right before the EEPROM write (the
            // EEPROM refuses while servos are recorded, manualMode.without).
            await servoWizard.writeDeflections(servos, D.loaded, ruleWrites, memory, () => holder().forgetUnsaved());
            GUI.log(t('servoDeflectionsSaved'));
            if (!D.closing) await load();
            D.note = t('servoDeflectionsSaved');
        } catch (e) {
            // refused before anything was written (armed, no answer): the configs as loaded back
            // at once; after a write error writeDeflections wrote them back already
            await holder().releaseNow().catch(logError);
            // the reload shows the FC as it is now (load clears the error, so it comes after)
            if (!D.closing) await load();
            throw e; // mixed profiles: told in a dialog before the reload (writing)
        }
    }).catch((e) => {
        logError(e);
        D.error = errorText(e);
        // a flip of the profile switch reloads the tab after this (GUI.updateProfileChange): the page is gone then
        GUI.log(esc(D.error));
    }).finally(() => { // not before writing has read what the save left
        D.working = false;
        D.saving = null;
        render();
    });
    return D.saving;
}

/*
 * One value unlocked at a time: unlocking one locks every other at once (the page shows it
 * right away); its servo then goes slowly to that value, another held servo slowly to where it
 * stands with the values set on the page. Locking it releases its servo there. Any change of
 * the lock voids a hold still waiting for the FC's answer.
 */
function setUnlocked(next) {
    holder().cancel();
    D.unlocked = next;
    D.error = null;
    D.note = null;
    render();
    if (!next) return holder().release();
    servoWizard.fc.manual(true).catch(logError); // not set if the page was opened while armed
    return holdUnlocked();
}

// A new value for the unlocked one, from its slider or its number field
function setValue(input, dragged) {
    const index = +input.dataset.servo;
    const { field } = input.dataset;
    if (!isUnlocked(index, field)) return;
    const us = input.value === '' ? Number.NaN : +input.value;
    // a position goes where the servo can be put with whole % of rule rate
    if (Number.isFinite(us) && isPosition(field)) {
        D.outputs[index][field] = setPosition(D.edited[index], us, D.positions[index][field], valueOf(index, field)).us;
    } else if (Number.isFinite(us)) {
        D.edited[index][field] = limitValue(D.edited[index], field, us);
    }
    updateBox(D.boxes.find((b) => b.index === index), dragged);
    updateModel();
    holdUnlocked().catch(logError);
}

function show() {
    $('.tab-mixer').addClass('servo-wizard-active');
    $view().removeClass('is-hidden');
    $('#content').scrollTop(0);
    D.shown = true;
    D.closing = false;
    holder().cancel();
    D.unlocked = null;   // every value locked on opening
    D.note = null;
    const stage = $view().find('.servo-wizard-stage').empty()[0];
    D.viewer = stage ? createServoWizardViewer(stage, { onPick: pickSurface }) : null;
    // MANUAL in the background while the page is open: a free servo follows the sticks alone
    servoWizard.fc.manual(true).catch(logError);
    startWatchdog();
    load().catch(logError);
}

// A click on the model scrolls to that surface's box
function pickSurface(id) {
    const b = D.boxes.find((x) => x.surface.id === id);
    const el = b && $view().find(`[data-box="${b.index}"]`)[0];
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function hide() {
    D.shown = false;
    D.unlocked = null;
    stopWatchdog();
    if (D.viewer) D.viewer.dispose();
    D.viewer = null;
    disposeTips();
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
        await holder().release(true); // the values as loaded back, also the unsaved ones
    } catch (e) {
        D.closing = false;
        releaseFailed(e);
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
    $v.on('input.servoDeflections', '.servo-deflections-slider', function () { setValue(this, true); });
    // the end of a drag, and a number typed or stepped
    $v.on('change.servoDeflections', '[data-field]', function () { setValue(this, false); });
    $v.on('click.servoDeflections', '[data-set-servo]', function () {
        if (this.classList.contains('is-disabled')) return;
        const index = +this.dataset.setServo;
        const { setField: field } = this.dataset;
        setUnlocked(isUnlocked(index, field) ? null : { index, field }).catch(releaseFailed);
    });
    $v.on('click.servoDeflections', '[data-action]', function (e) {
        e.preventDefault();
        if (this.classList.contains('is-disabled')) return;
        const a = this.dataset.action;
        if (a === 'leave') leave().catch(logError);
        if (a === 'save') Promise.resolve(save()).catch(logError);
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
            .then(() => holder().release(true))
            .catch(() => holder().releaseNow())
            .catch((e) => GUI.log(t('servoDeflectionsReleaseFailed', [errorText(e)])))
            .finally(done);
    },
};

export { newHolder, positionRow };
export default servoDeflections;

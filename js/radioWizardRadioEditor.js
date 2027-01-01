'use strict';

// Editor of a custom radio in the Modes tab. Elements come from the bar by drag and drop or a click and are moved by
// dragging them; a click on one opens its dialog.
// env, where the names do not say it: readCard() resolves to the radio.yml text, null = cancelled. persist(edit) stores the
// editor state, null = closed. saved() and removed() get the new list, the tab stores and registers it.
// run(action) runs an async action unless another action or dialog of the wizard is running.

import { renderAvatarSvg } from './radioAvatarSvg.js';
import { createPointerDrag, svgPoint } from './radioWizardPointerDrag.js';
import { dragPlace } from './radioAvatarPositions.js';
import { CORE_ROLES, ELEMENT_TYPES, SCHEMA_FAMILIES, coreCandidates, effectiveCore, allowedTypes, boardSchema, importRadioYaml, RADIO_NAME_MAX, NAME_PROBLEMS } from './radioSetup/index.js';
import {
    newDraft, addElement, moveElement, updateElement, removeElement, setCoreRole, setRadioName, setFamily, applyRadioYaml,
    draftProblems, planRadioSave, saveRadio, removeRadio, draftUnsaved, draftAvatarModel, facePlace, nameFixed,
} from './radioWizardRadio.js';

const DRAG_TYPE = 'text/plain';
const FACE_TITLES = Object.freeze({ front: 'auxiliaryRadioWizardAvatarFront', top: 'auxiliaryRadioWizardAvatarTop' });

export function createRadioEditor(env) {
    let edit = null;
    let model = null;
    const { $root } = env;
    const t = (key, params) => env.text(key, params);
    const cancelOr = (key) => [{ label: t('auxiliaryRadioWizardDialogCancel'), value: null }, { label: t(key), value: true, main: true }];

    const $name = $('<input type="text" spellcheck="false">').attr('maxlength', RADIO_NAME_MAX);
    const button = (key, action) => $('<div class="btn default_btn narrow">').append($('<a href="#">').attr('data-action', action).text(t(key)));
    const withHelp = ($button, key) => $('<div class="radio-wizard-actions">').append($button, env.help(key));
    const $save = button('auxiliaryRadioWizardRadioSave', 'save');
    const $remove = button('auxiliaryRadioWizardRadioRemove', 'remove');
    const $read = withHelp(button('auxiliaryRadioWizardRadioRead', 'read'), 'auxiliaryRadioWizardRadioReadHelp').toggle(Boolean(env.cardAvailable));
    $('<div class="radio-wizard-options">')
        .append($('<label>').append($('<span>').text(t('auxiliaryRadioWizardRadioName'))).append($name))
        .append(withHelp($save, 'auxiliaryRadioWizardRadioSaveHelp'), $remove, $read, button('auxiliaryRadioWizardRadioClose', 'close'))
        .appendTo($root);
    $('<div class="note">').append($('<div class="note_spacer">').append($('<p>').text(t('auxiliaryRadioWizardRadioHelp')))).appendTo($root);
    const $board = $('<div class="radio-wizard-options">').appendTo($root);
    const $unchecked = $('<p class="note note_spacer">').appendTo($root).hide();
    const $bar = $('<div class="radio-wizard-options">').appendTo($root);
    const $avatar = $('<div class="radio-wizard-radio-avatar">').appendTo($root);
    const $core = $('<div class="radio-wizard-options">').appendTo($root);
    const $errors = $('<ul class="radio-wizard-errors">').appendTo($root);

    const update = function (draft) {
        edit = { ...edit, draft };
        env.persist(edit);
        render();
        env.changed();
    };

    const chip = function (label, data) {
        return $('<div class="btn default_btn narrow" draggable="true">')
            .append($('<a href="#">').text(label))
            .on('dragstart', function (e) {
                e.originalEvent.dataTransfer.setData(DRAG_TYPE, JSON.stringify(data));
                e.originalEvent.dataTransfer.effectAllowed = 'copy';
            })
            .on('click', function (e) {
                // In a row across the upper front; one spot for all would stack them.
                e.preventDefault();
                const n = edit ? edit.draft.elements.length : 0;
                place(data, { face: 'front', x: 0.2 + (n % 7) * 0.1, y: 0.25 + Math.floor(n / 7) % 3 * 0.12 });
            });
    };

    const renderButtons = function () {
        $save.toggleClass('disabled', edit.savedId !== null && !draftUnsaved(edit, env.radios()));
        $remove.toggleClass('disabled', edit.savedId === null);
    };

    const render = function () {
        if (!edit) {
            return;
        }
        const { draft } = edit;
        if ($name.val() !== draft.name) {
            $name.val(draft.name);
        }
        renderButtons();

        $board.empty();
        $unchecked.hide();
        if (draft.edgetx) {
            $board.append($('<span>').text(t('auxiliaryRadioWizardRadioBoard', [draft.edgetx.board, draft.edgetx.semver || '?'])));
            const schema = boardSchema(draft.edgetx.board);
            if (schema && !schema.checked) {
                const $family = $('<select>').append($('<option>').val('').text('-'));
                SCHEMA_FAMILIES.forEach(function (family) {
                    $family.append($('<option>').val(family).text(t('auxiliaryRadioWizardRadioFamily_' + family)));
                });
                $family.val(draft.edgetx.family || '').on('change', function () {
                    update(setFamily(edit.draft, $(this).val()));
                });
                $board.append($('<label>').append($('<span>').text(t('auxiliaryRadioWizardRadioFamily'))).append($family, env.help('auxiliaryRadioWizardRadioFamilyHelp')));
                $unchecked.text(t('auxiliaryRadioWizardRadioUnchecked', [draft.edgetx.board])).show();
            }
        } else {
            $board.append($('<span>').text(t('auxiliaryRadioWizardRadioBoardNone')));
        }

        $bar.empty().append($('<span>').text(t('auxiliaryRadioWizardRadioBar')));
        ELEMENT_TYPES.forEach(function (type) {
            $bar.append(chip(t('auxiliaryRadioWizardRadioType_' + type), { type: type }));
        });
        draft.bar.forEach(function (item) {
            $bar.append(chip(item.name, { from: item.name }));
        });

        drawAvatar();

        $core.empty();
        const core = effectiveCore(draft.elements, draft.core);
        CORE_ROLES.forEach(function (role) {
            const $select = $('<select>').attr('data-role', role);
            const candidates = coreCandidates(role, draft.elements);
            if (!core[role]) {
                $select.append($('<option>').val('').text('-'));
            }
            candidates.forEach(function (name) {
                $select.append($('<option>').val(name).text(name));
            });
            $select.val(core[role] || '').prop('disabled', candidates.length === 0);
            $core.append($('<label>').append($('<span>').text(t('auxiliaryRadioWizardRadioCore' + role))).append($select));
        });
        $core.append(env.help('auxiliaryRadioWizardRadioCoreHelp'));
        const problems = draftProblems(draft);
        // Only a note, the radio can be saved with it.
        if (!problems.length && !core.STAB) problems.push({ code: 'NO_STAB', params: [] });
        $errors.empty().append(problems.map(function (problem) {
            return $('<li>').text(t('auxiliaryRadioWizardRadioCore_' + problem.code, problem.params));
        }));
    };

    const drawAvatar = function () {
        const focused = $(document.activeElement).closest('.radio-wizard-radio-avatar [data-sw]').attr('data-sw');
        model = draftAvatarModel(edit.draft);
        $avatar.empty();
        model.faces.forEach(function (face) {
            $('<div class="radio-avatar-view">').attr('data-face', face)
                .append($('<p class="radio-avatar-face">').text(t(FACE_TITLES[face])))
                .append(renderAvatarSvg(model, face, env.avatarTexts()))
                .appendTo($avatar);
        });
        if (focused) {
            $avatar.find('.editable[tabindex][data-sw="' + focused + '"]')[0]?.focus({ preventScroll: true });
        }
    };

    // null = beside the housing
    const placeAt = function (clientX, clientY) {
        const svg = document.elementFromPoint(clientX, clientY)?.closest('.radio-wizard-radio-avatar svg.radio-avatar-svg');
        if (!svg || !model) {
            return null;
        }
        const p = svgPoint(svg, clientX, clientY);
        return facePlace(model, p.face, p.x, p.y);
    };

    const place = function (data, at) {
        if (!edit || !at) {
            return;
        }
        const result = addElement(edit.draft, { type: data.type || null, from: data.from || null, ...at });
        if (result.name) {
            update(result.draft);
        }
    };

    const openElement = async function (name) {
        const element = edit && edit.draft.elements.find(function (e) { return e.name === name; });
        if (!element) {
            return;
        }
        const $box = $('<div class="radio-wizard-control free">');
        $('<div class="radio-wizard-control__head">').append($('<span>').text(element.name)).appendTo($box);
        const row = function (label, $choice, $help) {
            return $('<div class="radio-wizard-control__row">').append($('<span>')).append($('<span>').text(label).append($help)).append($choice).appendTo($box);
        };
        const $elementName = $('<input type="text" spellcheck="false">').val(element.name).prop('disabled', nameFixed(element));
        row(t('auxiliaryRadioWizardCustomName'), $elementName);
        const $type = $('<select>');
        allowedTypes(element).forEach(function (type) {
            $type.append($('<option>').val(type).text(t('auxiliaryRadioWizardRadioType_' + type)));
        });
        $type.val(element.type).prop('disabled', allowedTypes(element).length < 2);
        row(t('auxiliaryRadioWizardType'), $type, env.help('auxiliaryRadioWizardRadioElementTypeHelp'));
        const notes = element.source ? [t('auxiliaryRadioWizardRadioElementSource', [element.source, element.edgetxType || '?'])] : [];
        const answer = await env.ask({
            title: element.name,
            body: $box,
            notes: notes,
            buttons: [
                { label: t('auxiliaryRadioWizardRadioElementRemove'), value: 'remove' },
                { label: t('auxiliaryRadioWizardDialogCancel'), value: null },
                { label: t('auxiliaryRadioWizardDialogOk'), value: true, main: true },
            ],
        });
        if (!edit || !edit.draft.elements.some(function (e) { return e.name === name; })) {
            return;
        }
        if (answer === 'remove') {
            update(removeElement(edit.draft, name));
            return;
        }
        if (answer !== true) {
            return;
        }
        const result = updateElement(edit.draft, name, { name: $elementName.val(), type: $type.val() });
        if (!result.ok) {
            const key = NAME_PROBLEMS.includes(result.code) ? 'auxiliaryRadioWizardName_' : 'auxiliaryRadioWizardRadioElement_';
            env.notice(element.name, { error: t(key + result.code, result.params) });
            return;
        }
        update(result.draft);
    };

    // While typing the avatar is not drawn again; the draft is stored when the field is left (change).
    $name.on('input', function () {
        edit = { ...edit, draft: setRadioName(edit.draft, $(this).val()) };
        renderButtons();
        env.changed();
    }).on('change', function () {
        env.persist(edit);
    });
    $core.on('change', 'select', function () {
        update(setCoreRole(edit.draft, $(this).attr('data-role'), $(this).val()));
    });
    $root.on('click', '.radio-wizard-options a[data-action]', function (e) {
        e.preventDefault();
        const $link = $(this);
        if ($link.parent().hasClass('disabled')) {
            return;
        }
        const actions = { save: save, remove: remove, read: read, close: close };
        env.run(function () { return actions[$link.attr('data-action')]($link.text()); });
    });
    $avatar
        .on('dragover', '.radio-avatar-view', function (e) {
            e.preventDefault();
            e.originalEvent.dataTransfer.dropEffect = 'copy';
        })
        .on('drop', '.radio-avatar-view', function (e) {
            e.preventDefault();
            let data = null;
            try {
                data = JSON.parse(e.originalEvent.dataTransfer.getData(DRAG_TYPE));
            } catch {
                data = null;
            }
            if (data && typeof data === 'object') {
                place(data, placeAt(e.originalEvent.clientX, e.originalEvent.clientY));
            }
        })
        .on('keydown', '.editable[data-sw]', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                const name = $(this).attr('data-sw');
                env.run(function () { return openElement(name); });
            }
        });
    const drag = createPointerDrag({
        $area: $avatar,
        selector: '[data-sw], [data-el]',
        ns: '.radioWizardRadio',   // also drops the handlers of an editor of an earlier opening of the tab
        start: function (target) {
            const name = $(target).attr('data-sw') || $(target).attr('data-el');
            return edit && edit.draft.elements.some(function (el) { return el.name === name; }) ? name : null;
        },
        click: function (name) {
            if (edit) {
                env.run(function () { return openElement(name); });
            }
        },
        end: function (name, from, to) {
            const at = edit ? dragPlace(model, name, from, to) : null;
            if (at) {
                update(moveElement(edit.draft, name, at.face, at.x, at.y));
            }
        },
    });

    const save = async function (title) {
        const plan = planRadioSave(env.radios(), edit.draft);
        if (!plan.ok) {
            const key = plan.kind === 'name' ? 'auxiliaryRadioWizardName_' : 'auxiliaryRadioWizardRadioCore_';
            await env.notice(title, { error: t(key + plan.code, plan.params) });
            return;
        }
        if (plan.overwrites) {
            const answer = await env.ask({
                title: title,
                intro: t('auxiliaryRadioWizardRadioOverwrite', [plan.overwrites.name]),
                buttons: cancelOr('auxiliaryRadioWizardRadioOverwriteYes'),
            });
            if (answer !== true || !edit) {
                return;
            }
        }
        const now = planRadioSave(env.radios(), edit.draft);
        if (!now.ok || now.name !== plan.name || now.id !== plan.id && plan.overwrites) {
            return;
        }
        const radios = saveRadio(env.radios(), edit.draft, now);
        hide();
        env.saved(radios, now.id, now.name);
    };

    const remove = async function (title) {
        const radio = env.radios().find(function (r) { return r.id === edit.savedId; });
        if (!radio) {
            return;
        }
        const answer = await env.ask({
            title: title,
            intro: t('auxiliaryRadioWizardRadioRemoveConfirm', [radio.name, String(env.modelCount(radio.id))]),
            buttons: cancelOr('auxiliaryRadioWizardRadioElementRemove'),
        });
        if (answer !== true || !edit || edit.savedId !== radio.id) {
            return;
        }
        hide();
        env.removed(removeRadio(env.radios(), radio.id), radio.id);
    };

    const read = async function (title) {
        const text = await env.readCard(title);
        if (text === null || !edit) {
            return;
        }
        const imported = importRadioYaml(text);
        if (!imported.ok) {
            await env.notice(title, { error: t('auxiliaryRadioWizardRadioReadFailed_' + imported.code) });
            return;
        }
        update(applyRadioYaml(edit.draft, imported));
    };

    const hide = function () {
        edit = null;
        model = null;
        env.persist(null);
        $avatar.empty();
        $root.hide();
    };

    // Resolves true when closed; unsaved changes go only on Yes.
    const close = async function () {
        if (!edit) {
            return true;
        }
        if (draftUnsaved(edit, env.radios())) {
            const answer = await env.ask({
                title: t('auxiliaryRadioWizardRadioClose'),
                intro: t('auxiliaryRadioWizardRadioDiscardChanges'),
                buttons: cancelOr('auxiliaryRadioWizardCustomDiscard'),
            });
            if (answer !== true || !edit) {
                return false;
            }
        }
        hide();
        env.closed();
        return true;
    };

    return {
        open: function (next) {
            edit = next || { draft: newDraft(), savedId: null };
            env.persist(edit);
            $root.show();
            render();
        },
        isOpen: function () {
            return edit !== null;
        },
        edit: function () {
            return edit;
        },
        close: close,
        // For leaving the tab: the draft stays in the store.
        detach: function () {
            drag.detach();
            edit = null;
            model = null;
        },
    };
}

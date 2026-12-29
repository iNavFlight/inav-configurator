'use strict';

import jBox from 'jbox';

// Dialogs of the radio wizard in the Configurator's own modal style (jBox plus the modal__* classes of
// the calibration dialogs), instead of the OS message box. Text goes in via jQuery text(), never as HTML.
// Options: title, intro, rows ([label, value] pairs, [label, path, 'path'] for a wrapping file path),
// body (jQuery element between the rows and the notes), notes (paragraphs), warning (paragraph in the
// Configurator's .note box), findings (texts, one list in a .note box), buttons, width, onClose (called first).
//   buttons: [{ label, value, main }], left to right.
// Returns { closed, $content, enable(value, on), close() }: closed resolves with the value of the button,
// null for Esc, a click beside the dialog and close().
export function radioWizardDialog(options) {
    let result = null;
    const $content = $('<div class="radio-wizard-dialog">');
    $('<h1 class="modal__title">').text(options.title).appendTo($content);
    if (options.intro) {
        $('<p class="modal__text">').text(options.intro).appendTo($content);
    }
    if (options.rows && options.rows.length > 0) {
        const $table = $('<table class="radio-wizard-dialog__rows">').appendTo($content);
        options.rows.forEach(function (row) {
            const $tr = $('<tr>').appendTo($table);
            $('<th>').text(row[0]).appendTo($tr);
            // A third element 'path' lets a long file path wrap instead of widening the dialog.
            $('<td>').text(row[1]).toggleClass('radio-wizard-dialog__path', row[2] === 'path').appendTo($tr);
        });
    }
    if (options.body) {
        options.body.appendTo($content);
    }
    (options.notes || []).forEach(function (note) {
        $('<p class="modal__text">').text(note).appendTo($content);
    });
    if (options.warning) {
        $('<p class="modal__text note note_spacer">').text(options.warning).appendTo($content);
    }
    const findings = options.findings || [];
    if (findings.length > 0) {
        const $list = $('<ul class="radio-wizard-dialog__list radio-wizard-dialog__findings note note--big">').appendTo($content);
        findings.forEach(function (finding) {
            $('<li>').text(finding).appendTo($list);
        });
    }
    const buttons = options.buttons || [];
    const $buttons = buttons.length > 0 ? $('<div class="radio-wizard-dialog__buttons">').appendTo($content) : $();

    let modal = null;
    // Stays centred, with its buttons in sight, when the content grows
    const resized = new ResizeObserver(function () {
        modal.position();
    });
    const links = new Map();
    const closed = new Promise(function (resolve) {
        modal = new jBox('Modal', {
            // Wider with more than one row, finding or note, so they do not become a tall, narrow column
            width: options.width || ((options.rows || []).length + findings.length + (options.notes || []).length > 1 ? 640 : 460),
            animation: false,
            closeButton: false,
            // Without a button the dialog only tells that something is running; the caller closes it.
            closeOnClick: buttons.length > 0 ? 'overlay' : false,
            closeOnEsc: buttons.length > 0,
            content: $content,
            onClose: function () {
                resized.disconnect();
                if (options.onClose) {
                    options.onClose();
                }
                resolve(result);
            },
            onCloseComplete: function () {
                this.destroy();
            },
        });
    });
    buttons.forEach(function (button) {
        const $link = $('<a class="modal__button" href="#">').toggleClass('modal__button--main', Boolean(button.main)).text(button.label).appendTo($buttons);
        links.set(button.value, { $link: $link, main: Boolean(button.main) });
        $link.on('click', function (event) {
            event.preventDefault();
            if ($link.hasClass('disabled')) {
                return; // Enter on the link, which the style alone does not stop
            }
            result = button.value;
            modal.close();
        });
    });
    modal.open();
    resized.observe($content[0]);
    // For the keyboard: the first choice, else the button that does nothing (Cancel, OK), so an Enter still
    // held from the button that opened the dialog never confirms it
    const $first = $content.find('select:visible').first();
    const harmless = buttons.findIndex(function (button) { return button.value === null; });
    ($first.length > 0 ? $first : $buttons.children().eq(harmless)).trigger('focus');   // eq(-1): the last one
    return {
        closed: closed,
        $content: $content,
        enable: function (value, on) {
            const { $link, main } = links.get(value);
            $link.toggleClass('disabled modal__button--disabled', !on).toggleClass('modal__button--main', main && on).attr('aria-disabled', String(!on));
        },
        close: function () {
            modal.close();
        },
    };
}

// A question: true only on the confirm button. confirmLabel, cancelLabel (leave out for a notice).
export function radioWizardConfirm(options) {
    const buttons = options.cancelLabel ? [{ label: options.cancelLabel, value: null }] : [];
    buttons.push({ label: options.confirmLabel, value: true, main: true });
    return radioWizardDialog({ ...options, buttons: buttons }).closed.then(Boolean);
}

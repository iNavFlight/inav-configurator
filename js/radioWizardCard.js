'use strict';

// Radio SD card: which card the connection dialog offers, watching for it, and the steps of writing a model.

import { TEMPLATE_RADIO_BOARDS } from './radioSetup/radioSd.js';

export const CARD_POLL_MS = 1500;

// For reading the radio.yml of a custom radio: any EdgeTX radio will do.
export const ANY_BOARD = '*';

// templateId null: every radio with a template (loading); otherwise only radios of that template (writing)
export function cardFits(board, templateId) {
    const name = String(board || '').toLowerCase();
    if (templateId === ANY_BOARD) return name !== '';
    const boards = templateId ? TEMPLATE_RADIO_BOARDS[templateId] || [] : Object.values(TEMPLATE_RADIO_BOARDS).flat();
    return name !== '' && boards.includes(name);
}

// found: cards found by the search. folder: the folder chosen by hand or remembered, { root, board, code }, code = why it
// is no card. byHand: chosen in this dialog, only then is its problem reported; a remembered card that is gone counts as
// no card. Returned root: the card "Next" would take, null = none or not decided.
export function cardChoice({ found = [], folder = null, byHand = false, selected = null, templateId = null }) {
    const cards = found.map(({ root, board }) => ({ root, board, usable: cardFits(board, templateId) }));
    const ok = folder !== null && !folder.code;
    if (ok && !cards.some((c) => c.root === folder.root)) cards.push({ root: folder.root, board: folder.board, usable: cardFits(folder.board, templateId) });
    const at = (root) => cards.find((c) => c.root === root) || null;
    const usable = cards.filter((c) => c.usable);
    let card = (selected !== null && at(selected)) || (ok && (byHand || at(folder.root).usable) && at(folder.root)) || null;
    if (!card && cards.length === 1) card = cards[0];
    if (!card && usable.length === 1) card = usable[0];
    return {
        cards,
        root: card ? card.root : null,
        usable: Boolean(card && card.usable),
        problem: byHand && folder && folder.code ? folder.code : null,
    };
}

// A result that comes after stop() or was overtaken by again() is dropped.
export function watchCards({ look, show, intervalMs = CARD_POLL_MS }) {
    let round = 0;
    let timer = null;
    const next = async () => {
        const mine = ++round;
        clearTimeout(timer);
        try {
            const result = await look();
            if (mine === round && result) show(result);
        } catch (err) {
            console.error(err);
        }
        if (mine !== round) return;
        timer = setTimeout(next, intervalMs);
    };
    void next();
    return {
        again: next,
        stop() {
            round++;
            clearTimeout(timer);
        },
    };
}

// The card is read again after the confirmation and must still give what the user confirmed (same card, target and
// model, no new doubt). backup() and write() read back what they wrote; the backup stays after a failure.
export async function runCardWrite({ inspect, plan, confirm: askUser, backup, write }) {
    const info = await inspect();
    const confirmed = plan(info);
    if (!confirmed || !confirmed.canWrite) return { status: 'locked', plan: confirmed, info };
    if (!(await askUser(confirmed, info))) return { status: 'cancelled' };
    const infoNow = await inspect();
    const now = plan(infoNow);
    if (!now || !now.canWrite || infoNow.root !== info.root || infoNow.radioHash !== info.radioHash || now.target !== confirmed.target || now.yaml !== confirmed.yaml
        || (now.needsConfirm && !confirmed.needsConfirm) || (now.outdated && !confirmed.outdated)) {
        return { status: 'changed', plan: now, info: infoNow };
    }
    const saved = await backup(infoNow);
    if (!saved.ok) return { status: 'backupFailed', plan: now, info: infoNow, backup: saved };
    const written = await write(infoNow, now, saved);
    return { status: written.ok ? 'written' : 'writeFailed', plan: now, info: infoNow, backup: saved, write: written };
}

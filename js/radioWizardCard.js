'use strict';

// Radio SD card in the Modes & Radio Wizard: which card the connection dialog offers, watching for it
// while that dialog is open, and the steps of writing a model. Pure: no DOM, no file system; the file
// work (js/main/radioSd.js) is handed in. Rules of radio.yml and the write gate: js/radioSetup/radioSd.js.

import { TEMPLATE_RADIO_BOARDS } from './radioSetup/radioSd.js';

export const CARD_POLL_MS = 1500;

// templateId of cardFits() for reading the radio.yml of a radio of the pilot's own: any EdgeTX radio will do.
export const ANY_BOARD = '*';

// Can this card be used? templateId: only radios of that template (writing), null: every radio with a
// template (loading), ANY_BOARD: every radio that names its board.
export function cardFits(board, templateId) {
    const name = String(board || '').toLowerCase();
    if (templateId === ANY_BOARD) return name !== '';
    const boards = templateId ? TEMPLATE_RADIO_BOARDS[templateId] || [] : Object.values(TEMPLATE_RADIO_BOARDS).flat();
    return name !== '' && boards.includes(name);
}

// What the connection dialog shows.
//   found:      cards found by the search [{ root, board }]
//   folder:     the folder chosen by hand or remembered, as it is now: { root, board, code }; code = why it
//               is no card; null = none
//   byHand:     the folder was chosen in this dialog: only then is its problem worth a word. A remembered
//               card that is gone counts as no card.
//   selected:   root the pilot picked from the list, null = none
// Returns { cards: [{ root, board, usable }], root, usable, problem }: root = the card "Next" would take
// (null = none or not decided), usable = "Next" is active, problem = code of the folder chosen by hand.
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

// Looks for cards again and again until stop(). look(): async, one round; show(result): its result. One
// round at a time; a result that comes after stop() or was overtaken by again() is dropped. again(): look
// right away, after the folder was changed.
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

// Writing a model: fresh listing -> confirmation -> fresh listing again, which must give what the pilot
// confirmed (same card, target and model, no new doubt) -> backup with read-back -> write with read-back.
// Stops at the first failure; the backup stays.
//   inspect()            the card as it is now (radioSdInspect)
//   plan(info)           { canWrite, reasons, target, yaml, needsConfirm, outdated, ... } for that card, null = no model
//   confirm(plan, info)  true = write
//   backup(info), write(info, plan, backup)   results of the main process, { ok, code }
// Returns { status, plan, info, backup, write }, status: 'locked', 'cancelled', 'changed', 'backupFailed',
// 'writeFailed' or 'written'.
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

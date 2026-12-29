'use strict';

// Position word of an OSD element, `00vb yyyy yyxx xxxx` (inav src/main/io/osd.h:35-40, OSD_VISIBLE_FLAG and
// OSD_POS): the OSD tab and the Modes & Radio Wizard both write it with these.
export const OSD_VISIBLE_FLAG = 0x2000;

export function packPosition(item) {
    return (item.isVisible ? OSD_VISIBLE_FLAG : 0) | ((item.y & 0x3F) << 6) | (item.x & 0x3F);
}

// Payload of MSP2_INAV_OSD_SET_LAYOUT_ITEM: layout u8, item u8, position word u16 little endian
// (inav src/main/fc/fc_msp.c:3748-3771). The firmware checks neither layout nor item: the caller has to.
export function encodeLayoutItem(layout, id, word) {
    return [layout & 0xFF, id & 0xFF, word & 0xFF, (word >> 8) & 0xFF];
}

// Positions only, what each layout shows stays: the { layout, id, x, y, position } to write. The layouts
// stay as they are, so a write that fails leaves nothing to undo and a second copy tries it again.
// An element hidden in the source has no position anyone chose there, so it keeps its own.
export function positionsToCopy(layouts, from) {
    const changes = [];
    layouts.forEach(function (items, layout) {
        if (layout == from) {
            return;
        }
        items.forEach(function (target, id) {
            const source = layouts[from][id];
            if (!source.isVisible || (target.x == source.x && target.y == source.y)) {
                return;
            }
            changes.push({layout: layout, id: id, x: source.x, y: source.y, position: source.position});
        });
    });
    return changes;
}

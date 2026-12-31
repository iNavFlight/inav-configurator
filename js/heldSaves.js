'use strict';

/*
 * Mixer rules go to the FC one by one. While it has only a part of them, nothing may save: two outputs
 * with the same motor rule can flip a multicopter at take-off. Whoever writes them calls holdSaves()
 * before every write and releaseSaves() once all of them are read back; js/serial_queue.js refuses every
 * save meanwhile. A lost connection does not release, only a boot of that FC or the complete rules do.
 */

import FC from './fc';
import GUI from './gui';
import i18n from './localization';
import MSP from './msp';
import MSPCodes from './msp/MSPCodes';
import mspQueue from './serial_queue';
import store from './store';

// at: the last write to this FC, undefined: released. Stored: the FC may stay on while the app restarts
function setHeld(at) {
    store.set('savesHeld', { ...store.get('savesHeld', {}), [FC.CONFIG.uid]: at });
    mspQueue.savesHeld = !!at;
}

export const holdSaves = () => setHeld(Date.now());
export const releaseSaves = () => setHeld(undefined);

// For what saves past the MSP queue or would build on such rules: true if it has to wait, the log says why
export function mustWaitForSaves() {
    if (mspQueue.savesHeld) {
        GUI.log(i18n.getMessage('mspSaveHeld'));
    }
    return mspQueue.savesHeld;
}

// On connecting, before anything can save
export async function checkHeldSaves() {
    const at = store.get('savesHeld', {})[FC.CONFIG.uid];
    mspQueue.savesHeld = !!at;
    const now = Date.now(); // before the request: a slow answer never looks like a boot
    if (at > now) {
        holdSaves(); // the computer's clock was set back: the next boot counts from now
        return;
    }
    const reply = at && await MSP.promise(MSPCodes.MSP2_INAV_MISC2);
    // starts with the seconds since boot (fc_msp.c); 3 s for its rounding and the computer's clock
    if (reply && !reply.error && now - reply.data.getUint32(0, true) * 1000 > at + 3000) {
        releaseSaves();
    }
}

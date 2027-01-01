'use strict';

// MSP access for the motor twitch engine (js/motorTwitch.js)

import MSP from './msp';
import MSPCodes from './msp/MSPCodes';
import CONFIGURATOR from './data_storage';

const motorTwitchIo = {
    start(output, reply) {
        MSP.send_message(MSPCodes.MSP2_INAV_MOTOR_WIZARD_START, [output], false, reply);
    },
    stop(reply) {
        MSP.send_message(MSPCodes.MSP2_INAV_MOTOR_WIZARD_STOP, false, false, reply);
    },
    // A start is lost for good after the MSP queue's last retry; until then a second one would
    // collide with it in the queue's deduplication and arrive late.
    lostAfterMs() {
        const perTry = CONFIGURATOR.connection ? CONFIGURATOR.connection.getTimeout() : 6000;
        return perTry * 6;
    },
};

// MSPv2 request without payload, framed like MSP.send_message() does it
function mspV2Frame(code) {
    const frame = [0x24, 0x58, 0x3C, 0, code & 0xFF, (code >> 8) & 0xFF, 0, 0];
    let crc = 0;
    for (let i = 3; i < frame.length; i++) {
        crc = MSP._crc8_dvb_s2(crc, frame[i]);
    }
    frame.push(crc);
    return new Uint8Array(frame).buffer;
}

// For a tab's cleanup, i.e. a tab change or disconnect: GUI.tab_switch_cleanup() has flushed the
// MSP queue before, and on a disconnect it is flushed once more right after, so a queued stop could
// be dropped. The stop is written to the connection directly. If even that does not get through,
// the firmware ends the sequence by itself within 3 s.
function sendMotorStopDirect() {
    if (CONFIGURATOR.connectionValid && CONFIGURATOR.connection) {
        CONFIGURATOR.connection.send(mspV2Frame(MSPCodes.MSP2_INAV_MOTOR_WIZARD_STOP));
    }
}

export { motorTwitchIo, sendMotorStopDirect };

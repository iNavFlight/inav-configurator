'use strict';

// Which OSD video systems the serial ports allow. An analog OSD chip draws AUTO, PAL and NTSC;
// the HD systems need a port set to MSP DisplayPort. PAL is offered in both cases, as before.
export const ANALOG_VIDEO_SYSTEMS = ['AUTO', 'PAL', 'NTSC'];
export const MSP_DISPLAYPORT_VIDEO_SYSTEMS = ['PAL', 'HDZERO', 'DJIWTF', 'AVATAR', 'BF43COMPAT', 'BFHDCOMPAT', 'DJI_NATIVE'];

// Every video system, in firmware order, as { type, name, enabled }: type is the index sent to the FC.
export function videoSystemChoices(videoTypes, isMspDisplay) {
    const allowed = isMspDisplay ? MSP_DISPLAYPORT_VIDEO_SYSTEMS : ANALOG_VIDEO_SYSTEMS;
    return videoTypes.map(function (name, type) {
        return { type: type, name: name, enabled: allowed.includes(name) };
    });
}

// True when a serial port (FC.SERIAL_CONFIG.ports after MSP2_CF_SERIAL_CONFIG) runs MSP DisplayPort.
export function hasMspDisplayPort(serialPorts) {
    return (serialPorts || []).some(function (port) {
        return port.functions.includes('MSP_DISPLAYPORT');
    });
}

// True when a port runs DJI FPV VTX: the legacy DJI OSD protocol (osd_dji_hd.c), where the goggles
// draw their own OSD and only get AUTO/PAL/NTSC. O3, O4, Avatar, HDZero and Walksnail use MSP DisplayPort.
export function hasLegacyDjiPort(serialPorts) {
    return (serialPorts || []).some(function (port) {
        return port.functions.includes('DJI_FPV');
    });
}

// True when an HD system is greyed out, i.e. setting MSP DisplayPort in the Ports tab would offer it.
export function needsMspDisplayPort(choices) {
    return choices.some(function (choice) {
        return !choice.enabled && !ANALOG_VIDEO_SYSTEMS.includes(choice.name);
    });
}

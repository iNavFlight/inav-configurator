/*
    USB DFU uses:
    control transfers for communicating
    recipient is interface
    request type is class

    Descriptors seems to be broken in current chrome.usb API implementation (writing this while using canary 37.0.2040.0

    General rule to remember is that DFU doesn't like running specific operations while the device isn't in idle state
    that being said, it seems that certain level of CLRSTATUS is required before running another type of operation for
    example switching from DNLOAD to UPLOAD, etc, clearning the state so device is in dfuIDLE is highly recommended.
*/
'use strict';

import GUI from './../gui';
import i18n from './../localization';
import firmwareFlasherTab from '../../tabs/firmware_flasher';

/**
 * Parses one sector run of a DfuSe memory descriptor, such as "04*016Kg":
 * the page count, the page size with its unit, and the attribute letter,
 * 'a' + (bit0 readable | bit1 erasable | bit2 writable) - 1.
 * Returns null when the run is malformed.
 */
function parseSectorRun(run) {
    var parts = run.split('*');
    if (parts.length !== 2) {
        return null;
    }

    var num_pages = Number.parseInt(parts[0], 10);
    var page_size = Number.parseInt(parts[1], 10);
    if (!num_pages || !page_size) {
        return null;
    }

    var unit = parts[1].slice(-2, -1);
    if (unit === 'M') {
        page_size *= 1024 * 1024;
    } else if (unit === 'K') {
        page_size *= 1024;
    }

    var attributeText = parts[1].trim();
    var codePoint = attributeText.length > 0 ? attributeText.codePointAt(attributeText.length - 1) : 0;
    var attribute = (codePoint || 0) - 0x60;
    var writable = attribute >= 1 && attribute <= 7 && (attribute & 4) !== 0;

    return { num_pages: num_pages, page_size: page_size, writable: writable };
}

var STM32DFU_protocol = function () {
    this.callback = null;
    this.hex = null;
    this.verify_hex = [];

    this.usbDevice = null; // USB Device object

    this.request = {
        DETACH:     0x00, // OUT, Requests the device to leave DFU mode and enter the application.
        DNLOAD:     0x01, // OUT, Requests data transfer from Host to the device in order to load them into device internal Flash. Includes also erase commands
        UPLOAD:     0x02, // IN,  Requests data transfer from device to Host in order to load content of device internal Flash into a Host file.
        GETSTATUS:  0x03, // IN,  Requests device to send status report to the Host (including status resulting from the last request execution and the state the device will enter immediately after this request).
        CLRSTATUS:  0x04, // OUT, Requests device to clear error status and move to next step
        GETSTATE:   0x05, // IN,  Requests the device to send only the state it will enter immediately after this request.
        ABORT:      0x06  // OUT, Requests device to exit the current state/operation and enter idle state immediately.
    };

    this.status = {
        OK:                 0x00, // No error condition is present.
        errTARGET:          0x01, // File is not targeted for use by this device.
        errFILE:            0x02, // File is for this device but fails some vendor-specific verification test
        errWRITE:           0x03, // Device is unable to write memory.
        errERASE:           0x04, // Memory erase function failed.
        errCHECK_ERASED:    0x05, // Memory erase check failed.
        errPROG:            0x06, // Program memory function failed.
        errVERIFY:          0x07, // Programmed memory failed verification.
        errADDRESS:         0x08, // Cannot program memory due to received address that is out of range.
        errNOTDONE:         0x09, // Received DFU_DNLOAD with wLength = 0, but device does not think it has all of the data yet.
        errFIRMWARE:        0x0A, // Device's firmware is corrupt. It cannot return to run-time (non-DFU) operations.
        errVENDOR:          0x0B, // iString indicates a vendor-specific error.
        errUSBR:            0x0C, // Device detected unexpected USB reset signaling.
        errPOR:             0x0D, // Device detected unexpected power on reset.
        errUNKNOWN:         0x0E, // Something went wrong, but the device does not know what it was.
        errSTALLEDPKT:      0x0F  // Device stalled an unexpected request.
    };

    this.state = {
        appIDLE:                0, // Device is running its normal application.
        appDETACH:              1, // Device is running its normal application, has received the DFU_DETACH request, and is waiting for a USB reset.
        dfuIDLE:                2, // Device is operating in the DFU mode and is waiting for requests.
        dfuDNLOAD_SYNC:         3, // Device has received a block and is waiting for the host to solicit the status via DFU_GETSTATUS.
        dfuDNBUSY:              4, // Device is programming a control-write block into its nonvolatile memories.
        dfuDNLOAD_IDLE:         5, // Device is processing a download operation. Expecting DFU_DNLOAD requests.
        dfuMANIFEST_SYNC:       6, // Device has received the final block of firmware from the host and is waiting for receipt of DFU_GETSTATUS to begin the Manifestation phase; or device has completed the Manifestation phase and is waiting for receipt of DFU_GETSTATUS.
        dfuMANIFEST:            7, // Device is in the Manifestation phase. (Not all devices will be able to respond to DFU_GETSTATUS when in this state.)
        dfuMANIFEST_WAIT_RESET: 8, // Device has programmed its memories and is waiting for a USB reset or a power on reset. (Devices that must enter this state clear bitManifestationTolerant to 0.)
        dfuUPLOAD_IDLE:         9, // The device is processing an upload operation. Expecting DFU_UPLOAD requests.
        dfuERROR:               10 // An error has occurred. Awaiting the DFU_CLRSTATUS request.
    };

    this.chipInfo = null; // information about chip's memory
    this.flash_layout = { 'start_address': 0, 'total_size': 0, 'sectors': [] };
    // Every memory the hex writes to, flash_layout first. Contains multiple entries when
    // the hex spans internal Flash and an additional writable Flash (e.g. UM324xF in-package
    // QSPI Flash at 0x38000000 alongside internal Flash at 0x08000000).
    this.flashTargets = [];
    this.currentAlt = 0;
    this._configDescriptor = null;
    this._langId = null;
    this.transferSize = 2048; // Default USB DFU transfer size for F3,F4 and F7
};

function viewToUint8Array(data) {
    if (data instanceof Uint8Array) {
        return data;
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    return new Uint8Array(data || 0);
}

STM32DFU_protocol.prototype.connect = function (usbDevices, hex, options, callback) {
    var self = this;
    self.hex = hex;
    self.callback = callback;

    self.options = {
        erase_chip: false,
        exitDfu: false,
    };

    if (options && options.exitDfu) {
        self.options.exitDfu = true;
    } else if (options && options.erase_chip) {
        self.options.erase_chip = true;
    }

    // reset and set some variables before we start
    self.upload_time_start = new Date().getTime();
    self.verify_hex = [];
    self.flashTargets = [];
    self.currentAlt = 0;
    self._configDescriptor = null;
    self._langId = null;
    self.usbDevice = null;

    // reset progress bar to initial state
    firmwareFlasherTab.flashingMessage(null, firmwareFlasherTab.FLASH_MESSAGE_TYPES.NEUTRAL).flashProgress(0);

    navigator.usb.getDevices().then(devices => {
        devices.forEach(device => {
            usbDevices.forEach(usbDev => {
                if (device.vendorId == usbDev.vendorId && device.productId == usbDev.productId) {
                    self.usbDevice = device;
                    return;
                }
            });
        });

        if (self.usbDevice) {
            console.log('USB DFU detected');
            self.openDevice();
        } else {
            console.log('USB DFU not found');
            GUI.log(i18n.getMessage('stm32UsbDfuNotFound'));
        }
    });
};

STM32DFU_protocol.prototype.openDevice = function () {
    var self = this;

    self.usbDevice.open().then(() => {
        GUI.log(i18n.getMessage('usbDeviceOpened'));
        console.log('USB-Device opened');
        self.claimInterface(0);
    }).catch(error => {
        console.log('Failed to open USB device: ' + error);
        GUI.log(i18n.getMessage('usbDeviceOpenFail'));
        if (GUI.operating_system === 'Linux') {
            GUI.log(i18n.getMessage('usbDeviceUdevNotice'));
        }
        GUI.connect_lock = false;
    });
};

STM32DFU_protocol.prototype.closeDevice = function () {
    var self = this;
    var dev = self.usbDevice;
    self.usbDevice = null;
    self._configDescriptor = null;
    self._langId = null;

    if (!dev) {
        return;
    }

    dev.close().then(() => {
        GUI.log(i18n.getMessage('usbDeviceClosed'));
        console.log('USB-Device closed');
    }).catch(() => {
        console.log('Failed to close USB device!');
        GUI.log(i18n.getMessage('usbDeviceCloseFail'));
    });
};

STM32DFU_protocol.prototype.claimInterface = function (interfaceNumber) {
    var self = this;

    self.usbDevice.claimInterface(interfaceNumber).then(() => {
        console.log('Claimed interface: ' + interfaceNumber);

        if (self.options.exitDfu) {
            self.leave();
        } else {
            self.upload_procedure(0);
        }
    }).catch(error => {
        console.log('Failed to claim USB device: ' + error);
        self.cleanup();
    });
};

STM32DFU_protocol.prototype.releaseInterface = function (interfaceNumber) {
    var self = this;

    if (!self.usbDevice) {
        return;
    }

    self.usbDevice.releaseInterface(interfaceNumber).then(() => {
        console.log('Released interface: ' + interfaceNumber);
        self.closeDevice();
    }).catch(() => {
        self.closeDevice();
    });
};

STM32DFU_protocol.prototype.resetDevice = function (callback) {
    var self = this;
    self.usbDevice.reset().then(() => {
        console.log('Reset USB-Device');

        if (callback) callback();
    });
};

STM32DFU_protocol.prototype.getLangId = function (callback) {
    var self = this;
    if (self._langId !== null) {
        callback(self._langId);
        return;
    }

    var setup = {
        recipient:   'device',
        requestType: 'standard',
        request:     6,
        value:       0x300,
        index:       0
    };
    self.usbDevice.controlTransferIn(setup, 255).then(result => {
        if (result.status === 'ok') {
            var buf = viewToUint8Array(result.data);
            if (buf.length >= 4) {
                self._langId = (buf[3] << 8) | buf[2];
                callback(self._langId);
                return;
            }
        }
        self._langId = 0x0409;
        callback(self._langId);
    }).catch(() => {
        self._langId = 0x0409;
        callback(self._langId);
    });
};

STM32DFU_protocol.prototype.getString = function (index, callback) {
    var self = this;
    if (index === 0) {
        callback('', 0);
        return;
    }

    self.getLangId(function (langId) {
        var setup = {
            recipient:   'device',
            requestType: 'standard',
            request:     6,
            value:       0x300 | index,
            index:       langId
        };
        self.usbDevice.controlTransferIn(setup, 255).then(result => {
            if (result.status == 'ok') {
                var buf = viewToUint8Array(result.data);
                var length = buf.length > 0 ? buf[0] : 0;
                var safeLength = Math.min(length, buf.length);
                var descriptor = '';
                for (var i = 2; i + 1 < safeLength; i += 2) {
                    var charCode = buf[i] | (buf[i + 1] << 8);
                    descriptor += String.fromCharCode(charCode);
                }
                callback(descriptor, 0);
            } else {
                throw new Error(result.status);
            }
        }).catch(error => {
            console.log('USB getString failed: ' + error);
            callback('', 1);
        });
    });
};

STM32DFU_protocol.prototype.getConfigDescriptor = function (callback) {
    var self = this;
    if (self._configDescriptor) {
        callback(self._configDescriptor, 0);
        return;
    }

    var setup = {
        recipient:   'device',
        requestType: 'standard',
        request:     6,
        value:       0x200,
        index:       0
    };

    self.usbDevice.controlTransferIn(setup, 9).then(header => {
        if (header.status !== 'ok') {
            throw new Error(header.status);
        }
        var headerBuf = viewToUint8Array(header.data);
        if (headerBuf.length < 4) {
            throw new Error('short configuration descriptor header');
        }
        var totalLength = (headerBuf[3] << 8) | headerBuf[2];
        if (totalLength < 9 || totalLength > 4096) {
            throw new Error('implausible configuration descriptor length ' + totalLength);
        }
        return self.usbDevice.controlTransferIn(setup, totalLength).then(result => {
            if (result.status !== 'ok') {
                throw new Error(result.status);
            }
            var fullBuf = viewToUint8Array(result.data);
            if (fullBuf.length < totalLength) {
                throw new Error('truncated configuration descriptor');
            }
            self._configDescriptor = fullBuf;
            callback(fullBuf, 0);
        });
    }).catch(error => {
        console.log('USB getConfigDescriptor failed: ' + error);
        callback(null, 1);
    });
};

STM32DFU_protocol.prototype.getInterfaceDescriptors = function (interfaceNum, callback) {
    var self = this;

    self.getConfigDescriptor(function (configBuf, err) {
        if (err || !configBuf) {
            callback([], 1);
            return;
        }

        var matchingDescriptors = [];
        var offset = 9;
        while (offset + 1 < configBuf.length) {
            var bLength = configBuf[offset];
            var bDescriptorType = configBuf[offset + 1];
            if (bDescriptorType === 4 && offset + 9 <= configBuf.length) {
                if (configBuf[offset + 2] === interfaceNum) {
                    matchingDescriptors.push({
                        bAlternateSetting: configBuf[offset + 3],
                        iInterface: configBuf[offset + 8],
                    });
                }
            }
            offset += bLength || 1;
        }

        if (matchingDescriptors.length === 0) {
            callback([], 1);
            return;
        }

        var idx = 0;
        var descriptorArray = [];
        var next = function () {
            if (idx >= matchingDescriptors.length) {
                callback(descriptorArray, 0);
                return;
            }
            var item = matchingDescriptors[idx++];
            self.getString(item.iInterface, function (descriptorString, resultCode) {
                if (resultCode) {
                    callback([], resultCode);
                    return;
                }
                descriptorArray.push({
                    alt: item.bAlternateSetting,
                    descriptorString: descriptorString,
                });
                next();
            });
        };
        next();
    });
};

STM32DFU_protocol.prototype.getInterfaceDescriptor = function (_interface, callback) {
    var self = this;
    self.getConfigDescriptor(function (buf, err) {
        if (err || !buf) {
            callback({}, 1);
            return;
        }

        var offset = 9;
        var seen = 0;
        while (offset + 1 < buf.length) {
            var bLength = buf[offset];
            var bDescriptorType = buf[offset + 1];
            if (bDescriptorType === 4 && offset + 9 <= buf.length) {
                if (seen === _interface) {
                    callback({
                        'bLength':           buf[offset],
                        'bDescriptorType':   buf[offset + 1],
                        'bInterfaceNumber':  buf[offset + 2],
                        'bAlternateSetting': buf[offset + 3],
                        'bNumEndpoints':     buf[offset + 4],
                        'bInterfaceClass':   buf[offset + 5],
                        'bInterfaceSubclass':buf[offset + 6],
                        'bInterfaceProtocol':buf[offset + 7],
                        'iInterface':        buf[offset + 8]
                    }, 0);
                    return;
                }
                seen++;
            }
            offset += bLength || 1;
        }

        callback({}, 1);
    });
};

STM32DFU_protocol.prototype.getFunctionalDescriptor = function (_interface, callback) {
    var self = this;

    var parseFromConfig = function (buf) {
        var offset = 0;
        var inDfuInterface = false;
        while (offset + 1 < buf.length) {
            var bLength = buf[offset];
            var bDescriptorType = buf[offset + 1];
            if (bDescriptorType === 4 && offset + 9 <= buf.length) {
                inDfuInterface = buf[offset + 5] === 0xfe && buf[offset + 6] === 0x01;
            } else if (inDfuInterface && bDescriptorType === 0x21 && bLength >= 9 && offset + 9 <= buf.length) {
                var wTransferSize = (buf[offset + 6] << 8) | buf[offset + 5];
                if (wTransferSize > 0) {
                    return {
                        'bLength':        buf[offset],
                        'bDescriptorType':buf[offset + 1],
                        'bmAttributes':   buf[offset + 2],
                        'wDetachTimeOut': (buf[offset + 4] << 8) | buf[offset + 3],
                        'wTransferSize':  wTransferSize,
                        'bcdDFUVersion':  (buf[offset + 8] << 8) | buf[offset + 7]
                    };
                }
            }
            offset += bLength || 1;
        }
        return null;
    };

    var queryStandalone = function () {
        var setup = {
            recipient:   'interface',
            requestType: 'standard',
            request:     6,
            value:       0x2100,
            index:       0
        };
        self.usbDevice.controlTransferIn(setup, 255).then(result => {
            if (result.status == 'ok') {
                var buf = viewToUint8Array(result.data);
                var descriptor = {
                    'bLength':        buf[0],
                    'bDescriptorType':buf[1],
                    'bmAttributes':   buf[2],
                    'wDetachTimeOut': (buf[4] << 8) | buf[3],
                    'wTransferSize':  (buf[6] << 8) | buf[5],
                    'bcdDFUVersion':  buf[7]
                };
                callback(descriptor, 0);
            } else {
                throw new Error(result.status);
            }
        }).catch(error => {
            console.log('USB getFunctionalDescriptor failed! ' + error);
            callback({}, 1);
        });
    };

    if (self._configDescriptor) {
        var parsed = parseFromConfig(self._configDescriptor);
        if (parsed) {
            callback(parsed, 0);
            return;
        }
    }

    queryStandalone();
};

STM32DFU_protocol.prototype.getChipInfo = function (_interface, callback) {
    var self = this;

    self.getInterfaceDescriptors(0, function (descriptors, resultCode) {
        if (resultCode) {
            callback({}, resultCode);
            return;
        }

        var parseDescriptor = function (str) {
            // F303: "@Internal Flash  /0x08000000/128*0002Kg"
            // F40x: "@Internal Flash  /0x08000000/04*016Kg,01*064Kg,07*128Kg"
            // F72x: "@Internal Flash  /0x08000000/04*016Kg,01*64Kg,03*128Kg"
            // F74x: "@Internal Flash  /0x08000000/04*032Kg,01*128Kg,03*256Kg"
            // H750 SPRacing H7 EXST: "@External Flash /0x90000000/998*128Kg,1*128Kg,4*128Kg,21*128Ka"
            // H750 SPRacing H7 EXST: "@External Flash /0x90000000/1001*128Kg,3*128Kg,20*128Ka" - Early BL firmware with incorrect string, treat as above.
            // AT32F435: "@Internal Flash   /0x08000000/512*002Kg,@Option byte   /0x1FFFC000/01*512 g"
            // UM324xF: "@Internal Flash   /0x08000000/64*8Kg  @External Flash   /0x38000000/128*4Kg" or separate @Internal Flash / @QSPI Flash alts

            if (str == '@External Flash /0x90000000/1001*128Kg,3*128Kg,20*128Ka') {
                str = '@External Flash /0x90000000/998*128Kg,1*128Kg,4*128Kg,21*128Ka';
            }
            if (str === '@Option byte   /0x1FFFC000/01*4096 g') {
                str = '@Option bytes   /0x1FFFC000/01*4096 g';
            }
            if (str === '@Option byte   /0x1FFFC000/01*512 g') {
                str = '@Option bytes   /0x1FFFC000/01*512 g';
            }
            if (str.startsWith('@InternalFlash')) {
                str = str.replace('@InternalFlash', '@Internal Flash');
            }

            // split main into [location, start_addr, sectors]
            var tmp0 = str.replace(/[^\x20-\x7E]+/g, '');
            var tmp1 = tmp0.split('/');

            // G474 (and may be other G4 variants) returns
            // "@Option Bytes   /0x1FFF7800/01*048 e/0x1FFFF800/01*048 e"
            if (tmp1.length > 3) {
                console.log('parseDescriptor: shrinking long descriptor "' + str + '"');
                tmp1.length = 3;
            }
            if (!tmp1[0].startsWith('@')) {
                return null;
            }
            if (tmp1.length < 3 || typeof tmp1[2] !== 'string') {
                return null;
            }

            var type = tmp1[0].trim().replace('@', '');
            var start_address = parseInt(tmp1[1]);
            if (Number.isNaN(start_address)) {
                return null;
            }

            // split sectors into array
            var sectors = [];
            var total_size = 0;
            var tmp2 = tmp1[2].split(',');
            if (tmp2.length < 1) {
                return null;
            }
            for (var i = 0; i < tmp2.length; i++) {
                var run = parseSectorRun(tmp2[i]);
                if (!run) {
                    return null;
                }

                sectors.push({
                    'num_pages'    : run.num_pages,
                    'start_address': start_address + total_size,
                    'page_size'    : run.page_size,
                    'total_size'   : run.num_pages * run.page_size,
                    'writable'     : run.writable
                });

                total_size += run.num_pages * run.page_size;
            }

            var memory = {
                'type'         : type,
                'start_address': start_address,
                'sectors'      : sectors,
                'total_size'   : total_size,
                'writable'     : sectors.some(function (sector) { return sector.writable; })
            };
            return memory;
        };

        // Some bootloaders pack several regions into one string (e.g. UM324xF ROM reports
        // "@Internal Flash   /0x08000000/64*8Kg  @External Flash   /0x38000000/128*4Kg"
        // or AT32F435 packs ",@Option byte ..."), so split at each "@" while preserving
        // the advertised USB bAlternateSetting of the descriptor string each region came from.
        var regions = [];
        descriptors.forEach(function (entry, index) {
            var descriptor = (entry && typeof entry === 'object') ? entry.descriptorString : entry;
            var alt = (entry && typeof entry === 'object' && typeof entry.alt === 'number') ? entry.alt : index;
            if (typeof descriptor !== 'string') {
                return;
            }
            descriptor.split(/(?=@)/).forEach(function (part) {
                var trimmed = part.replace(/,\s*$/, '').trim();
                if (trimmed.length > 0) {
                    regions.push({ str: trimmed, alt: alt });
                }
            });
        });

        var chipInfo = regions.reduce(function (o, region) {
            var memory = null;
            try {
                memory = parseDescriptor(region.str);
            } catch (error) {
                console.warn('Error parsing memory descriptor "' + region.str + '":', error);
            }
            if (!memory) {
                console.warn('Skipping unparseable memory descriptor: "' + region.str + '"');
                return o;
            }
            memory.alt = region.alt;
            o[memory.type.toLowerCase().replace(/\s+/g, '_')] = memory;
            return o;
        }, {});

        callback(chipInfo, resultCode);
    });
};

STM32DFU_protocol.prototype.controlTransfer = function (direction, request, value, _interface, length, data, callback, _timeout) {
    var self = this;

    if (direction == 'in') {
        // data is ignored
        var setup = {
            recipient:    'interface',
            requestType:  'class',
            request:      request,
            value:        value,
            index:        _interface
        };
        self.usbDevice.controlTransferIn(setup, length).then(result => {
            if (result.status == 'ok') {
                var buf = viewToUint8Array(result.data);
                callback(buf, result.resultCode);
            } else {
                throw new Error(result.status);
            }
        }).catch(() => {
            console.log('USB controlTransfer IN failed for request ' + request + '!');
            // Call callback with error to ensure cleanup happens
            callback([], -1);
        });
    } else {
        // length is ignored
        var dataIn = data ? new Uint8Array(data) : new Uint8Array(0);

        var setup = {
            recipient:    'interface',
            requestType:  'class',
            request:      request,
            value:        value,
            index:        _interface
        };
        self.usbDevice.controlTransferOut(setup, dataIn).then(result => {
            if (result.status == 'ok') {
                callback(result);
            } else {
                throw new Error(result.status);
            }
        }).catch(() => {
            console.log('USB controlTransfer OUT failed for request ' + request + '!');
            self.cleanup();
        });
    }
};

// Routine that brings the device back to dfuIDLE before the next operation.
// Uses DFU_ABORT from dfuDNLOAD_IDLE / dfuUPLOAD_IDLE and DFU_CLRSTATUS from dfuERROR
// (or when busyIsStuck is true on wedged STM32H743 Rev.V page erases).
STM32DFU_protocol.prototype.clearStatus = function (callback, busyIsStuck) {
    var self = this;
    var maxAttempts = 100;
    var attempts = 0;

    function check_status() {
        self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
            var state = data[4];
            var delay = data.length >= 4 ? (data[1] | (data[2] << 8) | (data[3] << 16)) : 0;

            if (state === self.state.dfuIDLE) {
                callback(data);
            } else if (++attempts >= maxAttempts) {
                console.log('clearStatus: device did not reach dfuIDLE after ' + maxAttempts + ' attempts (state: ' + state + ')');
                firmwareFlasherTab.flashingMessage(i18n.getMessage('stm32ProgrammingFailed'), firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID);
                self.cleanup();
            } else if (state === self.state.dfuDNLOAD_IDLE || state === self.state.dfuUPLOAD_IDLE) {
                setTimeout(function () {
                    self.controlTransfer('out', self.request.ABORT, 0, 0, 0, 0, check_status);
                }, delay);
            } else if (state === self.state.dfuERROR || (busyIsStuck && state === self.state.dfuDNBUSY)) {
                setTimeout(function () {
                    self.controlTransfer('out', self.request.CLRSTATUS, 0, 0, 0, 0, check_status);
                }, delay);
            } else {
                setTimeout(check_status, delay);
            }
        });
    }

    check_status();
};

STM32DFU_protocol.prototype.loadAddress = function (address, callback, abort) {
    var self = this;

    self.controlTransfer('out', self.request.DNLOAD, 0, 0, 0, [0x21, address & 0xff, (address >> 8) & 0xff, (address >> 16) & 0xff, (address >> 24) & 0xff], function () {
        self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
            if (data[4] == self.state.dfuDNBUSY) {
                var delay = data[1] | (data[2] << 8) | (data[3] << 16);

                setTimeout(function () {
                    self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
                        if (data[4] == self.state.dfuDNLOAD_IDLE) {
                            callback(data);
                        } else {
                            console.log('Failed to execute address load');
                            if (typeof abort === 'undefined' || abort) {
                                self.cleanup();
                            } else {
                                callback(data);
                            }
                        }
                    });
                }, delay);
            } else {
                console.log('Failed to request address load');
                self.cleanup();
            }
        });
    });
};

// first_array = usually hex_to_flash array
// second_array = usually verify_hex array
// result = true/false
STM32DFU_protocol.prototype.verify_flash = function (first_array, second_array) {
    for (var i = 0; i < first_array.length; i++) {
        if (first_array[i] != second_array[i]) {
            console.log('Verification failed on byte: ' + i + ' expected: 0x' + first_array[i].toString(16) + ' received: 0x' + second_array[i].toString(16));
            return false;
        }
    }

    console.log('Verification successful, matching: ' + first_array.length + ' bytes');

    return true;
};

STM32DFU_protocol.prototype.isBlockUsable = function (startAddress, length, layout) {
    var targetLayout = layout || this.flash_layout;
    var result = false;
    var searchAddress = startAddress;
    var remainingLength = length;
    var restart;

    if (remainingLength <= 0) {
        return true;
    }

    do {
        restart = false;

        for (var i = 0; i < targetLayout.sectors.length; i++) {
            var sector = targetLayout.sectors[i];
            var sectorStart = sector.start_address;
            var sectorLength = sector.num_pages * sector.page_size;
            var sectorEnd = sectorStart + sectorLength - 1;

            if (searchAddress >= sectorStart && searchAddress <= sectorEnd) {
                var endAddress = searchAddress + remainingLength - 1;
                if (endAddress <= sectorEnd) {
                    result = true;
                    restart = false;
                    break;
                }

                remainingLength -= sectorEnd + 1 - searchAddress;
                searchAddress = sectorEnd + 1;
                restart = true;
                break;
            }
        }
    } while (restart);

    return result;
};

/**
 * Collects every writable flash memory the hex writes to: flash_layout first, plus any
 * secondary writable flash (e.g. UM324xF QSPI / External Flash at 0x38000000) holding
 * hex blocks outside the primary flash.
 */
STM32DFU_protocol.prototype.collectFlashTargets = function (chipInfo) {
    var self = this;
    var primary = self.flash_layout;
    var targets = [primary];
    var outside = self.hex.data.filter(function (block) {
        return !self.isBlockUsable(block.address, block.bytes, primary);
    });

    Object.keys(chipInfo).forEach(function (key) {
        var memory = chipInfo[key];
        if (!memory || memory === primary || !memory.writable || !/flash/i.test(memory.type)) {
            return;
        }
        // Only writable sectors of a secondary flash may be targeted; primary flash
        // attributes are deliberately not filtered because bootloaders like AT32F437
        // mark their first internal pages read-only even though firmware starts there.
        var writableSectors = memory.sectors.filter(function (sector) {
            return sector.writable;
        });
        var writableTotal = writableSectors.reduce(function (sum, sector) {
            return sum + sector.total_size;
        }, 0);
        var writableOnly = {
            type: memory.type,
            start_address: writableSectors.length > 0 ? writableSectors[0].start_address : memory.start_address,
            sectors: writableSectors,
            total_size: writableTotal,
            alt: memory.alt,
            writable: writableSectors.length > 0,
        };
        if (outside.some(function (block) { return self.isBlockUsable(block.address, block.bytes, writableOnly); })) {
            console.log('Hex also writes to ' + memory.type + ' (alternate setting ' + memory.alt + ')');
            targets.push(writableOnly);
        }
    });

    return targets;
};

STM32DFU_protocol.prototype.memoryFor = function (address) {
    return this.flashTargets.find(function (memory) {
        if (Array.isArray(memory.sectors) && memory.sectors.length > 0) {
            return memory.sectors.some(function (sector) {
                return address >= sector.start_address && address < sector.start_address + sector.total_size;
            });
        }
        return address >= memory.start_address && address < memory.start_address + memory.total_size;
    });
};

STM32DFU_protocol.prototype.canSwitchAlternateInterface = function () {
    return Boolean(this.usbDevice && typeof this.usbDevice.selectAlternateInterface === 'function');
};

STM32DFU_protocol.prototype.needsUnsupportedAltSwitch = function () {
    if (this.canSwitchAlternateInterface()) {
        return false;
    }
    var activeAlt = this.currentAlt;
    return this.flashTargets.some(function (memory) {
        return ((memory && memory.alt) || 0) !== activeAlt;
    });
};

STM32DFU_protocol.prototype.selectAlt = function (alt, next) {
    var self = this;
    var targetAlt = typeof alt === 'number' ? alt : 0;

    if (targetAlt === self.currentAlt || !self.canSwitchAlternateInterface()) {
        next();
        return;
    }

    self.clearStatus(function () {
        self.usbDevice.selectAlternateInterface(0, targetAlt).then(function () {
            self.currentAlt = targetAlt;
            next();
        }).catch(function (error) {
            console.log('Failed to select alternate setting ' + targetAlt + ': ' + error);
            self.cleanup();
        });
    });
};

STM32DFU_protocol.prototype.selectAltFor = function (address, next) {
    var memory = this.memoryFor(address);
    var alt = (memory && typeof memory.alt === 'number') ? memory.alt : 0;
    this.selectAlt(alt, next);
};

STM32DFU_protocol.prototype.pageHoldsHexData = function (pageStart, pageSize) {
    var pageEnd = pageStart + pageSize - 1;
    for (var k = 0; k < this.hex.data.length; k++) {
        var blockStart = this.hex.data[k].address;
        var blockEnd = blockStart + this.hex.data[k].bytes - 1;
        var startsInPage = blockStart >= pageStart && blockStart <= pageEnd;
        var endsInPage = blockEnd >= pageStart && blockEnd <= pageEnd;
        var spansPage = blockStart < pageStart && blockEnd > pageEnd;
        if (startsInPage || endsInPage || spansPage) {
            return true;
        }
    }
    return false;
};

STM32DFU_protocol.prototype.upload_procedure = function (step) {
    var self = this;

    switch (step) {
        case 0:
            self.getChipInfo(0, function (chipInfo, resultCode) {
                if (resultCode != 0 || typeof chipInfo === 'undefined') {
                    console.log('Failed to detect chip info, resultCode: ' + resultCode);
                    self.cleanup();
                    return;
                }

                var nextStep;
                if (typeof chipInfo.internal_flash !== 'undefined') {
                    self.chipInfo = chipInfo;
                    self.flash_layout = chipInfo.internal_flash;
                    self.flashTargets = self.collectFlashTargets(chipInfo);
                    self.available_flash_size = self.flashTargets.reduce(function (total, memory) {
                        return total + memory.total_size;
                    }, 0);
                    nextStep = 1;
                } else if (typeof chipInfo.external_flash !== 'undefined') {
                    // External-flash-only bootloaders (e.g. H750 SPRacing H7 EXST, 3rd partition)
                    self.chipInfo = chipInfo;
                    self.flash_layout = chipInfo.external_flash;
                    self.flashTargets = [self.flash_layout];

                    var firmware_partition_index = 2;
                    if (self.flash_layout.sectors.length > firmware_partition_index) {
                        self.available_flash_size = self.flash_layout.sectors[firmware_partition_index].total_size;
                    } else {
                        self.available_flash_size = self.flash_layout.total_size;
                    }
                    nextStep = 2;
                } else {
                    console.log('Failed to detect internal or external flash');
                    self.cleanup();
                    return;
                }

                var reportedTotalSize = self.flashTargets.reduce(function (total, memory) {
                    return total + memory.total_size;
                }, 0);
                GUI.log(i18n.getMessage('dfu_device_flash_info', (reportedTotalSize / 1024).toString()));

                if (self.needsUnsupportedAltSwitch()) {
                    var altMsg = i18n.getMessage('dfu_hex_alt_switch_unsupported');
                    GUI.log(altMsg);
                    firmwareFlasherTab.flashingMessage(altMsg, firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID);
                    self.cleanup();
                    return;
                }

                var unusableBlocks = self.hex.data.filter(function (block) {
                    return !self.flashTargets.some(function (memory) {
                        return self.isBlockUsable(block.address, block.bytes, memory);
                    });
                });

                if (self.hex.bytes_total > self.available_flash_size) {
                    var sizeMsg = i18n.getMessage('dfu_error_image_size', [
                        (self.hex.bytes_total / 1024.0).toFixed(1),
                        (self.available_flash_size / 1024.0).toFixed(1)
                    ]);
                    GUI.log(sizeMsg);
                    firmwareFlasherTab.flashingMessage(sizeMsg, firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID);
                    self.cleanup();
                    return;
                }

                if (unusableBlocks.length > 0) {
                    var addrMsg = i18n.getMessage('dfu_hex_address_errors');
                    GUI.log(addrMsg);
                    firmwareFlasherTab.flashingMessage(addrMsg, firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID);
                    self.cleanup();
                    return;
                }

                self.getFunctionalDescriptor(0, function (descriptor, fnResultCode) {
                    var reportedTransferSize = (!fnResultCode && descriptor && descriptor.wTransferSize) ? descriptor.wTransferSize : 0;
                    self.transferSize = reportedTransferSize > 0 ? reportedTransferSize : 2048;
                    console.log('Using transfer size: ' + self.transferSize);
                    self.clearStatus(function () {
                        self.upload_procedure(nextStep);
                    });
                });
            });
            break;

        case 1:
            // workaround for AT32 singular "@Option byte"
            if (typeof self.chipInfo.option_bytes === 'undefined' && typeof self.chipInfo.option_byte !== 'undefined') {
                self.chipInfo.option_bytes = self.chipInfo.option_byte;
            }

            if (typeof self.chipInfo.option_bytes === 'undefined') {
                // Some ROM bootloaders (e.g. UM324xF multi-alt layout, STM32C5) do not expose
                // an "@Option Bytes" alternate setting; skip straight to erase.
                console.log('No option bytes region; skipping read-protection check');
                self.upload_procedure(2);
                return;
            }

            var unprotect = function () {
                console.log('Initiate read unprotect');
                let messageReadProtected = i18n.getMessage('stm32ReadProtected');
                GUI.log(messageReadProtected);
                firmwareFlasherTab.flashingMessage(messageReadProtected, firmwareFlasherTab.FLASH_MESSAGE_TYPES.ACTION);

                self.controlTransfer('out', self.request.DNLOAD, 0, 0, 0, [0x92], function () { // 0x92 initiates read unprotect
                    self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
                        if (data[4] == self.state.dfuDNBUSY) { // completely normal
                            var delay = data[1] | (data[2] << 8) | (data[3] << 16);
                            var total_delay = delay + 20000; // wait at least 20 seconds to make sure the user does not disconnect the board while erasing the memory
                            var timeSpentWaiting = 0;
                            var incr = 1000; // one sec increments
                            var waitForErase = setInterval(function () {

                                firmwareFlasherTab.flashProgress(Math.min(timeSpentWaiting / total_delay, 1) * 100);

                                if (timeSpentWaiting < total_delay) {
                                    timeSpentWaiting += incr;
                                    return;
                                }
                                clearInterval(waitForErase);
                                self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data, error) { // should stall/disconnect
                                    if (error) { // we encounter an error, but this is expected. should be a stall.
                                        console.log('Unprotect memory command ran successfully. Unplug flight controller. Connect again in DFU mode and try flashing again.');
                                        GUI.log(i18n.getMessage('stm32UnprotectSuccessful'));

                                        let messageUnprotectUnplug = i18n.getMessage('stm32UnprotectUnplug');
                                        GUI.log(messageUnprotectUnplug);

                                        firmwareFlasherTab.flashingMessage(messageUnprotectUnplug, firmwareFlasherTab.FLASH_MESSAGE_TYPES.ACTION)
                                                             .flashProgress(0);
                                        self.cleanup();
                                    } else { // unprotecting the flight controller did not work. It did not reboot.
                                        console.log('Failed to execute unprotect memory command');

                                        GUI.log(i18n.getMessage('stm32UnprotectFailed'));
                                        firmwareFlasherTab.flashingMessage(i18n.getMessage('stm32UnprotectFailed'), firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID);
                                        console.log(data);
                                        self.cleanup();
                                    }
                                }, 2000); // this should stall/disconnect anyways. so we only wait 2 sec max.
                            }, incr);
                        } else {
                            console.log('Failed to initiate unprotect memory command');
                            let messageUnprotectInitFailed = i18n.getMessage('stm32UnprotectInitFailed');
                            GUI.log(messageUnprotectInitFailed);
                            firmwareFlasherTab.flashingMessage(messageUnprotectInitFailed, firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID);
                            self.cleanup();
                        }
                    });
                });
            };

            var tryReadOB = function () {
                // the following should fail if read protection is active
                self.controlTransfer('in', self.request.UPLOAD, 2, 0, self.chipInfo.option_bytes.total_size, 0, function (ob_data, errcode) {
                    if (errcode) {
                        console.log('USB transfer error while reading option bytes: ' + errcode);
                        self.cleanup();
                        return;
                    }
                    self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
                        if (data[4] == self.state.dfuUPLOAD_IDLE && ob_data.length == self.chipInfo.option_bytes.total_size) {
                            console.log('Option bytes read successfully');
                            console.log('Chip does not appear read protected');
                            GUI.log(i18n.getMessage('stm32NotReadProtected'));
                            // it is pretty safe to continue to erase flash
                            self.clearStatus(function () {
                                self.upload_procedure(2);
                            });
                        } else {
                            console.log('Option bytes could not be read. Quite possibly read protected.');
                            self.clearStatus(unprotect);
                        }
                    });
                });
            };

            var initReadOB = function (loadAddressResponse) {
                // contrary to what is in the docs. Address load should in theory work even if read protection is active
                // if address load fails with this specific error though, it is very likely bc of read protection
                if (loadAddressResponse[4] == self.state.dfuERROR && loadAddressResponse[0] == self.status.errVENDOR) {
                    // read protected
                    GUI.log(i18n.getMessage('stm32AddressLoadFailed'));
                    self.clearStatus(unprotect);
                    return;
                } else if (loadAddressResponse[4] == self.state.dfuDNLOAD_IDLE) {
                    console.log('Address load for option bytes sector succeeded.');
                    self.clearStatus(tryReadOB);
                } else {
                    GUI.log(i18n.getMessage('stm32AddressLoadUnknown'));
                    self.cleanup();
                }
            };

            self.clearStatus(function () {
                self.selectAlt(self.chipInfo.option_bytes.alt, function () {
                    // load address fails if read protection is active unlike as stated in the docs
                    self.loadAddress(self.chipInfo.option_bytes.start_address, initReadOB, false);
                });
            });
            break;

        case 2:
            // erase pages across every target memory (internal Flash + optional secondary QSPI/External Flash)
            var erase_pages = [];
            var layouts = self.flashTargets.length > 0 ? self.flashTargets : [self.flash_layout];
            for (var l = 0; l < layouts.length; l++) {
                var layout = layouts[l];
                for (var i = 0; i < layout.sectors.length; i++) {
                    var sector = layout.sectors[i];
                    for (var j = 0; j < sector.num_pages; j++) {
                        var page_start = sector.start_address + j * sector.page_size;
                        if (self.options.erase_chip || self.pageHoldsHexData(page_start, sector.page_size)) {
                            erase_pages.push({
                                'sector': i,
                                'page': j,
                                'address': page_start,
                                'size': sector.page_size
                            });
                        }
                    }
                }
            }

            if (erase_pages.length === 0) {
                console.log('Aborting, No flash pages to erase');
                firmwareFlasherTab.flashingMessage(i18n.getMessage('stm32InvalidHex'), firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID);
                self.cleanup();
                break;
            }

            firmwareFlasherTab.flashingMessage(i18n.getMessage('stm32Erase'), firmwareFlasherTab.FLASH_MESSAGE_TYPES.NEUTRAL);
            console.log('Executing local chip erase', erase_pages);

            var page = 0;
            var total_erased = 0; // bytes

            var erase_page_next = function () {
                firmwareFlasherTab.flashProgress((page + 1) / erase_pages.length * 100);
                page++;

                if (page == erase_pages.length) {
                    console.log('Erase: complete');
                    GUI.log(i18n.getMessage('dfu_erased_kilobytes', (total_erased / 1024).toString()));
                    self.upload_procedure(4);
                } else {
                    erase_page();
                }
            };

            var erase_selected_page = function () {
                var page_addr = erase_pages[page].address;
                var cmd = [0x41, page_addr & 0xff, (page_addr >> 8) & 0xff, (page_addr >> 16) & 0xff, (page_addr >> 24) & 0xff];
                total_erased += erase_pages[page].size;
                console.log('Erasing. sector ' + erase_pages[page].sector +
                            ', page ' + erase_pages[page].page + ' @ 0x' + page_addr.toString(16));

                self.controlTransfer('out', self.request.DNLOAD, 0, 0, 0, cmd, function () {
                    self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
                        if (data[4] == self.state.dfuDNBUSY) { // completely normal
                            var delay = data[1] | (data[2] << 8) | (data[3] << 16);

                            setTimeout(function () {
                                self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
                                    if (data[4] == self.state.dfuDNBUSY) {
                                        // H743 Rev.V remains in dfuDNBUSY after the specified delay; unstick via CLRSTATUS pair.
                                        console.log('erase_page: dfuDNBUSY after timeout, clearing');

                                        self.clearStatus(function () {
                                            self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
                                                if (data[4] == self.state.dfuIDLE) {
                                                    erase_page_next();
                                                } else {
                                                    console.log('Failed to erase page 0x' + page_addr.toString(16) + ' (did not reach dfuIDLE after clearing');
                                                    self.cleanup();
                                                }
                                            });
                                        }, true);
                                    } else if (data[4] == self.state.dfuDNLOAD_IDLE) {
                                        erase_page_next();
                                    } else {
                                        console.log('Failed to erase page 0x' + page_addr.toString(16));
                                        self.cleanup();
                                    }
                                });
                            }, delay);
                        } else {
                            console.log('Failed to initiate page erase, page 0x' + page_addr.toString(16));
                            self.cleanup();
                        }
                    });
                });
            };

            var erase_page = function () {
                self.selectAltFor(erase_pages[page].address, erase_selected_page);
            };

            // start
            erase_page();
            break;

        case 4:
            // upload
            console.log('Writing data ...');
            firmwareFlasherTab.flashingMessage(i18n.getMessage('stm32Flashing'), firmwareFlasherTab.FLASH_MESSAGE_TYPES.NEUTRAL);

            var blocks = self.hex.data.length - 1;
            var flashing_block = 0;
            var address = self.hex.data[flashing_block].address;

            var bytes_flashed = 0;
            var bytes_flashed_total = 0; // used for progress bar
            var wBlockNum = 2; // required by DFU

            var write = function () {
                if (bytes_flashed < self.hex.data[flashing_block].bytes) {
                    var bytes_to_write = ((bytes_flashed + self.transferSize) <= self.hex.data[flashing_block].bytes) ? self.transferSize : (self.hex.data[flashing_block].bytes - bytes_flashed);

                    var data_to_flash = self.hex.data[flashing_block].data.slice(bytes_flashed, bytes_flashed + bytes_to_write);

                    address += bytes_to_write;
                    bytes_flashed += bytes_to_write;
                    bytes_flashed_total += bytes_to_write;

                    self.controlTransfer('out', self.request.DNLOAD, wBlockNum++, 0, 0, data_to_flash, function () {
                        self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
                            if (data[4] == self.state.dfuDNBUSY) {
                                var delay = data[1] | (data[2] << 8) | (data[3] << 16);

                                setTimeout(function () {
                                    self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function (data) {
                                        if (data[4] == self.state.dfuDNLOAD_IDLE) {
                                            // update progress bar
                                            firmwareFlasherTab.flashProgress(bytes_flashed_total / (self.hex.bytes_total * 2) * 100);

                                            // flash another page
                                            write();
                                        } else {
                                            console.log('Failed to write ' + bytes_to_write + 'bytes to 0x' + address.toString(16));
                                            self.cleanup();
                                        }
                                    });
                                }, delay);
                            } else {
                                console.log('Failed to initiate write ' + bytes_to_write + 'bytes to 0x' + address.toString(16));
                                self.cleanup();
                            }
                        });
                    });
                } else {
                    if (flashing_block < blocks) {
                        // move to another block
                        flashing_block++;

                        address = self.hex.data[flashing_block].address;
                        bytes_flashed = 0;
                        wBlockNum = 2;

                        self.selectAltFor(address, function () {
                            self.loadAddress(address, write);
                        });
                    } else {
                        // all blocks flashed
                        console.log('Writing: done');

                        // proceed to next step
                        self.upload_procedure(5);
                    }
                }
            };

            // start
            self.selectAltFor(address, function () {
                self.loadAddress(address, write);
            });

            break;

        case 5:
            // verify
            console.log('Verifying data ...');
            firmwareFlasherTab.flashingMessage(i18n.getMessage('stm32Verifying'), firmwareFlasherTab.FLASH_MESSAGE_TYPES.NEUTRAL);

            var blocks = self.hex.data.length - 1;
            var reading_block = 0;
            var address = self.hex.data[reading_block].address;

            var bytes_verified = 0;
            var bytes_verified_total = 0; // used for progress bar
            var wBlockNum = 2; // required by DFU

            // initialize arrays
            self.verify_hex = [];
            for (var i = 0; i <= blocks; i++) {
                self.verify_hex.push([]);
            }

            var read = function () {
                if (bytes_verified < self.hex.data[reading_block].bytes) {
                    var bytes_to_read = ((bytes_verified + self.transferSize) <= self.hex.data[reading_block].bytes) ? self.transferSize : (self.hex.data[reading_block].bytes - bytes_verified);

                    self.controlTransfer('in', self.request.UPLOAD, wBlockNum++, 0, bytes_to_read, 0, function (data, code) {
                        if (code) {
                            console.log('Failed to read verify data at 0x' + address.toString(16));
                            self.cleanup();
                            return;
                        }
                        for (var i = 0; i < data.length; i++) {
                            self.verify_hex[reading_block].push(data[i]);
                        }

                        address += bytes_to_read;
                        bytes_verified += bytes_to_read;
                        bytes_verified_total += bytes_to_read;

                        // update progress bar
                        firmwareFlasherTab.flashProgress((self.hex.bytes_total + bytes_verified_total) / (self.hex.bytes_total * 2) * 100);

                        // verify another page
                        read();
                    });
                } else {
                    if (reading_block < blocks) {
                        // move to another block
                        reading_block++;

                        address = self.hex.data[reading_block].address;
                        bytes_verified = 0;
                        wBlockNum = 2;

                        self.clearStatus(function () {
                            self.selectAltFor(address, function () {
                                self.loadAddress(address, function () {
                                    self.clearStatus(read);
                                });
                            });
                        });
                    } else {
                        // all blocks read, verify
                        var verify = true;
                        for (var i = 0; i <= blocks; i++) {
                            verify = self.verify_flash(self.hex.data[i].data, self.verify_hex[i]);

                            if (!verify) break;
                        }

                        if (verify) {
                            console.log('Programming: SUCCESSFUL');
                            // update progress bar
                            firmwareFlasherTab.flashingMessage(i18n.getMessage('stm32ProgrammingSuccessful'), firmwareFlasherTab.FLASH_MESSAGE_TYPES.VALID);

                            // proceed to next step
                            self.leave();
                        } else {
                            console.log('Programming: FAILED');
                            // update progress bar
                            firmwareFlasherTab.flashingMessage(i18n.getMessage('stm32ProgrammingFailed'), firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID);

                            // disconnect
                            self.cleanup();
                        }
                    }
                }
            };

            // start
            self.clearStatus(function () {
                self.selectAltFor(address, function () {
                    self.loadAddress(address, function () {
                        self.clearStatus(read);
                    });
                });
            });
            break;
    }
};

STM32DFU_protocol.prototype.leave = function () {
    // leave DFU
    const self = this;

    let address = 0x08000000;
    const hasPrimaryLayout = Boolean(self.flash_layout && self.flash_layout.total_size > 0);
    if (hasPrimaryLayout) {
        const primaryBlocks = (self.hex && Array.isArray(self.hex.data))
            ? self.hex.data.filter(function (block) {
                return self.isBlockUsable(block.address, block.bytes, self.flash_layout);
            })
            : [];
        if (primaryBlocks.length > 0) {
            address = primaryBlocks.reduce(function (lowest, block) {
                return block.address < lowest ? block.address : lowest;
            }, primaryBlocks[0].address);
        } else if (self.flash_layout.start_address > 0) {
            address = self.flash_layout.start_address;
        }
    } else if (self.hex && Array.isArray(self.hex.data) && self.hex.data.length > 0) {
        address = self.hex.data[0].address;
    }

    const mappedMemory = self.memoryFor(address);
    const exitAlt = (hasPrimaryLayout && typeof self.flash_layout.alt === 'number')
        ? self.flash_layout.alt
        : ((mappedMemory && typeof mappedMemory.alt === 'number') ? mappedMemory.alt : 0);

    self.clearStatus(function () {
        // The program start address lies in the primary flash, which may not be
        // the alternate setting that verification finished in.
        self.selectAlt(exitAlt, function () {
            self.loadAddress(address, function () {
                // 'downloading' 0 bytes to the program start address followed by a GETSTATUS triggers DFU exit
                self.controlTransfer('out', self.request.DNLOAD, 0, 0, 0, 0, function () {
                    self.controlTransfer('in', self.request.GETSTATUS, 0, 0, 6, 0, function () {
                        self.cleanup();
                    });
                });
            });
        });
    });
};

STM32DFU_protocol.prototype.cleanup = function () {
    const self = this;

    self.releaseInterface(0);

    GUI.connect_lock = false;

    var timeSpent = new Date().getTime() - self.upload_time_start;

    console.log('Script finished after: ' + (timeSpent / 1000) + ' seconds');

    if (self.callback) {
        self.callback();
    }
};

// initialize object
var STM32DFU = new STM32DFU_protocol();
export { STM32DFU_protocol, parseSectorRun };
export default STM32DFU;

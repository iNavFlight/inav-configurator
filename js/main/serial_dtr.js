// On Windows, DTR raised on open resets an ESP32 behind a USB-UART bridge (an ELRS TX module) and drops its radio link
const DTR_RESET_VENDORS = new Set(['10c4', '1a86', '0403', '067b']); // CP210x, CH340/CH9102, FTDI, PL2303

// ports is a fresh SerialPort.list(); COM names are case-insensitive on Windows
export function keepDtrLow(ports, path) {
    const port = ports.find(p => p.path.toUpperCase() === path.toUpperCase());
    return DTR_RESET_VENDORS.has(port?.vendorId?.toLowerCase());
}

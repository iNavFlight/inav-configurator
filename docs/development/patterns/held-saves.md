# Held saves

Some settings reach the FC in several MSP requests and are dangerous in between: two motor outputs with the same mixer rule can flip a multicopter at take-off. While the FC holds only a part of them, nothing may write its EEPROM (`js/heldSaves.js`).

- Call `holdSaves()` before every request that leaves the settings in part, and `releaseSaves()` once everything is read back. A lost connection or a restart of the app does not release: on connecting, `checkHeldSaves()` does it only if that FC has booted since.
- `js/serial_queue.js` refuses every request in `SAVING_CODES` meanwhile. **A new MSP command after which the FC saves belongs in that list.**
- What saves without the MSP queue (CLI, backup and restore) has to ask `mustWaitForSaves()` first.

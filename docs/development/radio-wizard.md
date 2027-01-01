# Modes & Radio Wizard

Background for maintainers of the wizard in the Modes tab: what its parts do, and the EdgeTX, ExpressLRS, Ethos and INAV behaviour they rely on. The pilot's view is described in `docs/modes-radio-wizard.md`.

The wizard creates two things from one assignment of modes to switches: the model file for the radio and the matching mode ranges for the flight controller (FC). If the two do not match, a switch does something other than the tab shows. Most of the checks below exist for that reason.

## How the Parts Fit Together

| Step | Files |
|------|-------|
| Radios, their switches and knobs | `radios.js`, `templates.js`, `rowTemplates.js`, `customRadios.js` |
| Proposed modes per radio | `profiles.js` |
| Switch positions, channels, mode ranges | `radioSetup.js`, `validate.js`, `ranges.js`, `reserved.js` |
| Presets | `presets.js`, `adjustments.js`, `osdScreens.js` |
| EdgeTX model file | `edgetxModel.js`, `edgetxBasics.js` |
| Ethos model | `ethosModel.js`, `ethosBoards.js` |
| Reading an EdgeTX model back | `edgetxRead.js`, `edgetxEval.js`, `elrs.js` |
| Files on the radio (main process) | `js/main/radioSd.js`, `js/main/ethosStorage.js`, `js/main/ethosSim.js` |

All other files are in `js/radioSetup/`. They use neither the DOM nor the FC state, so the tests run them directly. `js/radioWizard*.js` connects them to the tab.

- A **template** lists the switches and knobs of a radio, a **profile** the modes proposed for them. The pilot's changes are kept apart as overrides.
- A **Custom** model puts every used switch on a channel of its own. ARM is on CH5, and the stabilisation and RTH switches come next. `channelMap()` skips channels that something else on the FC uses.
- A **preset** packs several modes onto one channel, see below.
- The generators return the model text, the mode ranges and a list of findings. A finding of level `error` means no file is offered.
- To compare a model file with the FC, `edgetxEval.js` computes what the model sends at each switch position, `elrs.js` what the receiver makes of it, and `js/radioWizardCompare.js` which mode ranges that value activates.

The evaluator follows EdgeTX v2.12.5. It never guesses: an output that depends on time, a memory, a stick or a name it does not know throws `Unevaluable` with a reason, and the tab shows that reason. The wizard's own arm lock and tuning choice are recognised by their shape and treated as plain controls.

## Channel Values and Mode Ranges

INAV stores mode ranges in steps of 25 us from 900 to 2100. Some ExpressLRS switch modes send fewer values than the radio outputs: in Hybrid mode a switch channel has six positions plus the centre.

- A preset channel has at most six levels. Their mix weights (-100, -44, -15, 15, 44, 100) are the middles of the Hybrid positions, near 1000, 1275, 1425, 1575, 1725 and 2000 us.
- Every level is at least 50 us away from the edges of its range (`MIN_MARGIN_US`). `checkLevelMargins()` computes this for each ExpressLRS switch mode every time a preset is generated.
- CH6 can have a seventh level, the centre. There the margin is 25 us, the most that seven levels allow.
- ExpressLRS sends CH5 as on or off only, so CH5 carries ARM and nothing else.
- CH13 to CH16 arrive only in the Full Res 16ch mode. The wizard warns when it has to use them.

## Presets

`maidenTuning` and `flightNav` are defined per radio in `presets.js`. CH5 is ARM and CH6 is MODE in both. The other channels start at CH7 and avoid channels in use on the FC.

- **Maiden & Tuning** adds TUNE, OSD, and two channels for in-flight tuning. Radios with few switches use the combined FUNC channel instead of TUNE.
- **Flight & Navigation** adds FUNC and OSD.

Each level is a mix line `MAX x weight` with REPLACE. EdgeTX works through the lines of a channel in order, so the last active line wins (v2.12.6, `mixer.cpp:945-986`, `1070-1081`) and the order of the lines is the priority on CH6:

RTH > MANUAL > LAUNCH > WP > POSHOLD > CRUISE > ANGLE / ACRO

This is INAV's own order (`navigation.c:6213-6274`, maintenance-10.x) with LAUNCH added. LAUNCH needs its place because a running launch keeps RTH from engaging in INAV (`navigation.c:6134-6145`), so RTH and MANUAL must switch it off.

Levels with navigation, RTH or LAUNCH also switch on ANGLE. If the navigation mode cannot engage, for example without GPS, the aircraft still levels itself.

### Guards

`generatePresetModel()` checks the finished channels, including all changes the pilot made:

- `CORE_ARM`: ARM is alone on CH5, on an element that holds its position or on a pair of push buttons.
- `CORE_RTH`: RTH is on CH6 only, with ANGLE and without MANUAL.
- `RTH_PRIORITY`: RTH is the last line, and its position has no other condition.
- `ARM_TUNE`: no tuning on the control that arms.
- `CORE_CHANNEL_RESERVED`: nothing else on the FC uses CH5 or CH6.
- `LAUNCH_EXCLUSIVE`: LAUNCH is on CH6 only, below MANUAL, and never together with RTH or MANUAL.

A change that breaks a guard is refused (`PRESET_GUARD_CODES` in `js/radioWizardEdit.js`). While ARM is on no place or on two, no file is offered. A change that only does not fit the preset gives the finding `PRESET_EDIT`, and the pilot can continue with it as a Custom model. Nothing is corrected silently.

### In-flight Tuning and the Button Chain

- Adj P selects one of five parameters, Adj V changes it: above 1700 us one step up, below 1300 us one step down. The wizard writes the five adjustment ranges for this. They share one slot, because a slot keeps the first range that becomes active (`rc_adjustments.c:716-737`).
- One push button of the radio resets the flight timer or sends a stick command, depending on how long it was held: up to 1.5 s timer, 3 s OSD menu, 4.5 s save settings, 6 s load waypoint mission. Longer does nothing.
- Stick commands override the sticks for 0.5 or 1 s. That is allowed only while the radio does not send ARM, the ARM control is off, the throttle is down, and no re-arm window is open. There are none at all if `fixed_wing_auto_arm` is on or the arming settings could not be read, because then a stick override could arm the aircraft.

## The Arm Lock of an EdgeTX Model

The radio sends ARM only after it has seen the ARM control off while the throttle was down and no tuning mode was on. So neither switching the radio on with the ARM switch set nor lowering the throttle in that position arms. Until then CH5 stays at a disarm value.

After a disarm in flight the model arms again within 5 s without these conditions. This is the re-arm window of INAV (`fc_core.c:573-594`) on the radio's side. Without it the lock would keep the pilot from using INAV's.

There are three forms, all in `basics()` in `edgetxBasics.js`:

| ARM on | Arms | Disarms |
|--------|------|---------|
| Switch position | when the switch reaches it | when it leaves it |
| Two push buttons | both pressed together | both pressed together again |
| Step of a knob, slider or multi-position switch | after 0.5 s inside the step | when it leaves the step |

For arming, a step of a knob or slider is 5 % narrower at each border than for staying armed. Turning through the step does not arm, and noise at a border cannot arm again right after it disarmed.

### EdgeTX Behaviour It Relies On

All facts are from EdgeTX v2.12.6. Check them again before changing the logical switches.

- Logical switches are computed in the order of their numbers (`switches.cpp:766-784`). A switch that reads another one gets the result of the same pass only if that one has a lower number. The order in which `basics()` creates them matters.
- A switch that reads itself works as a memory. It changes in the same pass as its condition.
- STICKY and EDGE change only at the 100 ms tick (`switches.cpp:1017-1105`).
- After an unexpected shutdown, EdgeTX restores the results of STICKY switches only (`edgetx.cpp:1534-1541`, `switches.cpp:475-483`), and only those of flight mode 0. That is why "the aircraft has flown" is a STICKY and comes before the switches that read it, and why the first pass after power on must be in flight mode 0. Radios without backup memory, such as the Pocket, restore nothing.
- Delay and duration of a logical switch are in steps of 0.1 s.

### Known Limits

- With ARM on a switch, a flight that never raised the throttle above 10 % of its travel leaves nothing to restore.
- "Reset session" on the radio clears all logical switches (`edgetx.cpp:1085-1119`). In flight this disarms, and the re-arm window does not open.

The same function also adds a flight timer, a switch warning at power on, and flight modes that allow stick trims only in MANUAL.

## EdgeTX Model Files

- EdgeTX reads a key that is missing from the file as 0. The wizard writes only what differs from that.
- The RF module is never written. The pilot sets it up on the radio after the first start.
- Radios store models either under free names (`model1.yml` and up) or in numbered slots (`model00.yml` and up). `EDGETX_BOARDS` has the kind and the limits of each board.
- Each board has its own schema. `checkSchemaKeys()` reports a key the board does not know. Boards whose schema was not checked are marked and give a warning.

## Ethos Models

Ethos stores models in a binary format that is not documented. The wizard therefore lets FrSky's own simulator create the file:

1. `ethosModel()` builds the parts of the model that the wizard sets: name, mixes, logic switches, variables and functions.
2. The simulator takes its default model, adds these parts and converts the result to the radio's format (`jsonToBin`).
3. The file is read back (`binToJson`) and compared, then loaded as the running model and compared again.
4. The simulator moves through the switch, knob and preset positions of `ethosSweepPlan()` and reports the channel outputs.
5. `ethosCheckRun()` compares each output with the expected one and the active modes with the mode ranges for the FC.

Only a file that passes all of this can be written, and only once.

The simulator is downloaded from FrSky when the pilot agrees. Version, size and SHA-256 are fixed in `ethosBoards.js`, and the files are checked again before each run. It runs in a child process without file writes, child processes or network access (`js/main/ethosSimChild.js`).

The model format is the one of Ethos 26.2, the simulators are version 26.2.1. To support a new version, the source tables in `ethosBoards.js` have to be measured again. That the output scale is the same as in EdgeTX is assumed and was not measured on a radio.

Not available on Ethos:

- the arm lock, except for ARM on a step of a knob or slider; that one does not check the throttle
- flight timer, trims only in MANUAL, switch warning and button chain
- ARM on two push buttons, and NAV LAUNCH together with another navigation mode on one position

## Files Read and Written on a Radio

All access is in the main process. The renderer names a folder and a file name, never a free path to write to.

| | EdgeTX SD card | Ethos drive |
|---|---|---|
| Recognised by | `RADIO/radio.yml` and `MODELS/` | `radio.bin` and `models/` |
| Read | `radio.yml`, folder listings, model files | `radio.bin`, folder listings, model files |
| Backup | `RADIO/` and `MODELS/` | model files and `radio.bin` |
| Written | `MODELS/model<number>.yml`, `SOUNDS/<language>/` | `models/model<NN>.bin`, `audio/<language>/<voice>/` |

- An existing file is never overwritten. `models.yml` and `radio.yml` are not changed.
- A model is written only after a backup of the same card that was read back and compared. Backups go to `inav-backups` in the application's user data folder.
- The card is identified by a hash: of `radio.yml` on EdgeTX, of `radio.bin` and all model files on Ethos. If it was changed or swapped since the pilot confirmed it, nothing is written (`CARD_CHANGED`, `CHANGED`).
- A new file is written under a temporary name, read back, renamed and read back again. The temporary name does not start with `model`, so the radio ignores a leftover.
- Only one backup, write or eject runs at a time. A second one gets `BUSY`.
- Ejecting uses the tool of the operating system. It is offered only where `checkEjectTarget()` (`js/main/radioSdPlatform.js`) accepts the drive, never for the system drive.

## Related

- `docs/modes-radio-wizard.md` - the wizard from the pilot's view
- `tests/radio-*.test.mjs` - tests for all parts above
- [EdgeTX source](https://github.com/EdgeTX/edgetx), folder `radio/src` for the paths above
- [FrSky's simulator documentation](https://raw.githubusercontent.com/FrSkyRC/ethos-tools/main/simulation/wasm_simulator.md)

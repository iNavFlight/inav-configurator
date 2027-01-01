# Modes & Radio Wizard

The wizard sets up flight modes on the flight controller and the matching model on the radio in one go. You click a switch on a drawing of your radio and choose the mode for each position. Channels and ranges follow from that.

It is in the **Modes** tab, behind the switch **Modes & Radio Wizard**. It is off by default, and turning it on or off changes nothing by itself.

## Steps

1. Connect the flight controller and open the Modes tab. Remove the propellers.
2. Choose your **Transmitter**. If it is not in the list, see [Your own radio](#your-own-radio).
3. Choose a **Model**:
   - **Custom** is almost empty. Every switch gets its own channel.
   - **Maiden & Tuning preset** (airplanes): launch, loiter, return to home and in-flight tuning.
   - **Flight & Navigation preset** (airplanes): for the time after the first flights.
4. Set **Radio link channels** to what your link really sends. The wizard warns when a switch sits on a channel that never arrives.
5. Click a switch in the drawing and choose the mode of each position. Knobs and sliders can move a servo or carry modes in steps.
6. **Save Settings to Flight Controller.** A question lists the changes first.
7. **Save Settings to Radio.** Connect the radio by USB in its storage mode first.
8. Select the new model on the radio. Set up the RF module and bind the receiver there if the wizard says the model has none.
9. Check every switch in the Receiver and Modes tabs before you fly.

Both saves are needed: the modes on the flight controller only fit the model that was made with them.

## What is written

| Where | What |
|---|---|
| Flight controller | Mode ranges. With a preset also adjustment ranges, the OSD layouts ALT 1 to 3 if they are empty or still as the wizard filled them, and the video system if you change it. |
| Radio | One new model file, and the voice announcements it needs that are not there yet. The radio's models are backed up to your computer first. No existing file is changed. |

## Arming

- ARM needs a switch that stays where you put it. A step of a knob, slider or 6-position switch works too, but you cannot disarm quickly with it.
- **Arm lock (EdgeTX):** the model sends ARM only after the switch was off with the throttle down. After disarming in flight, the switch alone arms again for 5 seconds.
- Do not use "Reset session" in the radio's menu while you fly. It clears the arm lock and disarms at once.
- With `fixed_wing_auto_arm` on, INAV arms as soon as the throttle leaves the bottom, and the arm lock has no effect.

## Ethos radios

The model is made with FrSky's Ethos simulator. The wizard asks before it downloads it once from FrSky's release page, and checks the file. It needs Ethos 26.2 or newer on the radio. Both presets are available for the X20 series.

An Ethos model has no arm lock, flight timer, stick trims or switch warning. Only ARM on a step of a knob or slider has a simple lock, which does not check the throttle. Models cannot be read back from an Ethos radio, and the wizard cannot check that the connected radio is the one you chose.

## Your own radio

Choose **New custom radio…** in the Transmitter list. Drag the controls to where they sit on your radio, or read their names and types with **Read from Radio Card** (EdgeTX, FreedomTX). Then choose the switches for arming, stabilisation and return to home. Without a 3-position switch for stabilisation the radio can be saved too, but its models start without ANGLE and MANUAL and fly in ACRO until you assign one.

## Load and save

- **Load Model File from Radio** reads an EdgeTX model. Connect the flight controller it was made for, because only that one knows which channel switches which mode. Parts the wizard does not know are listed and left out.
- **Save Model to File** and **Load Model File from File** keep a setup on your computer or share it. These files are not model files for the radio.

## Camber and Butterfly

These rows appear in the Modes tab once the Servo Wizard has set up flaps.

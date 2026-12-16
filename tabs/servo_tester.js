'use strict';

import GUI from './../js/gui';
import FC from './../js/fc';
import MSP from './../js/msp';
import MSPCodes from './../js/msp/MSPCodes';
import mspDeduplicationQueue from './../js/msp/mspDeduplicationQueue';
import i18n from './../js/localization';
import {
    SERVO_TESTER_OUTPUT_PWM,
    SERVO_TESTER_DEFAULT_LIMIT_MIN,
    SERVO_TESTER_DEFAULT_LIMIT_MAX,
    SERVO_TESTER_DEFAULT_NEUTRAL,
    servoTesterPulseRange,
    clampServoTesterPulse,
    normalizeServoTesterLimits,
    normalizeServoTesterNeutral,
    createServoTesterSendBuffer,
} from './../js/servoTester';

const servoTesterTab = {
    sendBuffer: null,
};

function channelLabel(channel) {
    if (channel.type === SERVO_TESTER_OUTPUT_PWM) {
        return 'S' + channel.number;
    }
    return i18n.getMessage('servoTesterSbusChannel', [channel.number]);
}

function numberInput(value, range, titleKey) {
    return $('<input type="number" step="1">')
        .attr({ min: range.min, max: range.max, title: i18n.getMessage(titleKey) })
        .val(value);
}

function addChannelRow($container, channel, index, sendBuffer) {
    const range = servoTesterPulseRange(channel.type);
    let limits = { min: SERVO_TESTER_DEFAULT_LIMIT_MIN, max: SERVO_TESTER_DEFAULT_LIMIT_MAX };
    let neutral = SERVO_TESTER_DEFAULT_NEUTRAL;
    // Pads start without a pulse, S.Bus starts every channel at 1500 us
    let sent = channel.type !== SERVO_TESTER_OUTPUT_PWM;

    const $label = $('<span>').text(channelLabel(channel));
    const $value = numberInput(sent ? neutral : '', limits, 'servoTesterPulseTitle');
    const $min = numberInput(limits.min, range, 'servoTesterLowEndTitle');
    // The browser marks the neutral position on the slider and snaps to it while dragging
    const $neutralMark = $('<option>').val(neutral);
    const $marks = $('<datalist>').attr('id', 'servo-tester-marks-' + index).append($neutralMark);
    const $slider = $('<input type="range" step="1">')
        .attr({ min: limits.min, max: limits.max, list: $marks.attr('id') })
        .val(neutral);
    const $max = numberInput(limits.max, range, 'servoTesterHighEndTitle');
    const $neutral = numberInput(neutral, limits, 'servoTesterNeutralTitle');
    const $neutralButton = $('<div class="default_btn narrow">')
        .append($('<a href="#">').text(i18n.getMessage('servoTesterNeutral')));

    function output(pulse) {
        $slider.val(pulse);
        $value.val($slider.val());
        sent = true;
        sendBuffer.set(index, Number($slider.val()));
    }

    function setNeutral(value) {
        // A servo without a pulse yet only has its slider moved along
        const atNeutral = Number($slider.val()) === neutral;
        neutral = normalizeServoTesterNeutral(value, limits, neutral);
        $neutral.val(neutral);
        $neutralMark.val(neutral);
        if (atNeutral && sent) {
            output(neutral);
        } else if (atNeutral) {
            $slider.val(neutral);
        }
    }

    $slider.on('input', () => output($slider.val()));
    $neutral.on('change', () => setNeutral($neutral.val()));

    $value.on('change', function () {
        const pulse = clampServoTesterPulse($value.val());
        if (pulse === null) {
            $value.val(sent ? $slider.val() : '');
            return;
        }
        output(pulse);
    });

    $min.add($max).on('change', function () {
        limits = normalizeServoTesterLimits($min.val(), $max.val(), limits, range);
        $min.val(limits.min);
        $max.val(limits.max);

        const before = $slider.val();
        $slider.attr({ min: limits.min, max: limits.max });
        $value.add($neutral).attr({ min: limits.min, max: limits.max });
        // The browser keeps the slider inside its new ends; the servo follows it
        if (sent && $slider.val() !== before) {
            output($slider.val());
        }
        setNeutral(neutral);
    });

    $neutralButton.find('a').on('click', function (event) {
        event.preventDefault();
        output(neutral);
    });

    $('<div class="pid-slider-row">')
        .append($label, $value, $min, $slider, $marks, $max, $neutral, $neutralButton)
        .appendTo($container);
}

servoTesterTab.initialize = function (callback) {

    if (GUI.active_tab !== this) {
        GUI.active_tab = this;
    }

    this.sendBuffer = createServoTesterSendBuffer(payload => {
        MSP.send_message(MSPCodes.MSP2_INAV_SET_SERVO_TESTER, payload);
    }, () => mspDeduplicationQueue.check(MSPCodes.MSP2_INAV_SET_SERVO_TESTER));

    import('./servo_tester.html?raw').then(({ default: html }) => GUI.load(html, () => {
        i18n.localize();

        const $channels = $('#servo-tester-channels');
        FC.SERVO_TESTER.channels.forEach((channel, index) => {
            addChannelRow($channels, channel, index, this.sendBuffer);
        });
        $('#servo-tester-no-channels').toggle(FC.SERVO_TESTER.channels.length === 0);

        GUI.content_ready(callback);
    })).catch(err => console.error('Failed to load the servo tester tab:', err));
};

servoTesterTab.cleanup = function (callback) {
    if (this.sendBuffer) {
        this.sendBuffer.cancel();
        this.sendBuffer = null;
    }

    if (callback) {
        callback();
    }
};

export default servoTesterTab;

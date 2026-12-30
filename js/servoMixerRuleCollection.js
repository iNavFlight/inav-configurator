'use strict';

import ServoMixRule from './servoMixRule.js';

var ServoMixerRuleCollection = function () {

    let self = {},
        data = [],
        inactiveData = [],
        maxServoCount = 16,
        maxServoRuleCount = null;

    self.setServoCount = function (value) {
        maxServoCount = value;
    };

    self.getServoCount = function () {
        return maxServoCount;
    }

    // null when the firmware does not report it
    self.setServoRulesCount = function (value) {
        maxServoRuleCount = value;
    };

    self.getServoRulesCount = function () {
        // Firmware that does not report its rule count has two rules per servo
        return maxServoRuleCount ?? self.getServoCount() * 2;
    }

    self.put = function (element) {
        if (data.length < self.getServoRulesCount()) {
            data.push(element);
        }else{
            inactiveData.push(element); //store the data for mixer_profile 2
        }
    };

    self.get = function () {
        return data;
    };

    // Rules of the other mixer profile (read only)
    self.getInactive = function () {
        return inactiveData;
    };

    self.drop = function (index) {
        data[index].setRate(0);
        self.cleanup();
    };

    self.flush = function () {
        data = [];
        inactiveData = [];
    };

    self.cleanup = function () {
        var tmpData = [];
        var tmpInactiveData = [];
        data.forEach(function (element) {
            if (element.isUsed()) {
                tmpData.push(element);
            }
        });
        inactiveData.forEach(function (element) {
            if (element.isUsed()) {
                tmpInactiveData.push(element);
            }
        });
        data = tmpData;
        inactiveData = tmpInactiveData;
    };

    self.inflate = function () {
        while (self.hasFreeSlots()) {
            self.put(new ServoMixRule(0, 0, 0, 0));
        }
    };

    self.hasFreeSlots = function () {
        return data.length < self.getServoRulesCount();
    };

    self.isServoConfigured = function(servoId) {

        for (let ruleIndex in data) {
            if (data.hasOwnProperty(ruleIndex)) {
                let rule = data[ruleIndex];

                if (rule.getTarget() == servoId && rule.isUsed()) {
                    return true;
                }
            }
        }
        for (let ruleIndex in inactiveData) {
            if (inactiveData.hasOwnProperty(ruleIndex)) {
                let rule = inactiveData[ruleIndex];

                if (rule.getTarget() == servoId && rule.isUsed()) {
                    return true;
                }
            }
        }
        return false;
    };

    self.getServoMixRuleFromTarget = function(wantedTarget) {
        let returnTarget = null;

        for (let ruleIndex in data) {
            if (data.hasOwnProperty(ruleIndex)) {
                if (data[ruleIndex].getTarget() == wantedTarget) {
                    returnTarget = data[ruleIndex];
                    break;
                }
            }
        }

        return returnTarget;
    }

    self.getNumberOfConfiguredServos = function () {
        let count = 0;
        for (let i = 0; i < self.getServoCount(); i ++) {
            if (self.isServoConfigured(i)) {
                count++;
            }
        }
        return count;
    };

    self.getUsedServoIndexes = function () {
        let out = new Set();

        data.forEach(rule => {
            if (rule.isUsed()) out.add(rule.getTarget());
        });

        return Array.from(out).sort((a, b) => a - b);
    }

    self.getNextUnusedIndex = function() {
        let nextTarget = 0;

        for (let ruleIndex in data) {
            if (data.hasOwnProperty(ruleIndex)) {
                let target = data[ruleIndex].getTarget();
                if (target > nextTarget) {
                    nextTarget = target;
                }
            }
        }

        return nextTarget+1;
    }

    return self;
};

export default ServoMixerRuleCollection;
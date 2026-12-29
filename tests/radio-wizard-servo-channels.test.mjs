import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { servoRuleRcChannels, servoChannelConflicts } from '../js/radioWizardPreset.js';
import { presetExport } from '../js/radioWizardPanel.js';

// Input ids from inav src/main/flight/servos.h:35-76 (maintenance-10.x)
describe('servo channels stay free of mode switches', () => {
    test('input ids map to RC channels; other inputs and unused rules do not count', () => {
        const used = (input) => ({ used: true, input });
        assert.deepEqual(servoRuleRcChannels([used(8), used(11), used(15), used(22), used(42), used(49)]), [5, 8, 9, 16, 17, 24]);
        // 12/13 gimbal, 14 feature flaps, 23 stabilized roll+, 29 MAX, 41 headtracker roll
        assert.deepEqual(servoRuleRcChannels([12, 13, 14, 23, 29, 41, 0].map(used)), []);
        assert.deepEqual(servoRuleRcChannels([{ used: false, input: 11 }, used(11), used(11)]), [8]);
    });
    test('conflicts: each shared channel once', () => {
        assert.deepEqual(servoChannelConflicts([{ channel: 6 }, { channel: 6 }, { channel: 9 }], [6, 8]), [6]);
        assert.deepEqual(servoChannelConflicts([{ channel: 6 }], []), []);
    });
    test('a preset skips the reserved channel', () => {
        const free = presetExport({ transmitter: 'horus', preset: 'maidenTuning', reservedChannels: [] });
        const kept = presetExport({ transmitter: 'horus', preset: 'maidenTuning', reservedChannels: [8] });
        assert.ok(free.ranges.some((r) => r.channel === 8));
        assert.ok(!kept.ranges.some((r) => r.channel === 8));
        assert.ok(kept.ranges.some((r) => r.channel === 9));
    });
});

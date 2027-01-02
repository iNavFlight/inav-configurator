/**
 * INAV RC Channels API Definition
 * 
 * Location: js/transpiler/api/definitions/rc.js
 * 
 * RC receiver channel values and states.
 * Logic conditions can read and override RC channels 1-34.
 */

'use strict';

import { RC_CHANNEL } from '../../transpiler/inav_constants.js';

// Generate RC channel definitions
// RC channels are accessed as rc[1] through rc[N] (1-based, matching INAV firmware)
// Each channel has: value, low, mid, high properties

const rcChannels = {};

for (let i = RC_CHANNEL.MIN_CHANNEL; i <= RC_CHANNEL.MAX_CHANNEL; i++) {
  rcChannels[i] = {
    type: 'object',
    desc: `RC channel ${i}`,
    readonly: true,
    properties: {
      value: {
        type: 'number',
        unit: 'us',
        desc: `Channel ${i} value in microseconds (1000-2000)`,
        readonly: true,
        range: [1000, 2000],
        inavOperand: { type: 4, value: i } // OPERAND_RC_CHANNEL (1-based)
      },

      low: {
        type: 'boolean',
        desc: `Channel ${i} is in low position (< 1333us)`,
        readonly: true,
        inavOperand: { type: 4, value: i }
      },

      mid: {
        type: 'boolean',
        desc: `Channel ${i} is in middle position (1333-1666us)`,
        readonly: true,
        inavOperand: { type: 4, value: i }
      },

      high: {
        type: 'boolean',
        desc: `Channel ${i} is in high position (> 1666us)`,
        readonly: true,
        inavOperand: { type: 4, value: i }
      }
    }
  };
}

export default rcChannels;

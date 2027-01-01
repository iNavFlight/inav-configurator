#!/usr/bin/env node
/**
 * Tests for the servo wizard avatar (js/servoWizardAvatar.js): every surface
 * of a build is drawn as one clickable group, labels are escaped, and the
 * state classes and direction arrows follow the given state.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { generate, TAIL } from '../js/servoWizardGenerator.js';
import { renderAvatar } from '../js/servoWizardAvatar.js';

const surfaceIds = (svg) => [...svg.matchAll(/data-surface="([^"]+)"/g)].map((m) => m[1]);

describe('servo wizard avatar', () => {
    test('one clickable group per surface, for a fully loaded build', () => {
        const g = generate({ ailerons: 3, flaps: 2, spoilers: 'wing', drive: 'edf', gear: true,
            gimbal: { axes: 3, source: 'headtracker' }, free: ['lights'] });
        const svg = renderAvatar(g.surfaces);
        assert.deepEqual(surfaceIds(svg), g.surfaces.map((s) => s.id));
        assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
    });

    test('V-tail draws two panels and no rudder', () => {
        const svg = renderAvatar(generate({ ailerons: 1, tail: TAIL.VTAIL }).surfaces);
        assert.ok(surfaceIds(svg).includes('vtailL') && surfaceIds(svg).includes('vtailR'));
        assert.ok(!surfaceIds(svg).includes('rudder'));
    });

    test('state: classes, labels and arrows', () => {
        const g = generate({ ailerons: 1 });
        const svg = renderAvatar(g.surfaces, { state: {
            aileron1R: { label: 'S2', assigned: true, deflection: 1 },
            aileron1L: { selected: true },
            rudder: { deflection: -1 },
        } });
        assert.match(svg, /class="servo-wizard-surface is-assigned is-moving" data-surface="aileron1R"/);
        assert.match(svg, /class="servo-wizard-surface is-selected" data-surface="aileron1L"/);
        assert.match(svg, />S2</);
        assert.match(svg, /▲/); // aileron up
        assert.match(svg, /◀/); // rudder left
    });

    test('user names are escaped', () => {
        const g = generate({ ailerons: 1, free: ['<b>&"x'] });
        const svg = renderAvatar(g.surfaces);
        assert.ok(svg.includes('&lt;b&gt;&amp;&quot;x'));
        assert.ok(!svg.includes('<b>'));
    });

    test('wing surfaces stay inside the view box', () => {
        const g = generate({ ailerons: 4, flaps: 2 });
        const svg = renderAvatar(g.surfaces);
        for (const m of svg.matchAll(/<rect x="([\d.-]+)" y="[\d.-]+" width="([\d.]+)"/g)) {
            assert.ok(+m[1] >= 0 && +m[1] + +m[2] <= 400, m[0]);
        }
    });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import CliColorizer from '../js/cliColorizer.js';

function format(line) {
    CliColorizer.setEnabled(true);
    return CliColorizer.formatLine(line);
}

function plainText(html) {
    return html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

test('disabled colorizer passes the line through untouched', () => {
    CliColorizer.setEnabled(false);
    const line = '### ERROR: a &lt b = 5';
    assert.equal(CliColorizer.formatLine(line), line);
});

test('coloring never changes the visible text', () => {
    const lines = [
        '### ERROR: Invalid name',
        '# Ports',
        'set gyro_lpf = 256HZ',
        'serial 0 1 115200 115200 0 115200',
        'feature -GPS',
        'Sensor status: GYRO=OK, ACC=OK, MAG=NONE, BARO=FAILING',
        'Voltage: 16.20V (4S battery - OK)',
        'gyro_lpf = 256HZ',
        'Allowed range: 0 - 100',
        'help - display command help',
        'Arming disabled flags: NAV RX',
        'a & b',
    ];
    for (const line of lines) {
        assert.equal(plainText(format(line)), line);
    }
});

test('buffer entities are decoded and re-escaped properly', () => {
    assert.equal(format('use &ltname&gt & more'), 'use &lt;name&gt; &amp; more');
});

test('error line', () => {
    assert.equal(format('### ERROR: Parse error'), '<span class="cli-error">### ERROR: Parse error</span>');
});

test('hash line is a comment unless it echoes a sent command', () => {
    CliColorizer.reset();
    assert.equal(format('# version'), '<span class="cli-comment"># version</span>');
    CliColorizer.expectEcho('version\n');
    assert.equal(format('# version'), '<span class="cli-prompt">#</span><span class="cli-echo"> version</span>');
    assert.equal(format('# version'), '<span class="cli-comment"># version</span>');
});

test('warnings and system messages', () => {
    assert.match(format('Arming disabled flags: NAV RX'), /^<span class="cli-warn">/);
    assert.doesNotMatch(format('Arming disabled flags: 0x0'), /cli-warn/);
    assert.match(format('Rebooting'), /^<span class="cli-highlight">/);
});

test('dump command lines', () => {
    assert.equal(format('set nav_rth_altitude = 5000'),
        '<span class="cli-keyword">set</span> nav_rth_altitude <span class="cli-dim">=</span> <span class="cli-value">5000</span>');
    assert.equal(format('set acc_hardware = ICM42605'),
        '<span class="cli-keyword">set</span> acc_hardware <span class="cli-dim">=</span> <span class="cli-value">ICM42605</span>');
    assert.match(format('set gyro_zero_x = -4'), /<span class="cli-value">-4<\/span>/);
    assert.match(format('set failsafe_recovery = OFF'), /<span class="cli-off">OFF<\/span>/);
    assert.equal(format('mixer_profile 1'), '<span class="cli-keyword">mixer_profile</span> <span class="cli-value">1</span>');
    assert.equal(format('mmix 0 1.000 -0.5 0x1F'),
        '<span class="cli-keyword">mmix</span> <span class="cli-value">0</span> <span class="cli-value">1.000</span> <span class="cli-value">-0.5</span> <span class="cli-value">0x1F</span>');
    assert.equal(format('timer_output_mode 0 LED'),
        '<span class="cli-keyword">timer_output_mode</span> <span class="cli-value">0</span> <span class="cli-value">LED</span>');
    assert.match(format('osd_layout 0 2 0 0 V'), /<span class="cli-value">V<\/span>$/);
    assert.equal(format('feature -GPS'), '<span class="cli-keyword">feature</span> <span class="cli-bad">-GPS</span>');
    assert.equal(format('feature GPS'), '<span class="cli-keyword">feature</span> <span class="cli-good">GPS</span>');
});

test('key/value and status tokens', () => {
    const html = format('Sensor status: GYRO=OK, MAG=NONE, BARO=FAILING');
    assert.match(html, /^<span class="cli-key">Sensor status:<\/span>/);
    assert.match(html, /<span class="cli-good">OK<\/span>/);
    assert.match(html, /<span class="cli-off">NONE<\/span>/);
    assert.match(html, /<span class="cli-bad">FAILING<\/span>/);
});

test('numbers are colored only as values after ":" or "="', () => {
    assert.match(format('  SYSCLK = 168 MHz'), /<span class="cli-value">168 MHz<\/span>/);
    assert.match(format('Voltage: 16.20V'), /<span class="cli-value">16\.20V<\/span>/);
    assert.match(format('DroneCAN: nodeID=1, bitrate=1000 kbps'), /nodeID=<span class="cli-value">1<\/span>, bitrate=<span class="cli-value">1000<\/span>/);
    assert.doesNotMatch(format('   BATTERY : configured = ADC 1, used = ADC 1'), /cli-value/);
    assert.doesNotMatch(format('Blackbox: paused 0 times for a full card buffer'), /cli-value/);
    assert.doesNotMatch(format('INAV/MATEKH743 10.0.0 Dec 21 2026 / 14:28:23 (12fb3174)'), /cli-value/);
    assert.doesNotMatch(format('Current Time: 2041-06-28T01:04:00.000+00:00'), /cli-value/);
    assert.doesNotMatch(format('Reading 16 bytes at 4096:'), /cli-value/);
});

test('help line', () => {
    assert.equal(format('save - save and reboot'),
        '<span class="cli-keyword">save</span><span class="cli-dim"> - </span>save and reboot');
});

test('tasks table', () => {
    assert.equal(format('Task list         rate/hz  max/us  avg/us maxload avgload     total/ms'),
        '<span class="cli-highlight">Task list         rate/hz  max/us  avg/us maxload avgload     total/ms</span>');
    assert.equal(format(' 0 -       SYSTEM      10      12    0.5%'),
        '<span class="cli-dim"> 0 -</span><span class="cli-key">       SYSTEM</span>'
        + '      <span class="cli-value">10</span>      <span class="cli-value">12</span>    <span class="cli-value">0.5%</span>');
    assert.equal(format('Total (excluding SERIAL)    12.3%  4.5%'),
        '<span class="cli-key">Total (excluding SERIAL)</span>    <span class="cli-value">12.3%</span>  <span class="cli-value">4.5%</span>');
    assert.doesNotMatch(format('System load: 4, cycle time: 503, PID rate: 1988'), /cli-dim/);
});

test('echoes are matched in the order the commands were sent', () => {
    CliColorizer.reset();
    CliColorizer.expectEcho('dump');
    CliColorizer.expectEcho('save');
    assert.match(format('# save'), /cli-comment/);
    assert.match(format('# dump'), /cli-echo/);
    assert.match(format('# save'), /cli-echo/);
});

test('a stale expectation does not block later echoes for good', () => {
    CliColorizer.reset();
    CliColorizer.expectEcho('never echoed');
    for (let i = 0; i < 8; i++) {
        CliColorizer.expectEcho('status');
    }
    assert.match(format('# status'), /cli-echo/);
});

test('long whitespace runs are formatted in linear time and keep their text', () => {
    const line = 'key:' + ' '.repeat(200000) + 'x =' + ' '.repeat(200000) + 'y';
    const started = performance.now();
    assert.equal(plainText(format(line)), line);
    assert.ok(performance.now() - started < 2000);
});

test('table row keeps trailing whitespace', () => {
    assert.equal(plainText(format('Total  12.3%  4.5%  ')), 'Total  12.3%  4.5%  ');
});

const LONG_LINE_LENGTH = 200000;
const LONG_LINE_BUDGET_MS = 2000;
const DUMP_LINE_COUNT = 20000;
const DUMP_BUDGET_MS = 2000;

const LONG_LINES = {
    'plain words': 'lorem ipsum '.repeat(LONG_LINE_LENGTH / 12),
    'digits only': '1234567890'.repeat(LONG_LINE_LENGTH / 10),
    'numeric columns': 'Total' + ' 12.5%'.repeat(LONG_LINE_LENGTH / 6),
    'key/value pairs': 'Status: ' + 'GYRO=OK, MAG=NONE, rate=1000, '.repeat(LONG_LINE_LENGTH / 30),
    'set with long value': 'set name = ' + 'A1,'.repeat(LONG_LINE_LENGTH / 3),
    'command arguments': 'serial' + ' 115200'.repeat(LONG_LINE_LENGTH / 7),
    'colons and spaces': ': '.repeat(LONG_LINE_LENGTH / 2),
    'equals signs': '= '.repeat(LONG_LINE_LENGTH / 2),
    'unterminated key': 'a'.repeat(LONG_LINE_LENGTH),
    'comment': '# ' + 'x'.repeat(LONG_LINE_LENGTH),
};

for (const [name, line] of Object.entries(LONG_LINES)) {
    test(`long line (${line.length} chars): ${name}`, (t) => {
        const started = performance.now();
        const html = format(line);
        const elapsed = performance.now() - started;
        t.diagnostic(`${elapsed.toFixed(1)} ms`);
        assert.equal(plainText(html), line);
        assert.ok(elapsed < LONG_LINE_BUDGET_MS, `took ${elapsed.toFixed(1)} ms`);
    });
}

test(`long output: ${DUMP_LINE_COUNT} dump lines`, (t) => {
    const sample = [
        '# master',
        'set gyro_main_lpf_hz = 90',
        'set acc_hardware = ICM42605',
        'serial 0 1 115200 115200 0 115200',
        'feature -GPS',
        'aux 0 0 0 1700 2100',
        'Sensor status: GYRO=OK, ACC=OK, MAG=NONE, BARO=FAILING',
        ' 0 -       SYSTEM      10      12       1    0.0%    0.0%         5',
        '### ERROR: Invalid name',
        '',
    ];
    const started = performance.now();
    for (let i = 0; i < DUMP_LINE_COUNT; i++) {
        const line = sample[i % sample.length];
        assert.equal(plainText(format(line)), line);
    }
    const elapsed = performance.now() - started;
    t.diagnostic(`${elapsed.toFixed(1)} ms, ${(elapsed * 1000 / DUMP_LINE_COUNT).toFixed(1)} us per line`);
    assert.ok(elapsed < DUMP_BUDGET_MS, `took ${elapsed.toFixed(1)} ms`);
});

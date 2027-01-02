#!/usr/bin/env node
/**
 * On a reboot SITL restarts itself. On Windows every reboot leaves a new child process, and from the second one on
 * the process in between is gone, so ending the tree of the started process misses the running SITL. It kept the port,
 * and the installer could not remove its file.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../js/main/child_process.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace('export default child_process;', 'return child_process;');

/** Starts SITL, lets it write these lines, stops it. Returns the programs that were run to stop it. */
function stopAfter(platform, exitCode, ...lines) {
    const calls = [];
    const child = Object.assign(new EventEmitter(), {
        pid: 4711, exitCode, spawnfile: 'C:/app/sitl/windows/inav_SITL.exe',
        stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => calls.push('kill'),
    });
    const spawnSync = (file, args, options) => calls.push({ file: path.win32.basename(file), args: args.join(' '), sitl: options.env?.INAV_SITL_FILE });
    const processes = new Function('spawn', 'spawnSync', 'path', 'process', source)(() => child, spawnSync, path.win32, { platform, env: { SYSTEMROOT: 'C:\\Windows' } });
    processes.start('sitl', [], undefined, { isDestroyed: () => true });
    lines.forEach(line => child.stderr.emit('data', Buffer.from(line)));
    processes.stop();
    processes.stop(); // nothing left to stop
    return calls;
}
const taskkill = { file: 'taskkill.exe', args: '/pid 4711 /t /f', sitl: undefined };

test('Windows: a SITL that rebooted is also ended by its file, and only that file', () => {
    const calls = stopAfter('win32', null, '[SYSTEM] Init...\n', '[SYSTEM] Reset\n');
    assert.deepEqual(calls.slice(0, 2), [taskkill, 'kill']);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].file, 'powershell.exe');
    assert.equal(calls[2].sitl, 'C:\\app\\sitl\\windows\\inav_SITL.exe');
    assert.match(calls[2].args, /Where-Object ExecutablePath -eq \$env:INAV_SITL_FILE \| ForEach-Object \{ Stop-Process -Id \$_\.ProcessId -Force \}$/);
    assert.equal(stopAfter('win32', 0, '[SYSTEM] Reset\n').length, 2, 'also when the first process has ended');
});

test('without a reboot, and on other systems, nothing more than before', () => {
    assert.deepEqual(stopAfter('win32', null, '[SYSTEM] Init...\n'), [taskkill, 'kill']);
    assert.deepEqual(stopAfter('linux', null, '[SYSTEM] Reset\n'), ['kill']);
});

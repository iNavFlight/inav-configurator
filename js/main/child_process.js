import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'

const child_process = {
    _processes: [],

    start: function (command, args, opts, window) {
        var process;
        try {
            process = spawn(command, args, opts);
        } catch (err) {
            console.log(`[child_process] Spawn error: ${err.message}`);
            if (!window.isDestroyed()) {
                window.webContents.send('onChildProcessError', { message: `Spawn error: ${err.message}` });
            }
            return -1;
        }

        this._processes.push(process);

        process.stdout.on('data', (data) => {
            if (!window.isDestroyed()) {
                window.webContents.send('onChildProcessStdout', data.toString());
            }
        });

        process.stderr.on('data', (data) => {
            if (data.toString().includes('[SYSTEM] Reset')) {
                process.rebooted = true;
            }
            if (!window.isDestroyed()) {
                window.webContents.send('onChildProcessStderr', data.toString());
            }
        });

        process.on('error', (error) => {
            console.log(`[child_process] Error: ${error.message}`);
            if (!window.isDestroyed()) {
                window.webContents.send('onChildProcessError', { message: error.message });
            }
        });

        process.on('exit', (code, signal) => {
            if (!window.isDestroyed()) {
                window.webContents.send('onChildProcessExit', { code, signal });
            }
        });
    },

    stop: function() {
        const system32 = path.join(process.env.SYSTEMROOT || 'C:\\Windows', 'System32');
        for (const child of this._processes) {
            if (child) {
                try {
                    if (process.platform === 'win32' && child.exitCode === null) {
                        // After a reboot SITL runs on as a child of the process started here
                        spawnSync(path.join(system32, 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 5000 });
                    }
                    child.kill();
                    if (process.platform === 'win32' && child.rebooted) {
                        // After the second reboot the process in between is gone and with it the tree: find SITL by its file
                        spawnSync(path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
                            // Get-Process gives a 32-bit Configurator no path of the 64-bit SITL
                            'Get-CimInstance Win32_Process | Where-Object ExecutablePath -eq $env:INAV_SITL_FILE | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }'],
                        { windowsHide: true, timeout: 15000, env: { ...process.env, INAV_SITL_FILE: path.resolve(child.spawnfile) } });
                    }
                } catch (err) {
                    console.log(err);
                }
            }
        }
        this._processes = [];
    }
};

export default child_process;
import { chmod, rm, mkdirSync, existsSync } from 'node:fs';
import { app, BrowserWindow, ipcMain, Menu, MenuItem, shell, dialog, session, net } from 'electron';
import windowStateKeeper from 'electron-window-state';
import Store from "electron-store";
import path from 'path';
import { fileURLToPath } from 'node:url';
import started from 'electron-squirrel-startup';
import { writeFile, readFile, appendFile, readdir, mkdir, access } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { execFile, fork } from 'node:child_process';

import tcp from './tcp';
import udp from './udp';
import serial from './serial';
import child_process from './child_process';
import { createRadioSd } from './radioSd';
import { createEthosSim, writeCheckedModel } from './ethosSim';
import { createEthosStorage } from './ethosStorage';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Returns the base path for SITL binaries.
 * - In packaged mode: uses Electron's resourcesPath (where extraResource files are placed)
 * - In dev mode: uses the source location in resources/public/sitl
 */
function getSitlBasePath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'sitl');
  } else {
    return path.join(app.getAppPath(), 'resources', 'public', 'sitl');
  }
}

const usbBootloaderIds =  [
  { vendorId: 1155, productId: 57105}, 
  { vendorId: 11836, productId: 57105}
];

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

let mainWindow = null;
let bluetoothDeviceChooser = null;
let btDeviceList = null;
let selectBluetoothCallback = null;

const store = new Store();

// Workaround for some Linux systems: https://github.com/electron/electron/issues/32760
if (store.get('disable_3d_acceleration', false)) {
  app.disableHardwareAcceleration();
}

// Enable remote debugging in development mode
// This allows chrome://inspect and Playwright CDP connections
if (!app.isPackaged) {  // Development mode (not packaged)
  const port = process.env.CDP_PORT ?? '9222';
  app.commandLine.appendSwitch('remote-debugging-port', port);
  console.log(`[cdp] Remote debugging enabled on port ${port}`);
  console.log(`   Chrome DevTools: chrome://inspect`);
  console.log(`   CDP Endpoint: http://localhost:${port}`);
}

// In Electron the bluetooth device chooser didn't exist, so we have to build our own
function createDeviceChooser() {
  bluetoothDeviceChooser = new BrowserWindow({
    parent: mainWindow,
    width: 410,
    height: 600,
    webPreferences: {
      preload: path.join(__dirname, 'bt-device-chooser-preload.mjs'),
    }
  });
  bluetoothDeviceChooser.removeMenu();
  
  if (BT_DEVICE_CHOOSER_VITE_DEV_SERVER_URL) {
    bluetoothDeviceChooser.loadURL(`${BT_DEVICE_CHOOSER_VITE_DEV_SERVER_URL}/js/libraries/bluetooth-device-chooser/bt-device-chooser-index.html`);
  } else {
    bluetoothDeviceChooser.loadFile(path.join(__dirname, `../renderer/${BT_DEVICE_CHOOSER_VITE_NAME}/js/libraries/bluetooth-device-chooser/bt-device-chooser-index.html`));
  }
  

  bluetoothDeviceChooser.on('closed', () => {
    btDeviceList = null;
    if (selectBluetoothCallback) {
      selectBluetoothCallback('');
      selectBluetoothCallback = null;
    }
    bluetoothDeviceChooser = null;
  });

  ipcMain.on('deviceSelected', (_event, deviceID) => {
    if (selectBluetoothCallback) {
      selectBluetoothCallback(deviceID);
      selectBluetoothCallback = null;
    }
  });

}

app.on('ready', () => {
  // Electron provides no valid Referer for OSM tiles (file:// in prod, localhost in dev).
  // OSM CDN rejects both with 403, so inject the required headers unconditionally.
  const PROJECT_URL = 'https://github.com/iNavFlight/inav-configurator';
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['https://tile.openstreetmap.org/*', 'https://*.tile.openstreetmap.org/*'] },
    (details, callback) => {
      details.requestHeaders['Referer'] = PROJECT_URL;
      details.requestHeaders['User-Agent'] = `INAV-Configurator/${app.getVersion()} (${PROJECT_URL})`;
      callback({ requestHeaders: details.requestHeaders });
    }
  );

  createWindow();
});

function createWindow() {

  let mainWindowState = windowStateKeeper({
    defaultWidth: 800,
    defaultHeight: 600
  });
  
  mainWindow = new BrowserWindow({
    x: mainWindowState.x,
    y: mainWindowState.y,
    width: mainWindowState.width,
    height: mainWindowState.height,
    autoHideMenuBar: true,
    icon: "images/inav_icon_128.png",
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      nodeIntegration: true,
      webSecurity: false,
      contextIsolation: true
    },
  });

  mainWindow.webContents.on('context-menu', (_, props) => {
    const menu = new Menu()  ;
    menu.append(new MenuItem({ label: "Undo", role: "undo", accelerator: 'CmdOrCtrl+Z', visible: props.isEditable }));
    menu.append(new MenuItem({ label: "Redo", role: "redo", accelerator: 'CmdOrCtrl+Y', visible: props.isEditable }));
    menu.append(new MenuItem({ type: "separator", visible: props.isEditable }));
    menu.append(new MenuItem({ label: 'Cut', role: 'cut', accelerator: 'CmdOrCtrl+X', visible: props.isEditable && props.selectionText }));
    menu.append(new MenuItem({ label: 'Copy', role: 'copy', accelerator: 'CmdOrCtrl+C', visible: props.selectionText }));
    menu.append(new MenuItem({ label: 'Paste', role: 'paste', accelerator: 'CmdOrCtrl+V', visible: props.isEditable }));
    menu.append(new MenuItem({ label: "Select all", role: 'selectAll', accelerator: 'CmdOrCtrl+A', visible: props.isEditable}));

    menu.items.forEach(item => {
      if (item.visible) {
        menu.popup();
        return;
      } 
    });
  });

  mainWindow.webContents.on('select-bluetooth-device', (event, deviceList, callback) => {
    event.preventDefault();
    selectBluetoothCallback = callback;

    const compare = (a, b) => {
      if (a.length !== b.length) {
        return false;
      }
      a.every((element, index) => {
        if (element.deviceId !== b[index].deviceId) {
          return false;
        }
      })
      return true;
    }

    if (!btDeviceList || !compare(btDeviceList, deviceList)) {
      btDeviceList = [...deviceList];
  
      if (!bluetoothDeviceChooser) {
        createDeviceChooser();
      }
      bluetoothDeviceChooser.webContents.send('ble-scan', btDeviceList);
    }
  });

  
  mainWindow.webContents.session.on('select-usb-device', (event, details, callback) => {
    console.log(details.deviceList)
    let premittedDevice = null;
    if (details.deviceList) {
      details.deviceList.every((device, idx) => {
        if (device.productId == usbBootloaderIds[idx].productId && device.vendorId == usbBootloaderIds[idx].vendorId) {
          premittedDevice = device.deviceId;
          return;
        }
      });
    } 

    if (premittedDevice) {
      callback(premittedDevice);
    } else {
      callback();
    }
  });

  mainWindow.webContents.session.setDevicePermissionHandler((details) => {
    if (details.deviceType === 'usb') {     
        return true;
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Open links starts with https:// in default browser
    if (url.startsWith('https://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }

    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        autoHideMenuBar: true
      }
    }
  });

  app.commandLine.appendSwitch('disable-features', 'OutOfBlinkCors');
  
  if (process.platform === "linux"){
    app.commandLine.appendSwitch("enable-experimental-web-platform-features", true);
  }

  app.commandLine.appendSwitch("enable-web-bluetooth", true);

  mainWindow.removeMenu();
  mainWindow.setMinimumSize(800, 600);

  // Fix OSM 403: packaged builds use file:// protocol, so tile requests
  // carry no valid Referer. OSM rejects these with 403.
  mainWindow.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ['https://*.tile.openstreetmap.org/*'] },
    (details, callback) => {
      details.requestHeaders['Referer'] = 'https://github.com/iNavFlight/inav-configurator';
      details.requestHeaders['User-Agent'] = 'INAV-Configurator/9.0 (https://github.com/iNavFlight/inav-configurator)';
      callback({ requestHeaders: details.requestHeaders });
    }
  );

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }
  
  mainWindowState.manage(mainWindow);

  // Open the DevTools.
  if (process.env.NODE_ENV === 'development') {
    mainWindow.on("ready-to-show", () => {
      mainWindow.webContents.openDevTools({mode: process.env.DEV_TOOLS_MODE});
    });
  }
};

app.on('before-quit', async () => {
  await tcp.close();
  await serial.close();
  child_process.stop();
});

app.on('window-all-closed', async () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }  
  console.log("We're closing...");
});

app.whenReady().then(() => {
  
   ipcMain.handle('listSerialDevices', (_event) => {
    return serial.getDevices()
  });

  ipcMain.on('storeGet', (event, key, defaultVale) => {
    event.returnValue = store.get(key, defaultVale);
  });

  ipcMain.on('storeSet', (_event, key, value) => {
    store.set(key, value);
  });
  ipcMain.on('storeDelete', (_event, key) => {
    store.delete(key);
  });

  ipcMain.on('appGetPath', (event, name) => {
    event.returnValue = app.getPath(name);
  });

  ipcMain.on('appGetVersion', (event) => {
    event.returnValue = app.getVersion();
  });

  ipcMain.on('appGetLocale', (event) => {
    event.returnValue = app.getLocale();
  });

  ipcMain.handle('dialog.showOpenDialog', (_event, options) => {
    return dialog.showOpenDialog(options);
  }),

  ipcMain.handle('dialog.showSaveDialog', async (_event, options) => {
    const opts = options || {};
    const LAST_SAVE_DIRECTORY_KEY = 'lastSaveDirectory';

    // Get the last save directory from store
    const lastDirectory = store.get(LAST_SAVE_DIRECTORY_KEY, null);

    // If we have a last directory, combine it with the filename if one was provided
    if (lastDirectory && opts.defaultPath) {
      // If defaultPath is just a filename (no directory), prepend the last directory
      if (!path.dirname(opts.defaultPath) || path.dirname(opts.defaultPath) === '.') {
        opts.defaultPath = path.join(lastDirectory, opts.defaultPath);
      }
    } else if (lastDirectory && !opts.defaultPath) {
      // No filename provided, just use the directory
      opts.defaultPath = lastDirectory;
    }

    // Show the save dialog
    const result = await dialog.showSaveDialog(opts);

    // If user selected a file (didn't cancel), save the directory for next time
    if (result && result.filePath && !result.canceled) {
      // Extract directory from the full file path (path already imported at top)
      const directory = path.dirname(result.filePath);
      store.set(LAST_SAVE_DIRECTORY_KEY, directory);
    }

    return result;
  }),

  ipcMain.on('dialog.alert', (event, message) => {
    event.returnValue = dialog.showMessageBoxSync({ message: message, icon: path.join(__dirname, 'inav_icon_128.png')});
  });

  ipcMain.handle('dialog.confirm', async (_event, message) => {
    const result = await dialog.showMessageBox({ message: message, icon: path.join(__dirname, 'inav_icon_128.png'), buttons: ["Yes", "No"] });
    return result.response === 0;
  });

  ipcMain.handle('tcpConnect', (_event, host, port) => {
    return tcp.connect(host, port, mainWindow);
  });

  ipcMain.handle('tcpSend', (_event, data) => {
    return tcp.send(data);
  });

  ipcMain.on('tcpClose', (_event) => {
    tcp.close();
  });

  ipcMain.handle('serialConnect', (_event, path, options) => {
    return serial.connect(path, options, mainWindow);
  });

  ipcMain.handle('serialSend', (_event, data) => {
    return serial.send(data);
  });

  ipcMain.handle('serialClose', (_event) => {
    return serial.close();
  });

  ipcMain.handle('udpConnect', (_event, ip, port) => {
    return udp.connect(ip, port, mainWindow);
  });

  ipcMain.handle('udpSend', (_event, data) => {
    return udp.send(data);
  });

  ipcMain.on('udpClose', (_event) => {
    udp.close();
  });

  ipcMain.handle('writeFile', (_event, filename, data) => {
    return new Promise(async resolve => {
      try {
        await mkdir(path.dirname(filename), { recursive: true }).catch(() => {});
        await writeFile(filename, data);
        resolve(false)
      } catch (err) {
        resolve(err);
      }
    });
  });

  ipcMain.handle('appendFile', async (_event, filename, data) => {
    try {
      await appendFile(filename, data);
      return false;
    } catch (err) {
      // Re-throwing the error will cause the promise on the renderer side to be rejected.
      throw err;
    }
  });

  ipcMain.handle('readFile', (_event, filename, encoding) => {
    return new Promise(async resolve => {
      try {
        const data = await readFile(filename, {encoding: encoding});
        
        resolve({error: false, data: data});
      } catch (err) {
        resolve({error: err});
      }
    });
  });

  ipcMain.handle('chmod', (_event, pathName, mode) => {
    return new Promise(resolve => {
      chmod(path.join(getSitlBasePath(), pathName), mode, error => {
        if (error) {
          resolve(error.message)
        } else {
          resolve(false)
        }
      });
    });
  });

  ipcMain.handle('rm', (_event, path) => {
    return new Promise(resolve => {
      rm(path, { recursive: true, force: true }, error => {
        if (error) {
          resolve(error.message)
        } else {
          resolve(false)
        }
      });
    });
  });

  ipcMain.handle('getBackupDir', (_event) => {
    const backupDir = path.join(app.getPath('userData'), 'inav-backups');
    if (!existsSync(backupDir)) {
      mkdirSync(backupDir, { recursive: true });
    }
    return backupDir;
  });

  ipcMain.handle('openBackupDir', (_event) => {
    const backupDir = path.join(app.getPath('userData'), 'inav-backups');
    if (!existsSync(backupDir)) {
      mkdirSync(backupDir, { recursive: true });
    }
    shell.openPath(backupDir); // fire-and-forget: xdg-open on Linux never exits
    return backupDir;
  });

  ipcMain.handle('listBackups', async (_event) => {
    const backupDir = path.join(app.getPath('userData'), 'inav-backups');
    if (!existsSync(backupDir)) {
      return [];
    }
    const files = await readdir(backupDir);
    return files.filter(f => f.endsWith('.txt') || f.endsWith('.cli'));
  });

  ipcMain.handle('pathExists', async (_event, filePath) => {
    try {
      await access(filePath);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('ejectDrive', (_event, driveLetter) => {
    return new Promise(resolve => {
      // The renderer only ever supplies a drive letter (A–Z); strip anything else so a
      // command argument can never be injected into the platform eject commands below.
      const letter = String(driveLetter).replaceAll(/[^a-zA-Z]/g, '').charAt(0);
      if (!letter) return resolve('Invalid drive letter');
      if (process.platform === 'win32') {
        const script = `$ns = (New-Object -ComObject Shell.Application).Namespace('${letter}:\\'); if ($ns) { $ns.Self.InvokeVerb('Eject') } else { throw 'Drive ${letter}: not found or already ejected' }`;
        const psPath = path.join(process.env.SYSTEMROOT || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        execFile(psPath, ['-NoProfile', '-Command', script], { timeout: 10000 }, (err) => {
          resolve(err ? err.message : false);
        });
      } else if (process.platform === 'darwin') {
        execFile('/usr/sbin/diskutil', ['eject', letter], { timeout: 10000 }, (err) => {
          resolve(err ? err.message : false);
        });
      } else {
        execFile('/usr/bin/udisksctl', ['unmount', '-b', letter], { timeout: 10000 }, (err) => {
          resolve(err ? err.message : false);
        });
      }
    });
  });

  // Radio SD card of the Modes & Radio Wizard (js/main/radioSd.js): narrow channels instead of the
  // general file ones, the card path is checked here in the main process on every call.
  const voicesDir = app.isPackaged ? path.join(process.resourcesPath, 'radio_voices') : path.join(app.getAppPath(), 'resources', 'radio_voices');
  const radioSd = createRadioSd({
    fs: fsPromises,
    platform: process.platform,
    getBackupRoot: () => path.join(app.getPath('userData'), 'inav-backups'),
    voicesDir,
    env: process.env,
    run: (file, args, options) => new Promise(resolve => {
      const env = options.env ? { ...process.env, ...options.env } : process.env;
      execFile(file, args, { timeout: options.timeout, env, windowsHide: true }, (error, stdout, stderr) => {
        resolve({ error, stdout, stderr });
      });
    }),
  });
  ipcMain.handle('radioSdCandidates', () => radioSd.candidates());
  ipcMain.handle('radioSdVoices', () => radioSd.voices());
  ipcMain.handle('radioSdInspect', (_event, root) => radioSd.inspect(root));
  ipcMain.handle('radioSdModels', (_event, root, options) => radioSd.models(root, options || {}));
  ipcMain.handle('radioSdReadModel', (_event, root, options) => radioSd.readModel(root, options || {}));
  ipcMain.handle('radioSdBackup', (_event, root, options) => radioSd.backup(root, options || {}));
  ipcMain.handle('radioSdWriteModel', (_event, root, options) => radioSd.writeModel(root, options || {}));
  ipcMain.handle('radioSdEject', (_event, root) => radioSd.eject(root));

  // Ethos radios of the Modes & Radio Wizard: the simulator that makes their model file (js/main/ethosSim.js, a child
  // process of its own per run) and the radio's storage folder (js/main/ethosStorage.js). The model file the renderer
  // asks to write is only the one a checked run kept (token); backup and write are one call.
  const ethosSim = createEthosSim({
    fs: fsPromises,
    path,
    cacheRoot: () => path.join(app.getPath('userData'), 'ethos-simulator'),
    fetch: (url) => net.fetch(url),
    JSZip,
    fork,
    execPath: process.execPath,
    childScript: path.join(__dirname, 'ethosSimChild.js'),
    env: process.env,
    platform: process.platform,
  });
  const ethosStorage = createEthosStorage({
    fs: fsPromises,
    platform: process.platform,
    getBackupRoot: () => path.join(app.getPath('userData'), 'inav-backups'),
    voicesDir,
  });
  ipcMain.handle('ethosSimStatus', (_event, target) => ethosSim.status(target));
  ipcMain.handle('ethosSimDownload', (_event, target) => ethosSim.download(target));
  ipcMain.handle('ethosMakeModel', (_event, request) => ethosSim.makeModel(request || {}));
  ipcMain.handle('ethosRadioInspect', (_event, root) => ethosStorage.inspect(root));
  ipcMain.handle('ethosRadioWrite', (_event, root, options) => writeCheckedModel(ethosSim, ethosStorage, root, options));

  ipcMain.on('startChildProcess', (_event, command, args, opts) => {
    child_process.start(path.join(getSitlBasePath(), command), args, opts, mainWindow);
  });

  ipcMain.on('killChildProcess', (_event) => {
    child_process.stop();
  });

  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

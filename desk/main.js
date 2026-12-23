// Bloxio (powered by WSRO) – desktop shell (Electron). Uses arduino-cli for compiling and uploading.
const { app, BrowserWindow, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const isWin = process.platform === 'win32';
const CLI = app.isPackaged
  ? path.join(process.resourcesPath, isWin ? 'arduino-cli.exe' : 'arduino-cli')
  : path.join(__dirname, 'resources', isWin ? 'arduino-cli.exe' : 'arduino-cli-linux');
const ROOT = path.join(app.getPath('userData'), 'arduino');
const CFG = path.join(ROOT, 'arduino-cli.yaml');
const SKETCH = path.join(ROOT, 'sketches', 'bloxio_sketch');
const DOCS = app.isPackaged ? path.join(process.resourcesPath, 'docs') : path.join(__dirname, 'docs');

const BOARD_URLS = [
  'https://espressif.github.io/arduino-esp32/package_esp32_index.json',
  'https://arduino.esp8266.com/stable/package_esp8266com_index.json',
  'https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json'
];
const LIBS = {   // #include name -> Library Manager names
  Servo: ['Servo'], ESP32Servo: ['ESP32Servo'], DHT: ['DHT sensor library', 'Adafruit Unified Sensor'],
  Adafruit_NeoPixel: ['Adafruit NeoPixel'], LiquidCrystal_I2C: ['LiquidCrystal I2C']
};

function writeConfig() {
  fs.mkdirSync(ROOT, { recursive: true });
  const q = p => JSON.stringify(p);
  fs.writeFileSync(CFG, `board_manager:
  additional_urls:
${BOARD_URLS.map(u => '    - ' + u).join('\n')}
directories:
  data: ${q(path.join(ROOT, 'data'))}
  downloads: ${q(path.join(ROOT, 'staging'))}
  user: ${q(path.join(ROOT, 'user'))}
library:
  enable_unsafe_install: false
logging:
  level: warn
updater:
  enable_notification: false
`);
}

let win = null;
const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
const log = t => send('kf:log', t);

function run(args, { stream = true, stdin = false } = {}) {
  return new Promise(resolve => {
    let out = '';
    const p = spawn(CLI, ['--config-file', CFG, ...args], { windowsHide: true });
    const on = d => { const s = d.toString(); out += s; if (stream) log(s); };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('error', e => { out += String(e); resolve({ code: -1, out }); });
    p.on('close', code => resolve({ code, out }));
  });
}
const json = async (args) => { const r = await run([...args, '--format', 'json'], { stream: false }); try { return JSON.parse(r.out); } catch (e) { return null; } };

let indexUpdated = false;
async function ensureCore(platform) {
  const list = await json(['core', 'list']);
  const have = (list?.platforms || list || []).some?.(p => (p.id || p.ID) === platform);
  if (have) return true;
  send('kf:busy', `Installing board support: ${platform} (one-time download, needs internet)…`);
  if (!indexUpdated) { const u = await run(['core', 'update-index']); indexUpdated = u.code === 0; }
  const r = await run(['core', 'install', platform]);
  return r.code === 0;
}
async function ensureLibs(includes) {
  const want = [...new Set(includes.flatMap(i => LIBS[i] || []))];
  if (!want.length) return true;
  const list = await json(['lib', 'list']);
  const have = new Set((list?.installed_libraries || []).map(l => l.library?.name));
  const missing = want.filter(w => !have.has(w));
  if (!missing.length) return true;
  send('kf:busy', `Installing libraries: ${missing.join(', ')}…`);
  const u = await run(['lib', 'update-index']);
  for (const m of missing) { const r = await run(['lib', 'install', m]); if (r.code !== 0) return false; }
  return true;
}

let monitor = null, pickCb = null, bleCb = null;
ipcMain.on('kf:pickedBle', (e, id) => { if (bleCb) { bleCb(id || ''); bleCb = null; } });
ipcMain.on('kf:pickedPort', (e, id) => { if (pickCb) { pickCb(id || ''); pickCb = null; } });
function stopMonitor() { if (monitor) { try { monitor.kill(); } catch (e) { } monitor = null; send('kf:monitor', { state: 'closed' }); } }

ipcMain.handle('kf:info', async () => ({ version: app.getVersion(), platform: process.platform }));
ipcMain.handle('kf:setupStatus', async () => {
  const list = await json(['core', 'list']);
  const ids = (list?.platforms || []).map(p => p.id);
  return { avr: ids.includes('arduino:avr'), cores: ids };
});
ipcMain.handle('kf:setup', async () => {
  const ok = await ensureCore('arduino:avr');
  const libs = await ensureLibs(['Servo', 'DHT', 'Adafruit_NeoPixel', 'LiquidCrystal_I2C']);
  send('kf:busy', ''); return ok && libs;
});
ipcMain.handle('kf:ports', async () => {
  const d = await json(['board', 'list']);
  const ports = (d?.detected_ports || d || []).filter?.(p => p.port) || [];
  return ports.map(p => ({ address: p.port.address, label: p.port.label || p.port.address, protocol: p.port.protocol_label || p.port.protocol,
    board: (p.matching_boards || [])[0]?.name || '', usb: !!(p.port.properties && (p.port.properties.vid || p.port.properties.pid)) }))
    .filter(p => p.protocol !== 'Network Port' || p.board);
});
ipcMain.handle('kf:build', async (e, { code, fqbn, port, includes, upload }) => {
  stopMonitor();
  fs.mkdirSync(SKETCH, { recursive: true });
  fs.writeFileSync(path.join(SKETCH, 'bloxio_sketch.ino'), code);
  const platform = fqbn.split(':').slice(0, 2).join(':');
  if (!await ensureCore(platform)) { send('kf:busy', ''); return { ok: false, msg: 'Could not install board support. Check the internet connection and try again.' }; }
  if (!await ensureLibs(includes || [])) { send('kf:busy', ''); return { ok: false, msg: 'Could not install a library. Check the internet connection and try again.' }; }
  send('kf:busy', upload ? `Compiling and uploading to ${port}…` : 'Checking (compiling) your code…');
  const args = ['compile', '--fqbn', fqbn, ...(upload ? ['--upload', '-p', port] : []), SKETCH];
  let r = await run(args);
  // Arduino Nano clones: try the other bootloader automatically
  if (upload && r.code !== 0 && /nano/.test(fqbn) && /not in sync|programmer is not responding|timeout/i.test(r.out)) {
    const alt = fqbn.includes('atmega328old') ? 'arduino:avr:nano' : 'arduino:avr:nano:cpu=atmega328old';
    log('\n— Trying the other Nano bootloader (' + alt + ') —\n');
    r = await run(['compile', '--fqbn', alt, '--upload', '-p', port, SKETCH]);
    if (r.code === 0) send('kf:nanoAlt', alt);
  }
  send('kf:busy', '');
  const size = (r.out.match(/Sketch uses ([\d,]+) bytes \((\d+)%\)/) || []).slice(1);
  return { ok: r.code === 0, size, msg: r.code === 0 ? (upload ? 'Upload complete! ✔' : 'Code compiled with no errors ✔') : friendly(r.out) };
});
function friendly(out) {
  if (/not in sync|programmer is not responding/i.test(out)) return 'The board did not answer. Check the USB cable and port, remove the Bluetooth module (HC-05) and try again.';
  if (/Access is denied|Permission denied|busy/i.test(out)) return 'The port is busy. Close the Serial Monitor or any other program (Arduino IDE) using the board.';
  if (/No such file|No such device|could not open port/i.test(out)) return 'Port not found. Plug in the board, click ↻ and pick the port again.';
  if (/error:/i.test(out)) return 'The code has an error – see the log below.';
  return 'Upload failed – see the log below.';
}
ipcMain.handle('kf:monitorStart', async (e, { port, baud }) => {
  stopMonitor();
  monitor = spawn(CLI, ['--config-file', CFG, 'monitor', '-p', port, '--config', 'baudrate=' + baud, '--quiet'], { windowsHide: true });
  monitor.stdout.on('data', d => send('kf:monitor', { data: d.toString() }));
  monitor.stderr.on('data', d => send('kf:monitor', { data: d.toString() }));
  monitor.on('close', () => { monitor = null; send('kf:monitor', { state: 'closed' }); });
  send('kf:monitor', { state: 'open' }); return true;
});
ipcMain.handle('kf:monitorSend', async (e, text) => { if (monitor) monitor.stdin.write(text); return !!monitor; });
ipcMain.handle('kf:monitorStop', async () => { stopMonitor(); return true; });
ipcMain.handle('kf:docs', async () => { try { return fs.readdirSync(DOCS); } catch (e) { return []; } });
ipcMain.handle('kf:openDoc', async (e, name) => {
  const f = path.join(DOCS, path.basename(name)); if (!fs.existsSync(f)) return false;
  if (!f.endsWith('.pdf')) { shell.openPath(f); return true; }
  const w = new BrowserWindow({ width: 1100, height: 900, title: name.replace(/_/g, ' ').replace('.pdf', '') + ' – Bloxio', icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { plugins: true, contextIsolation: true, sandbox: true } });
  w.setMenuBarVisibility(false); w.loadURL('file://' + f.replace(/\\/g, '/')); return true;
});
ipcMain.handle('kf:openExternal', async (e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 880, minWidth: 900, minHeight: 600, title: 'Bloxio – Visual Coding & Robotics Studio', backgroundColor: '#ffffff', show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  const ses = win.webContents.session;
  ses.setPermissionCheckHandler((wc, perm) => true);
  ses.setDevicePermissionHandler(d => d.deviceType === 'serial');
  ses.on('select-serial-port', (event, list, wc, cb) => {
    event.preventDefault(); pickCb = cb;
    send('kf:pickPort', list.map(p => ({ id: p.portId, name: p.displayName || p.portName, port: p.portName })));
  });
  win.webContents.on('select-bluetooth-device', (event, list, cb) => {
    event.preventDefault(); bleCb = cb;
    send('kf:pickBle', list.map(d => ({ id: d.deviceId, name: d.deviceName || '' })));
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url); } });
  win.on('closed', () => { stopMonitor(); win = null; });
}

Menu.setApplicationMenu(Menu.buildFromTemplate([
  { label: 'File', submenu: [{ role: 'reload', label: 'Reload' }, { type: 'separator' }, { role: 'quit', label: 'Exit' }] },
  { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
  { label: 'Help', submenu: [{ label: 'Arduino CH340 driver help', click: () => shell.openExternal('https://www.wch-ic.com/downloads/CH341SER_EXE.html') },
    { label: 'About Bloxio – powered by WSRO', click: () => shell.openExternal('https://www.wsro.in') },
    { label: 'Send feedback (labs.wsroindia@gmail.com)', click: () => shell.openExternal('mailto:labs.wsroindia@gmail.com') }] }
]));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => { writeConfig(); createWindow(); });
  app.on('window-all-closed', () => app.quit());
}

// ---- automated self-test (only when KF_TEST=1) ----
if (process.env.KF_TEST) app.whenReady().then(() => setTimeout(async () => {
  const r = await win.webContents.executeJavaScript(`(async () => { const out = {};
    out.desktop = document.body.classList.contains('desktop');
    out.ports = await kfDesktop.ports(); out.setup = await kfDesktop.setupStatus(); out.docs = await kfDesktop.docs(); out.title = document.title;
    $('.modal-bg')?.remove(); $('#home').hidden = true;
    loadProject(kitProject(KIT_PROJECTS[0], 'blocks'));
    await new Promise(r => setTimeout(r, 300));
    out.code = APP.code.slice(0, 60);
    out.build = await kfDesktop.build({ code: APP.code, fqbn: 'arduino:avr:nano', port: '', includes: [], upload: false });
    return out; })()`);
  console.log('SELFTEST', JSON.stringify(r, null, 1).slice(0, 1500));
  const img = await win.webContents.capturePage(); fs.writeFileSync('/tmp/desk.png', img.toPNG());
  app.quit();
}, 6500));

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const os = require('os');

let serverStarted = false; // Флаг, чтобы не запустить сервер дважды

function createWindow () {
  const win = new BrowserWindow({
    width: 1020,
    height: 720,
    webPreferences: {
      nodeIntegration: true, 
      contextIsolation: false
    }
  });

  win.loadFile('index.html');
  // Откроем инструменты разработчика, чтобы видеть консоль и логи
  // DevTools открываются только в режиме разработки (запуск из репозитория).
  // В собранном (packaged) приложении они не открываются, чтобы не мешать игре.
  // Принудительно включить можно переменной окружения SG_DEVTOOLS=1.
  if (process.env.SG_DEVTOOLS === '1' || !app.isPackaged) win.webContents.openDevTools();
}

// Слушаем сигнал "start-server" от интерфейса игры.
// Конфиг (пароль и лимит игроков) сохраняется в global.__serverConfig —
// сервер читает его при каждом подключении, поэтому менять пароль/лимит
// можно и на уже запущенном сервере (действует для новых подключений).
ipcMain.on('start-server', (event, config) => {
  try {
    const cfg = config || {};
    const maxPlayers = parseInt(cfg.maxPlayers, 10);
    global.__serverConfig = {
      password: (typeof cfg.password === 'string') ? cfg.password : '',
      maxPlayers: (maxPlayers >= 1 && maxPlayers <= 64) ? maxPlayers : 8
    };
    if (!serverStarted) {
      require('./server.js'); // Запускаем наш серверный код
      serverStarted = true;
      console.log('Основной процесс: Сервер запущен!');
    }
    event.reply('server-ready', { ok: true, alreadyRunning: serverStarted });
  } catch (e) {
    event.reply('server-ready', { ok: false, message: String((e && e.message) || e) });
  }
});

// Список IP-адресов хоста с классификацией:
// loopback — этот компьютер; lan — локальная сеть (роутер);
// vpn — Hamachi (25.x.x.x) / Radmin VPN (26.x.x.x); other — прочие сети (ZeroTier и т.п.)
ipcMain.handle('get-network-ips', () => {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4') continue;
      const parts = a.address.split('.').map(Number);
      let kind = 'other';
      if (a.internal || parts[0] === 127) kind = 'loopback';
      else if (parts[0] === 25 || parts[0] === 26) kind = 'vpn';
      else if (parts[0] === 10 || parts[0] === 192 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)) kind = 'lan';
      if (kind !== 'loopback' || !out.some(e => e.kind === 'loopback')) {
        out.push({ name, ip: a.address, kind });
      }
    }
  }
  return out;
});

app.whenReady().then(() => {
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

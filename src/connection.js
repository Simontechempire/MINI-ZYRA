// ============================================================
// 💀 MINI-ZYRA - Connection - KNIGHT XMD + SIMON MD ENGINE
// BY FACELESS - YOUR METHOD - FIXED SO IT CAN LINK
// USERS: 1000 PEOPLE CAN LINK - NO SLOT LIMIT
// PAIR: PAIR CODE ONLY - NO QR
// ============================================================

const { 
  default: makeWASocket, 
  useMultiFileAuthState, 
  DisconnectReason, 
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  Browsers 
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs-extra');
const path = require('path');
const config = require('../config')
const { handleMessage } = require('./handler');

const activeSockets = {};
const sessionsDir = path.join(__dirname, '..', 'sessions');
fs.ensureDirSync(sessionsDir);

if (!global.db) global.db = { users: {}, groups: {}, settings: {}, warnings: {}, anti: {}, banned: [] };
if (!global.db.banned) global.db.banned = [];
if (!global.db.warnings) global.db.warnings = {};
if (!global.db.anti) global.db.anti = {};
if (!global.db.settings) global.db.settings = {};
if (!global.botStart) global.botStart = Date.now();

function getSessionSettingsPath(clean) {
  return path.join(sessionsDir, clean, 'settings.json');
}

function loadSessionSettings(clean) {
  try {
    const file = getSessionSettingsPath(clean);
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      data.owner = clean;
      if (!data.prefix) data.prefix = config.prefix || '.';
      if (!data.mode) data.mode = config.mode || 'public';
      if (!data.language) data.language = config.language || 'en';
      if (!data.botName) data.botName = config.botName || 'MINI-ZYRA';
      return data;
    }
  } catch {}
  const fresh = {
    owner: clean,
    prefix: config.prefix || '.',
    mode: config.mode || 'public',
    language: config.language || 'en',
    botName: config.botName || 'MINI-ZYRA',
    creatorNumber: clean,
    creatorName: config.creatorName || 'FACELESS',
    createdAt: new Date().toISOString()
  };
  try { fs.writeFileSync(getSessionSettingsPath(clean), JSON.stringify(fresh, null, 2)); } catch {}
  return fresh;
}

function saveSessionSettings(clean, settings) {
  try {
    settings.owner = clean;
    settings.updatedAt = new Date().toISOString();
    fs.writeFileSync(getSessionSettingsPath(clean), JSON.stringify(settings, null, 2));
  } catch {}
}

global.getSessionSettings = loadSessionSettings;
global.saveSessionSettings = saveSessionSettings;

const pairingLocks = {};

function getLock(clean) {
  if (!pairingLocks[clean]) pairingLocks[clean] = { inProgress: false, lastCode: null, lastTime: 0 };
  return pairingLocks[clean];
}

async function startBot(number) {
  const clean = String(number).replace(/[^0-9]/g, '');
  const lock = getLock(clean);

  // FIXED: Don't kill socket on refresh if still pairing
  if (activeSockets[clean]) {
    const old = activeSockets[clean];
    if (old.user) {
      return { success: true, message: 'Already connected', code: null, alreadyConnected: true };
    }
    if (lock.lastCode && Date.now() - lock.lastTime < 15000) {
      return { success: true, code: lock.lastCode, message: 'Use this same code, no refresh' };
    }
    if (old.ws && old.ws.readyState !== 3) {
      if (lock.inProgress) return { success: false, message: 'Code already generating, wait 5 sec and refresh' };
      return { success: false, message: 'Code expired, wait 5 sec and try again - do not spam refresh' };
    }
    try { old.end(); } catch {}
    delete activeSockets[clean];
    lock.lastCode = null;
    lock.lastTime = 0;
    lock.inProgress = false;
  }

  if (lock.inProgress) {
    return { success: false, message: 'Code already generating, wait 5 sec and refresh' };
  }

  const sessionPath = path.join(sessionsDir, clean);
  await fs.ensureDir(sessionPath);
  const sessionSettings = loadSessionSettings(clean);
  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

  // FIXED 405: Don't use stale [2,3000,0]. fetchLatestBaileysVersion never throws,
  // it returns old version with isLatest:false. Must check isLatest + try WaWeb first.
  let version;
  for (const fetchIt of [fetchLatestWaWebVersion, fetchLatestBaileysVersion]) {
    try {
      const r = await fetchIt();
      if (r && r.isLatest) { version = r.version; break; }
    } catch {}
  }
  // If both failed, version stays undefined - Baileys uses its own bundled default.
  // Never fallback to [2,3000,0] / [2,3000,1013] - that is what causes 405.

  const sock = makeWASocket({
    // FIXED 405: Only pass version if we got a fresh one
    ...(version ? { version } : {}),
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    // FIXED 405: Safari = rejected, MacOS Chrome = accepted
    browser: Browsers.macOS('Chrome'),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
    },
    markOnlineOnConnect: true,
    syncFullHistory: false,
    connectTimeoutMs: config.connectTimeoutMs || 60000,
    keepAliveIntervalMs: config.keepAliveIntervalMs || 10000,
    retryRequestDelayMs: config.retryRequestDelayMs || 2000
  });

  activeSockets[clean] = sock;
  sock.pairingCode = null;
  sock.sessionOwner = clean;
  sock.sessionSettings = sessionSettings;
  sock.sessionNumber = clean;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect } = u;
    if (connection === 'open') {
      await sock.sendPresenceUpdate('available').catch(()=>{});
      if (sock.presenceInterval) clearInterval(sock.presenceInterval);
      sock.presenceInterval = setInterval(() => { sock.sendPresenceUpdate('available').catch(()=>{}); }, 30000);
      console.log(`✅ MINI-ZYRA ONLINE: ${clean} | Owner: ${clean} | Prefix: ${sessionSettings.prefix} | Mode: ${sessionSettings.mode}`);
      sock.pairingCode = null;
      lock.lastCode = null;
      lock.inProgress = false;
      try {
        const pfpUrl = config.botPfp || config.pfp || config.menuImage;
        if (pfpUrl && pfpUrl.startsWith('http')) {
          await sock.updateProfilePicture(sock.user.id, { url: pfpUrl }).catch(() => {});
        }
        const statusText = config.botStatus || config.statusText || `💀 MINI-ZYRA | BY ${config.creatorName || 'FACELESS'} | Prefix ${sessionSettings.prefix} | Type ${sessionSettings.prefix}menu`;
        await sock.updateProfileStatus(statusText).catch(() => {});
      } catch {}
    }
    if (connection === 'close') {
      if (sock.presenceInterval) clearInterval(sock.presenceInterval);
      delete activeSockets[clean];
      lock.lastCode = null;
      lock.lastTime = 0;
      lock.inProgress = false;
      sock.pairingCode = null;
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log(`[MINI-ZYRA ${clean}] Closed:`, code);
      // FIXED: Don't auto-reconnect while pairing - causes 405 loop
      if (!state.creds.registered) {
        console.log(`[MINI-ZYRA ${clean}] Pairing socket closed, NOT auto-reconnecting - get new code`);
        return;
      }
      // FIXED: Only delete on real logout 401, NOT 440/405
      if (code === DisconnectReason.loggedOut || code === 401) {
        await fs.remove(sessionPath).catch(() => {});
        console.log(`[MINI-ZYRA ${clean}] Logged out - session cleared, get new code`);
      } else if (code !== DisconnectReason.loggedOut) {
        console.log(`Reconnecting ${clean} in 10s...`);
        setTimeout(() => startBot(clean).catch(() => {}), 10000);
      }
    }
  });

  sock.ev.on('messages.upsert', async (up) => {
    try {
      const liveSettings = loadSessionSettings(clean);
      sock.sessionSettings = liveSettings;
      if (config.autoViewStatus || global.db.settings?.autoView) {
        for (const m of up.messages) {
          if (m.key.remoteJid === 'status@broadcast') {
            try {
              await sock.readMessages([m.key]);
              if (global.db.settings?.autoLikeStatus || config.autoLikeStatus) {
                await sock.sendMessage('status@broadcast', { react: { text: '❤️', key: m.key } }).catch(() => {});
              }
            } catch {}
          }
        }
      }
      await handleMessage(sock, up, clean, liveSettings);
    } catch (e) { console.log('[UP ERROR]', e.message); }
  });

  sock.ev.on('messages.update', async (updates) => {
    try {
      for (const u of updates) {
        if (u.update?.message === null && global.db.anti?.[u.key.remoteJid]?.antidelete) {
          console.log(`[ANTI-DELETE] Deleted in ${u.key.remoteJid}`);
        }
      }
    } catch {}
  });

  if (!state.creds.registered) {
    if (lock.lastCode && Date.now() - lock.lastTime < 15000) {
      sock.pairingCode = lock.lastCode;
      return { success: true, code: lock.lastCode, message: 'Use this same code, no refresh' };
    }
    if (lock.inProgress) {
      return { success: false, message: 'Code already generating, wait 5 sec and refresh' };
    }
    lock.inProgress = true;
    try {
      // FIXED: Wait until socket ready, not fixed 2 sec
      for (let i = 0; i < 20; i++) {
        if (sock.ws && sock.ws.readyState === 1) break;
        await new Promise(r => setTimeout(r, 500));
      }
      await new Promise(r => setTimeout(r, 1000));
      const code = await sock.requestPairingCode(clean);
      sock.pairingCode = code;
      lock.lastCode = code;
      lock.lastTime = Date.now();
      console.log(`[PAIR] ${clean} => ${code}`);
      return { success: true, code, message: 'Enter this code in WhatsApp > Linked Devices > Link with code' };
    } catch (e) {
      console.log('Pair error', e.message);
      delete activeSockets[clean];
      lock.lastCode = null;
      return { success: false, message: 'Pair failed, try again: ' + e.message };
    } finally {
      lock.inProgress = false;
    }
  }

  return { success: true, message: 'Bot connected / waiting', code: null };
}

module.exports = { startBot, activeSockets, loadSessionSettings, saveSessionSettings };

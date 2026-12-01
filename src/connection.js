// KNIGHT XMD - Connection - Fixed with SIMON MD Engine + ANTI WIRED
// FIXED LINKING: No kill on refresh, wait for ready, no expired code, no delete on 440/405
const { 
  default: makeWASocket, 
  useMultiFileAuthState, 
  DisconnectReason, 
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers 
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs-extra');
const path = require('path');
const config = require('../config');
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
      return data;
    }
  } catch {}
  const fresh = {
    owner: clean,
    prefix: config.prefix || '.',
    mode: config.mode || 'public',
    language: config.language || 'en',
    botName: config.botName || 'Knight XMD',
    creatorNumber: clean
  };
  try { fs.writeFileSync(getSessionSettingsPath(clean), JSON.stringify(fresh, null, 2)); } catch {}
  return fresh;
}

function saveSessionSettings(clean, settings) {
  try {
    settings.owner = clean;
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

  // FIX 1: Don't kill socket on refresh if still pairing
  if (activeSockets[clean]) {
    const old = activeSockets[clean];
    if (old.user) {
      return { success: true, message: 'Already connected', code: null, alreadyConnected: true };
    }
    // Still pairing - return fresh code if we have one, don't kill
    if (lock.lastCode && Date.now() - lock.lastTime < 15000) {
      return { success: true, code: lock.lastCode, message: 'Use this same code, no refresh' };
    }
    // Socket still alive? Don't kill, just wait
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

  let version = [2, 3000, 1013];
  try {
    const v = await fetchLatestBaileysVersion();
    version = v.version;
  } catch {}

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    // FIX 2: Safari = 405, Chrome = works
    browser: Browsers.ubuntu('Chrome'),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
    },
    markOnlineOnConnect: config.autoOnline || false,
    syncFullHistory: false,
    connectTimeoutMs: 60000,
    keepAliveIntervalMs: 10000,
    retryRequestDelayMs: 2000
  });

  activeSockets[clean] = sock;
  sock.pairingCode = null;
  sock.sessionOwner = clean;
  sock.sessionSettings = sessionSettings;
  sock.sessionNumber = clean;

  try { vv.attachEngine(sock); } catch (e) { console.log('[VV ATTACH]', e.message); }

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect } = u;
    if (connection === 'open') {
      console.log(`✅ Knight XMD ONLINE: ${clean} | Owner: ${clean} | Prefix: ${sessionSettings.prefix}`);
      sock.pairingCode = null;
      lock.lastCode = null;
      lock.inProgress = false;
      try {
        if (config.pfp && config.pfp.startsWith('http')) {
          await sock.updateProfilePicture(sock.user.id, { url: config.pfp }).catch(() => {});
        }
        await sock.updateProfileStatus(`⚔️ Knight XMD | By ${config.creatorName} | Prefix ${sessionSettings.prefix} | Type ${sessionSettings.prefix}menu`).catch(() => {});
      } catch {}
    }
    if (connection === 'close') {
      delete activeSockets[clean];
      lock.lastCode = null;
      lock.lastTime = 0;
      lock.inProgress = false;
      sock.pairingCode = null;
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log(`[KNIGHT ${clean}] Closed:`, code);
      // FIX 3: Don't auto-reconnect while pairing - this caused 405 loop + Connection Closed
      if (!state.creds.registered) {
        console.log(`[KNIGHT ${clean}] Pairing socket closed, NOT auto-reconnecting - get new code`);
        return;
      }
      // Only for already-connected bots
      if (code === DisconnectReason.loggedOut || code === 401) {
        await fs.remove(sessionPath).catch(() => {});
        console.log(`[KNIGHT ${clean}] Logged out - session cleared, get new code`);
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
              if (global.db.settings?.autoLikeStatus) {
                await sock.sendMessage('status@broadcast', { react: { text: '❤️', key: m.key } }).catch(() => {});
              }
            } catch {}
          }
        }
      }
      for (const m of up.messages) {
        try {
          if (!m?.message) continue;
          const from = m.key.remoteJid;
          if (!from?.endsWith('@g.us')) continue;
          const blocked = await gcStatus.handleGroupStatus(sock, m, from);
          if (blocked) {
            up.messages = up.messages.filter(x => x.key.id !== m.key.id);
          }
        } catch (e) { console.log('[GCSTATUS UPSERT]', e.message); }
      }
      for (const m of up.messages) {
        try {
          if (!m.message) continue;
          const from = m.key.remoteJid;
          if (!from?.endsWith('@g.us')) continue;
          const type = Object.keys(m.message)[0] || '';
          const body = m.message?.conversation || m.message?.extendedTextMessage?.text || m.message?.imageMessage?.caption || m.message?.videoMessage?.caption || m.message?.documentMessage?.caption || '';
          await anti.cacheMessage(sock, from, m, body, type);
          const blocked = await anti.handleAnti(sock, m, { from, body, type });
          if (blocked) {
            up.messages = up.messages.filter(x => x.key.id !== m.key.id);
          }
        } catch (e) { console.log('[ANTI UPSERT]', e.message); }
      }
      if (up.messages.length) await handleMessage(sock, up, clean, liveSettings);
    } catch (e) { console.log('[UP ERROR]', e.message); }
  });

  sock.ev.on('messages.update', async (updates) => {
    try {
      for (const u of updates) {
        if (u.update?.message === null) {
          await anti.handleDelete(sock, u);
        }
      }
    } catch (e) { console.log('[ANTI DELETE]', e.message); }
  });

  sock.ev.on('group-participants.update', async (update) => {
    try {
      await anti.handleParticipantUpdate(sock, update);
    } catch (e) { console.log('[ANTI JOIN]', e.message); }
  });

  if (state.creds.registered) {
    return { success: true, message: 'Bot connected / waiting', code: null };
  }

  // Need pairing code
  lock.inProgress = true;
  try {
    // FIX: Wait until socket ready, not fixed 2 sec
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

module.exports = { startBot, activeSockets, loadSessionSettings, saveSessionSettings };

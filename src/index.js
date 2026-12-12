// Kitchen bot: a WhatsApp linked device (Baileys) that only listens in one group
// and keeps the shopping list in the Google Sheet.
//
//   npm start          run the bot (shows a QR code the first time)
//   npm run pair       link with an 8-character pairing code instead of a QR
//                      (exits by itself a few seconds after linking)
//
// Exit codes, used by termux/supervise.sh to decide whether to restart:
//   2 = settings missing, 3 = logged out by WhatsApp (both need a person),
//   anything else = restart.

import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import makeWASocket, {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  downloadMediaMessage,
  isJidGroup,
  Browsers,
} from 'baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { KitchenBot } from './commands.js';
import { SheetStore } from './sheet.js';
import { makeVision } from './vision/index.js';
import { makeText } from './ai.js';
import { nudgeDue, parseNudge } from './nudge.js';
import { fillTesco } from './tesco/fill.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const env = process.env;
const GROUP_NAME = env.GROUP_NAME || 'Kitchen';
const AUTH_DIR = env.AUTH_DIR || './auth';
const PAIR = process.argv.includes('--pair');
const logger = pino({ level: env.LOG_LEVEL || 'warn' });
const log = (...a) => console.log(new Date().toISOString(), ...a);
const EXIT_SETTINGS = 2;
const EXIT_LOGGED_OUT = 3;

for (const k of ['SHEET_ID', 'GOOGLE_APPLICATION_CREDENTIALS']) {
  if (!env[k]) {
    console.error(`Missing ${k} in .env (see .env.example)`);
    process.exit(EXIT_SETTINGS);
  }
}

const store = new SheetStore({ spreadsheetId: env.SHEET_ID, keyFile: env.GOOGLE_APPLICATION_CREDENTIALS });
const vision = makeVision(env);
const ai = makeText(env);
// TESCO=phone: "shop" makes Basil fill the Tesco trolley in Chrome on this phone.
const tesco = (env.TESCO || '').toLowerCase() === 'phone'
  ? { fill: (list, prefs) => fillTesco({ list, ...prefs, ai, port: Number(env.CHROME_DEBUG_PORT) || 9222, log }) }
  : null;
async function announce(text) {
  if (!groupJid || !currentSock?.user) return log('Could not post to the group (not connected):', text);
  await currentSock.sendMessage(groupJid, { text });
}
const bot = new KitchenBot({ store, vision, ai, tesco, announce, shopperName: env.SHOPPER_NAME || 'Rich', log });
log(tesco ? '"shop" fills the Tesco basket in Chrome on this phone.' : '"shop" asks Rich to get Claude to fill the basket (TESCO=phone to do it here).');
log(ai ? `Plain English on (${ai.model}).` : 'Plain English off: fixed commands only.');

const title = await store.init();
log(`Sheet OK: "${title}" (Next Shop and History tabs ready)`);

let groupJid = env.KITCHEN_GROUP_JID || null;
const sent = new Map(); // recent outgoing messages, for WhatsApp's retry requests
let pairingRequested = false;
let retries = 0;
let currentSock = null;

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false, // don't look "online" all day
    syncFullHistory: false,
    shouldIgnoreJid: (jid) => !isJidGroup(jid), // never even process private chats
    getMessage: async (key) => sent.get(key.id),
  });

  currentSock = sock;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && !state.creds.registered) {
      if (PAIR) {
        if (!pairingRequested) {
          pairingRequested = true;
          const number = (env.BOT_NUMBER || '').replace(/\D/g, '');
          if (!number) {
            console.error('Set BOT_NUMBER in .env (e.g. 447700900123) to use a pairing code.');
            process.exit(EXIT_SETTINGS);
          }
          const code = await sock.requestPairingCode(number);
          log(`Pairing code: ${code.match(/.{1,4}/g).join('-')}`);
          log('On the bot phone: WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead.');
        }
      } else {
        log('Scan this with the bot phone: WhatsApp > Settings > Linked devices > Link a device');
        qrcode.generate(qr, { small: true });
      }
    }

    if (connection === 'open') {
      retries = 0;
      log('Connected to WhatsApp.');
      try {
        const groups = await sock.groupFetchAllParticipating();
        const match = Object.values(groups).find((g) => g.subject?.trim().toLowerCase() === GROUP_NAME.toLowerCase());
        if (env.KITCHEN_GROUP_JID) groupJid = env.KITCHEN_GROUP_JID;
        else if (match) groupJid = match.id;
        if (groupJid) log(`Listening only in "${GROUP_NAME}" (${groupJid}).`);
        else {
          const names = Object.values(groups).map((g) => `"${g.subject}"`).join(', ') || 'none';
          log(`Not in a group called "${GROUP_NAME}" yet. Groups I'm in: ${names}. Add the bot to the right group, or set GROUP_NAME in .env (kb settings), then restart.`);
        }
      } catch (err) {
        log('Could not list groups:', err.message);
      }
      if (PAIR) {
        // Give WhatsApp a few seconds to finish saving the login, then hand over.
        log('Linked. Finishing up...');
        setTimeout(() => process.exit(0), 10_000);
      }
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        log(`Logged out by WhatsApp. Link it again (on the phone: kb pair).`);
        process.exit(EXIT_LOGGED_OUT);
      }
      const delay = Math.min(60_000, 2_000 * 2 ** retries++);
      log(`Connection closed (${code ?? 'unknown'}). Reconnecting in ${delay / 1000}s.`);
      setTimeout(() => start().catch((e) => log('Restart failed:', e.message)), delay);
    }
  });

  // A group renamed to "Kitchen" after start-up.
  sock.ev.on('groups.update', (updates) => {
    for (const u of updates) {
      if (!env.KITCHEN_GROUP_JID && u.subject && u.subject.trim().toLowerCase() === GROUP_NAME.toLowerCase()) {
        groupJid = u.id;
        log(`Now listening in "${GROUP_NAME}" (${groupJid}).`);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
        await handle(sock, msg);
        if (groupJid && msg.key.remoteJid === groupJid) markBusy();
      } catch (err) {
        log('Error handling message:', err.stack || err.message);
        await reply(sock, msg, 'Sorry, something went wrong on my side. Try again in a minute.').catch(() => {});
      }
    }
  });
}

/** Unwrap disappearing-message and view-once wrappers. */
function content(msg) {
  let m = msg.message;
  for (let i = 0; i < 3 && m; i++) {
    const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.documentWithCaptionMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

async function handle(sock, msg) {
  if (!groupJid || msg.key.remoteJid !== groupJid || msg.key.fromMe) return; // only the Kitchen group
  const m = content(msg);
  if (!m) return;
  const sender = msg.pushName || 'Someone';

  if (m.imageMessage) {
    await sock.sendPresenceUpdate('composing', groupJid).catch(() => {});
    const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    const text = await bot.handleImage(buffer, m.imageMessage.mimetype || 'image/jpeg', m.imageMessage.caption || '', sender);
    if (text) await reply(sock, msg, text);
    return;
  }

  const text = m.conversation || m.extendedTextMessage?.text;
  if (!text) return;
  // A WhatsApp "reply" to one of Basil's messages counts as talking to Basil.
  const quoted = m.extendedTextMessage?.contextInfo?.participant;
  const toBasil = Boolean(quoted && isMe(sock, quoted));
  const out = await bot.handleText(text, sender, { toBasil });
  if (out) await reply(sock, msg, out);
}

/** True if a JID (phone-number or LID form, with or without a device suffix) is the bot's own. */
function isMe(sock, jid) {
  const user = (j) => String(j || '').split('@')[0].split(':')[0];
  const who = user(jid);
  return Boolean(who) && [sock.user?.id, sock.user?.lid].some((j) => j && user(j) === who);
}

/**
 * Tell the phone's auto-update when it's safe to restart: not while people are
 * chatting in the group, nor while a photo is waiting for "yes".
 */
const BUSY_FILE = new URL('../run/busy-until', import.meta.url);
function markBusy() {
  try {
    let until = Date.now() + 15 * 60 * 1000;
    if (bot.pendingActive()) until = Math.max(until, bot.pending.at + 3 * 60 * 60 * 1000);
    if (bot.tescoRun) until = Math.max(until, Date.now() + 45 * 60 * 1000); // don't restart mid-shop
    mkdirSync(new URL('../run/', import.meta.url), { recursive: true });
    writeFileSync(BUSY_FILE, String(until));
  } catch {}
}

async function reply(sock, msg, text) {
  const res = await sock.sendMessage(groupJid, { text }, { quoted: msg });
  if (res?.key?.id) {
    sent.set(res.key.id, res.message);
    if (sent.size > 200) sent.delete(sent.keys().next().value);
  }
}

// ---- Sunday nudge -----------------------------------------------------------
// NUDGE=sun 10:00 (default), NUDGE=off to stop it. The last one sent is kept in
// run/nudge-last so a restart doesn't send it twice.
const NUDGE = parseNudge(env.NUDGE);
const NUDGE_FILE = new URL('../run/nudge-last', import.meta.url);
async function maybeNudge() {
  if (!NUDGE || !groupJid || !currentSock?.user || PAIR) return;
  let last = '';
  try { last = readFileSync(NUDGE_FILE, 'utf8').trim(); } catch {}
  const due = nudgeDue(NUDGE, new Date(), last);
  if (!due) return;
  try {
    mkdirSync(new URL('../run/', import.meta.url), { recursive: true });
    writeFileSync(NUDGE_FILE, due);
    const text = await bot.nudge();
    await currentSock.sendMessage(groupJid, { text });
    log('Sent the weekly nudge.');
  } catch (err) {
    log('Weekly nudge failed:', err.message);
  }
}
if (NUDGE) setInterval(() => maybeNudge().catch(() => {}), 60_000);

process.on('unhandledRejection', (e) => log('Unhandled:', e?.stack || e));
start();

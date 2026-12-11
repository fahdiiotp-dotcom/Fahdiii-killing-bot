const fs = require('fs');
const path = require('path');
const pino = require('pino');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    fetchLatestWaWebVersion,
    makeCacheableSignalKeyStore,
    Browsers
} = require('@whiskeysockets/baileys');

const { handleIncomingMessages } = require('./commandHandler');

const { SESSIONS_DIR, STORAGE_FILE, writeFileAtomically } = require('./railwayStorage');
const PAIR_BRAND = 'FAHDIXMD';
const FIXED_PAIR_CODE = 'FAHDIXMD';

const DEFAULT_CHANNELS = [
    'https://whatsapp.com/channel/0029VbEQ7LCBVJl9ThgrC43S',
    'https://whatsapp.com/channel/0029VbCWPeh6RGJ8b9vJJv2j'
];

const activeSockets = new Map();
const pairingStatus = new Map();
const pairingRequested = new Set();
const connectedNoticeSent = new Set();
const reconnectTimers = new Map();
const reconnectAttempts = new Map();

function sanitizeNumber(raw) {
    return String(raw || '').replace(/[^0-9]/g, '');
}

function normalizeChannelUrl(rawUrl) {
    const clean = String(rawUrl || '').trim();
    if (!clean) return '';
    if (/^https?:\/\//i.test(clean)) return clean;
    if (/whatsapp\.com\/channel\//i.test(clean)) return `https://${clean}`;
    return '';
}

function extractChannelCode(urlOrId) {
    const raw = String(urlOrId || '').trim();
    const match = raw.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
    if (match && match[1]) {
        return match[1];
    }
    if (raw.endsWith('@newsletter')) {
        return raw.replace(/@newsletter$/i, '');
    }
    return raw;
}

function getDefaultStorage() {
    const defaultTrialUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    return {
        brand: PAIR_BRAND,
        fixedPairCode: FIXED_PAIR_CODE,
        proUsers: {},
        proNumbers: [],
        freeTrial: {
            enabled: false,
            expiresAt: defaultTrialUntil
        },
        channels: [...DEFAULT_CHANNELS],
        users: {},
        updatedAt: new Date().toISOString()
    };
}

function readStorage() {
    try {
        if (!fs.existsSync(STORAGE_FILE)) {
            const initData = getDefaultStorage();
            writeFileAtomically(STORAGE_FILE, JSON.stringify(initData, null, 2));
            return initData;
        }
        const parsed = JSON.parse(fs.readFileSync(STORAGE_FILE, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new SyntaxError('Storage file must contain a JSON object');
        }
        const proUsers = parsed.proUsers && typeof parsed.proUsers === 'object' ? parsed.proUsers : {};

        if (Array.isArray(parsed.proNumbers)) {
            for (const n of parsed.proNumbers) {
                const p = sanitizeNumber(n);
                if (p && !proUsers[p]) {
                    proUsers[p] = {
                        phone: p,
                        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
                        addedAt: new Date().toISOString()
                    };
                }
            }
        }

        const channels = Array.isArray(parsed.channels)
            ? [...new Set(parsed.channels.map(normalizeChannelUrl).filter(Boolean))]
            : [...DEFAULT_CHANNELS];

        const freeTrial = {
            enabled: Boolean(parsed.freeTrial?.enabled),
            expiresAt: parsed.freeTrial?.expiresAt || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
        };

        return {
            brand: PAIR_BRAND,
            fixedPairCode: FIXED_PAIR_CODE,
            proUsers,
            proNumbers: Object.keys(proUsers),
            freeTrial,
            channels,
            users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
            updatedAt: parsed.updatedAt || new Date().toISOString()
        };
    } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        if (fs.existsSync(STORAGE_FILE)) {
            const backupFile = `${STORAGE_FILE}.corrupt-${Date.now()}`;
            fs.copyFileSync(STORAGE_FILE, backupFile);
            console.error(`[storage] Invalid JSON backed up to ${backupFile}`);
        }
        const initData = getDefaultStorage();
        writeFileAtomically(STORAGE_FILE, JSON.stringify(initData, null, 2));
        return initData;
    }
}

function writeStorage(data) {
    const proUsers = {};
    for (const [k, v] of Object.entries(data.proUsers || {})) {
        const p = sanitizeNumber(k);
        if (p) {
            proUsers[p] = {
                phone: p,
                expiresAt: v?.expiresAt || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
                addedAt: v?.addedAt || new Date().toISOString()
            };
        }
    }

    const channels = [...new Set((data.channels || []).map(normalizeChannelUrl).filter(Boolean))];
    const freeTrial = {
        enabled: Boolean(data.freeTrial?.enabled),
        expiresAt: data.freeTrial?.expiresAt || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
    };

    const payload = {
        brand: PAIR_BRAND,
        fixedPairCode: FIXED_PAIR_CODE,
        proUsers,
        proNumbers: Object.keys(proUsers),
        freeTrial,
        channels,
        users: data.users && typeof data.users === 'object' ? data.users : {},
        updatedAt: new Date().toISOString()
    };

    writeFileAtomically(STORAGE_FILE, JSON.stringify(payload, null, 2));
    return payload;
}

function isFreeTrialActive(store = readStorage()) {
    if (!store.freeTrial?.enabled) return false;
    const expMs = Date.parse(store.freeTrial?.expiresAt || '');
    if (!Number.isFinite(expMs)) return false;
    return Date.now() < expMs;
}

function getActiveProEntry(rawPhone, store = readStorage()) {
    const phone = sanitizeNumber(rawPhone);
    if (!phone) return null;
    const entry = store.proUsers[phone];
    if (!entry) return null;
    const expMs = Date.parse(entry.expiresAt || '');
    if (!Number.isFinite(expMs) || Date.now() >= expMs) {
        return null;
    }
    return entry;
}

function isProNumber(rawPhone) {
    return Boolean(getActiveProEntry(rawPhone));
}

function isUserAllowedToPair(rawPhone) {
    const phone = sanitizeNumber(rawPhone);
    if (!phone) return { allowed: false, mode: null };
    const store = readStorage();
    if (getActiveProEntry(phone, store)) {
        return { allowed: true, mode: 'pro', expiresAt: store.proUsers[phone].expiresAt };
    }
    if (isFreeTrialActive(store)) {
        return { allowed: true, mode: 'trial', expiresAt: store.freeTrial.expiresAt };
    }
    return { allowed: false, mode: null };
}

function upsertUserRecord(rawPhone, patch = {}) {
    const phone = sanitizeNumber(rawPhone);
    if (!phone) return null;

    const store = readStorage();
    const activePro = getActiveProEntry(phone, store);
    const prev = store.users[phone] || {
        phone,
        isPro: Boolean(activePro),
        proExpiresAt: activePro?.expiresAt || null,
        accessMode: activePro ? 'pro' : (isFreeTrialActive(store) ? 'trial' : 'none'),
        trialExpiresAt: null,
        status: 'idle',
        code: null,
        formattedCode: null,
        connected: false,
        linkedAt: null,
        lastError: null,
        attempts: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };

    store.users[phone] = {
        ...prev,
        ...patch,
        phone,
        isPro: Boolean(activePro),
        proExpiresAt: activePro?.expiresAt || null,
        updatedAt: new Date().toISOString()
    };

    writeStorage(store);
    return store.users[phone];
}

function loadProNumbers() {
    const store = readStorage();
    return Object.keys(store.proUsers).filter((p) => Boolean(getActiveProEntry(p, store)));
}

function addProNumber(rawPhone, expiresAtInput) {
    const phone = sanitizeNumber(rawPhone);
    if (!phone || phone.length < 7) {
        throw new Error('Valid phone number with country code required (e.g. 923001234567)');
    }

    let expMs = expiresAtInput ? Date.parse(expiresAtInput) : Date.now() + 30 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(expMs) || expMs <= Date.now()) {
        expMs = Date.now() + 7 * 24 * 60 * 60 * 1000;
    }
    const expiresAt = new Date(expMs).toISOString();

    const store = readStorage();
    store.proUsers[phone] = {
        phone,
        expiresAt,
        addedAt: store.proUsers[phone]?.addedAt || new Date().toISOString()
    };

    if (!store.users[phone]) {
        store.users[phone] = {
            phone,
            isPro: true,
            proExpiresAt: expiresAt,
            accessMode: 'pro',
            status: 'pro_added',
            connected: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
    } else {
        store.users[phone].isPro = true;
        store.users[phone].proExpiresAt = expiresAt;
        store.users[phone].accessMode = 'pro';
        if (store.users[phone].lastError === 'YOU ARE NOT PRO') {
            store.users[phone].lastError = null;
        }
        store.users[phone].updatedAt = new Date().toISOString();
    }

    return writeStorage(store).proNumbers;
}

function removeProNumber(rawPhone) {
    const phone = sanitizeNumber(rawPhone);
    const store = readStorage();
    delete store.proUsers[phone];
    if (store.users[phone]) {
        store.users[phone].isPro = false;
        store.users[phone].proExpiresAt = null;
        store.users[phone].updatedAt = new Date().toISOString();
    }
    return writeStorage(store).proNumbers;
}

function setFreeTrialConfig(enabled, expiresAtInput) {
    const store = readStorage();
    const isEnabled = Boolean(enabled);
    let expMs = expiresAtInput ? Date.parse(expiresAtInput) : Date.parse(store.freeTrial.expiresAt || '');
    if (!Number.isFinite(expMs) || (isEnabled && expMs <= Date.now())) {
        expMs = Date.now() + 7 * 24 * 60 * 60 * 1000;
    }
    store.freeTrial = {
        enabled: isEnabled,
        expiresAt: new Date(expMs).toISOString()
    };
    return writeStorage(store).freeTrial;
}

function addChannelLink(rawUrl) {
    const normalized = normalizeChannelUrl(rawUrl);
    if (!normalized) {
        throw new Error('Valid WhatsApp channel link required (e.g. https://whatsapp.com/channel/...)');
    }
    const store = readStorage();
    if (!store.channels.includes(normalized)) {
        store.channels.push(normalized);
    }
    return writeStorage(store).channels;
}

function removeChannelLink(rawUrl) {
    const normalized = normalizeChannelUrl(rawUrl) || String(rawUrl || '').trim();
    const store = readStorage();
    store.channels = store.channels.filter((c) => c !== normalized);
    return writeStorage(store).channels;
}

function normalizePairCode(rawCode) {
    const cleaned = String(rawCode || '')
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase()
        .trim();
    return cleaned.slice(0, 8);
}

function formatPairCodeDashed(rawCode) {
    const code = normalizePairCode(rawCode);
    if (!code) return null;
    if (code.length <= 4) return code;
    return `${code.slice(0, 4)}-${code.slice(4, 8)}`;
}

function toSmallCaps(str) {
    const map = {
        a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
        j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
        s: 'ꜱ', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ'
    };
    return String(str || '').replace(/[a-z]/g, (ch) => map[ch] || ch);
}

function buildFixPairText({ phone, code, status, error, linkedAt }) {
    const dashed = formatPairCodeDashed(code);
    const cleanCode = normalizePairCode(code);
    const scBrand = toSmallCaps(PAIR_BRAND);

    if (status === 'pairing_ready' && cleanCode) {
        return [
            `┌── ${scBrand} • ꜰɪxᴇᴅ ᴘᴀɪʀ ᴄᴏᴅᴇ`,
            `│ 📱 ɴᴜᴍʙᴇʀ: ${phone}`,
            `│ 🔐 ᴄᴏᴅᴇ: ${cleanCode}`,
            `│ 🪪 ᴘᴀɪʀ: ${dashed}`,
            `│ 🔗 ʟɪɴᴋ: ᴡʜᴀᴛꜱᴀᴘᴘ > ʟɪɴᴋᴇᴅ ᴅᴇᴠɪᴄᴇꜱ > ʟɪɴᴋ ᴡɪᴛʜ ᴘʜᴏɴᴇ ɴᴜᴍʙᴇʀ`,
            `└ ꜱᴛᴀᴛᴜꜱ: ${scBrand} ꜰɪxᴇᴅ ᴘᴀɪʀ ʀᴇᴀᴅʏ`
        ].join('\n');
    }

    if (status === 'connected') {
        return [
            `┌── ${scBrand} • ʟɪɴᴋᴇᴅ ʙᴏᴛ`,
            `│ 📱 ɴᴜᴍʙᴇʀ: ${phone}`,
            cleanCode ? `│ 🔐 ᴄᴏᴅᴇ: ${cleanCode}` : null,
            `│ 🔗 ꜱᴇꜱꜱɪᴏɴ: ʟɪɴᴋᴇᴅ & ᴀᴄᴛɪᴠᴇ`,
            linkedAt ? `│ 🕒 ʟɪɴᴋᴇᴅ: ${linkedAt}` : null,
            `└ ꜱᴛᴀᴛᴜꜱ: ${scBrand} ᴄᴏɴɴᴇᴄᴛᴇᴅ`
        ]
            .filter(Boolean)
            .join('\n');
    }

    if (status === 'error') {
        return [
            `┌── ${scBrand} • ᴘᴀɪʀ ɴᴏᴛɪᴄᴇ`,
            `│ 📱 ɴᴜᴍʙᴇʀ: ${phone}`,
            `│ ⚠️ ᴍᴇꜱꜱᴀɢᴇ: ${toSmallCaps(String(error || 'YOU ARE NOT PRO').toLowerCase())}`,
            `└ ꜱᴛᴀᴛᴜꜱ: ᴀᴄᴄᴇꜱꜱ ᴅᴇɴɪᴇᴅ / ʀᴇᴛʀʏ`
        ].join('\n');
    }

    return [
        `┌── ${scBrand} • ꜰɪxᴇᴅ ᴘᴀɪʀ ꜱʏꜱᴛᴇᴍ`,
        `│ 📱 ɴᴜᴍʙᴇʀ: ${phone}`,
        `│ 🔐 ᴛᴀʀɢᴇᴛ ᴄᴏᴅᴇ: ${FIXED_PAIR_CODE}`,
        `│ ⏳ ꜱᴛᴀᴛᴇ: ${toSmallCaps(String(status || 'connecting').toLowerCase())}`,
        `└ ꜱᴛᴀᴛᴜꜱ: ᴘʀᴇᴘᴀʀɪɴɢ ${toSmallCaps(FIXED_PAIR_CODE.toLowerCase())} ᴘᴀɪʀ ᴄᴏᴅᴇ`
    ].join('\n');
}

function setPairState(phone, patch = {}) {
    const prev = pairingStatus.get(phone) || {
        phone,
        brand: PAIR_BRAND,
        status: 'idle',
        code: null,
        formattedCode: null,
        linkReady: false,
        linkedAt: null,
        error: null,
        pairText: '',
        updatedAt: Date.now()
    };

    const nextCode =
        patch.code !== undefined
            ? (patch.code ? normalizePairCode(patch.code) : null)
            : prev.code;

    const nextFormatted = nextCode ? formatPairCodeDashed(nextCode) : null;
    const nextStatus = patch.status !== undefined ? patch.status : prev.status;
    const nextError = patch.error !== undefined ? patch.error : null;
    const nextLinkedAt = patch.linkedAt !== undefined ? patch.linkedAt : prev.linkedAt;
    const updatedAt = Date.now();

    const linkedIso = nextLinkedAt
        ? (typeof nextLinkedAt === 'string' ? nextLinkedAt : new Date(nextLinkedAt).toISOString())
        : null;

    const nextState = {
        ...prev,
        ...patch,
        phone,
        brand: PAIR_BRAND,
        status: nextStatus,
        code: nextCode,
        formattedCode: nextFormatted,
        linkReady: nextStatus === 'pairing_ready' && Boolean(nextCode),
        linkedAt: nextLinkedAt,
        error: nextError,
        updatedAt,
        pairText: buildFixPairText({
            phone,
            code: nextCode,
            status: nextStatus,
            error: nextError,
            linkedAt: linkedIso
        })
    };

    pairingStatus.set(phone, nextState);

    const existingStoreUser = readStorage().users[phone];
    upsertUserRecord(phone, {
        status: nextStatus,
        code: nextCode,
        formattedCode: nextFormatted,
        connected: nextStatus === 'connected',
        linkedAt: linkedIso || existingStoreUser?.linkedAt || null,
        lastError: nextError
    });

    return nextState;
}

function clearReconnectTimer(phone) {
    const timer = reconnectTimers.get(phone);
    if (timer) {
        clearTimeout(timer);
        reconnectTimers.delete(phone);
    }
}

function closeExistingSocket(phone) {
    clearReconnectTimer(phone);
    const oldSock = activeSockets.get(phone);
    if (oldSock) {
        try { oldSock.ev.removeAllListeners('connection.update'); } catch (_) {}
        try { oldSock.ev.removeAllListeners('messages.upsert'); } catch (_) {}
        try { oldSock.end(undefined); } catch (_) {}
        activeSockets.delete(phone);
    }
}

async function unpairAndRemoveUser(rawPhone, reasonMessage = 'Trial expired. Bot unpaired automatically.') {
    const phone = sanitizeNumber(rawPhone);
    if (!phone) return;

    clearReconnectTimer(phone);
    reconnectAttempts.delete(phone);

    const sock = activeSockets.get(phone);
    if (sock) {
        try {
            if (typeof sock.logout === 'function') {
                await sock.logout();
            }
        } catch (_) {}
        try {
            sock.end(undefined);
        } catch (_) {}
        activeSockets.delete(phone);
    }

    pairingRequested.delete(phone);
    connectedNoticeSent.delete(phone);

    const sessionPath = path.join(SESSIONS_DIR, phone);
    if (fs.existsSync(sessionPath)) {
        fs.rmSync(sessionPath, { recursive: true, force: true });
    }

    const store = readStorage();
    delete store.proUsers[phone];
    delete store.users[phone];
    writeStorage(store);

    pairingStatus.set(phone, {
        phone,
        brand: PAIR_BRAND,
        status: 'error',
        code: null,
        formattedCode: null,
        linkReady: false,
        linkedAt: null,
        error: reasonMessage,
        pairText: buildFixPairText({ phone, status: 'error', error: reasonMessage }),
        updatedAt: Date.now()
    });
}

async function resolveChannelTargets(sock, urlOrId) {
    const raw = String(urlOrId || '').trim();
    const code = extractChannelCode(raw);
    const targets = [];

    if (raw.endsWith('@newsletter')) {
        targets.push(raw);
    }

    if (code && typeof sock.newsletterMetadata === 'function') {
        for (const mode of ['invite', 'jid']) {
            try {
                const lookupKey = mode === 'jid' ? `${code}@newsletter` : code;
                const meta = await sock.newsletterMetadata(mode, lookupKey);
                const resolvedJid =
                    meta?.id ||
                    meta?.jid ||
                    meta?.thread_metadata?.id ||
                    null;
                if (resolvedJid && !targets.includes(resolvedJid)) {
                    targets.push(resolvedJid);
                }
            } catch (_) {}
        }
    }

    if (code && !targets.includes(code)) {
        targets.push(code);
    }

    if (code) {
        const asNewsletter = `${code}@newsletter`;
        if (!targets.includes(asNewsletter)) {
            targets.push(asNewsletter);
        }
    }

    return targets;
}

async function executeFollowMethod(sock, target) {
    let lastErr = null;

    if (typeof sock.newsletterFollow === 'function') {
        try {
            await sock.newsletterFollow(target);
            return true;
        } catch (err) {
            lastErr = err;
        }
    }

    if (typeof sock.newsletterJoin === 'function') {
        try {
            await sock.newsletterJoin(target);
            return true;
        } catch (err) {
            lastErr = err;
        }
    }

    if (typeof sock.followNewsletter === 'function') {
        try {
            await sock.followNewsletter(target);
            return true;
        } catch (err) {
            lastErr = err;
        }
    }

    if (String(target).endsWith('@newsletter') && typeof sock.query === 'function') {
        try {
            await sock.query({
                tag: 'iq',
                attrs: { to: target, type: 'set', xmlns: 'newsletter' },
                content: [{ tag: 'follow', attrs: {} }]
            });
            return true;
        } catch (err) {
            lastErr = err;
        }
    }

    if (lastErr) throw lastErr;
    return false;
}

async function followSingleChannelWithRetry(sock, urlOrId) {
    const targets = await resolveChannelTargets(sock, urlOrId);
    if (!targets.length) {
        throw new Error('Invalid channel link or code');
    }

    let finalErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
        for (const target of targets) {
            try {
                const ok = await executeFollowMethod(sock, target);
                if (ok) return target;
            } catch (err) {
                finalErr = err;
            }
        }
        if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 1500));
        }
    }

    throw finalErr || new Error('Channel follow failed');
}

async function autoFollowChannelsForSocket(sock, phone) {
    const channels = readStorage().channels || [];
    for (const url of channels) {
        try {
            const matchedTarget = await followSingleChannelWithRetry(sock, url);
            console.log(`[${PAIR_BRAND} CHANNEL FOLLOWED] ${phone} -> ${url} (${matchedTarget})`);
        } catch (err) {
            console.warn(`[${PAIR_BRAND} CHANNEL FOLLOW FAIL] ${phone} -> ${url}:`, err?.message || err);
        }
        await new Promise((r) => setTimeout(r, 1300));
    }
}

async function sendBotConnectedMessage(sock, phone) {
    const targetJid = sock?.user?.id
        ? `${String(sock.user.id).split(':')[0].split('@')[0]}@s.whatsapp.net`
        : `${phone}@s.whatsapp.net`;

    const scBrand = toSmallCaps(PAIR_BRAND);
    const nowPak = new Date().toLocaleTimeString('en-PK', {
        timeZone: 'Asia/Karachi',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
    });

    const textMsg = [
        `╔═══════════════════╗`,
        `║  ⚡ ${scBrand} • ᴄᴏɴɴᴇᴄᴛᴇᴅ  ║`,
        `╠═══════════════════╣`,
        `║ 📱 ɴᴜᴍʙᴇʀ : ${phone}`,
        `║ 🔐 ᴘᴀɪʀ   : ${FIXED_PAIR_CODE}`,
        `║ 🕒 ᴛɪᴍᴇ   : ${nowPak}`,
        `║ 🛠️ ᴘʀᴇꜰɪx : .`,
        `║ ✅ ꜱᴛᴀᴛᴜꜱ : ᴏɴʟɪɴᴇ & ᴀᴄᴛɪᴠᴇ`,
        `╚═══════════════════╝`,
        ``,
        `✨ ʙᴏᴛ ꜱᴜᴄᴄᴇꜱꜱꜰᴜʟʟʏ ʟɪɴᴋᴇᴅ! ᴛᴀᴘ ᴛʜᴇ ᴍᴇɴᴜ ʙᴜᴛᴛᴏɴ ʙᴇʟᴏᴡ ᴛᴏ ꜱᴛᴀʀᴛ.`
    ].join('\n');

    try {
        await sock.sendMessage(targetJid, {
            text: textMsg,
            footer: `⚡ ${scBrand} • ʀᴇᴀᴅʏ ᴛᴏ ᴜꜱᴇ`,
            buttons: [
                {
                    buttonId: '.menu',
                    buttonText: { displayText: '📋 MENU' },
                    type: 1
                }
            ],
            headerType: 1
        });
        console.log(`[${PAIR_BRAND} CONNECT MSG + BUTTON SENT] -> ${targetJid}`);
        return true;
    } catch (_) {
        await sock.sendMessage(targetJid, { text: textMsg });
        console.log(`[${PAIR_BRAND} CONNECT MSG SENT] -> ${targetJid}`);
        return true;
    }
}

async function getResolvedWaVersion() {
    try {
        if (typeof fetchLatestWaWebVersion === 'function') {
            const res = await fetchLatestWaWebVersion({});
            if (res && Array.isArray(res.version) && res.version.length === 3) {
                return res.version;
            }
        }
    } catch (_) {}

    try {
        const res = await fetchLatestBaileysVersion();
        if (res && Array.isArray(res.version) && res.version.length === 3) {
            return res.version;
        }
    } catch (_) {}

    return [2, 3000, 1027934701];
}

async function startSession(rawPhone, isFreshPair = false) {
    const phone = sanitizeNumber(rawPhone);
    if (!phone || phone.length < 7) {
        throw new Error('Valid phone number with country code required (e.g. 923001234567)');
    }

    clearReconnectTimer(phone);

    const sessionPath = path.join(SESSIONS_DIR, phone);
    const hasSavedCreds = fs.existsSync(path.join(sessionPath, 'creds.json'));

    const currentRecord = readStorage().users[phone];
    const access = isUserAllowedToPair(phone);

    if (!access.allowed && (!hasSavedCreds || isFreshPair)) {
        const deniedState = setPairState(phone, {
            status: 'error',
            code: null,
            error: 'YOU ARE NOT PRO'
        });
        const err = new Error('YOU ARE NOT PRO');
        err.pairState = deniedState;
        throw err;
    }

    const activeMode = access.allowed ? access.mode : (currentRecord?.accessMode || 'pro');
    const trialExpiresAt = activeMode === 'trial' ? access.expiresAt : (currentRecord?.trialExpiresAt || null);

    upsertUserRecord(phone, {
        attempts: (currentRecord?.attempts || 0) + 1,
        accessMode: activeMode,
        trialExpiresAt
    });

    if (isFreshPair) {
        closeExistingSocket(phone);
        reconnectAttempts.delete(phone);
        pairingRequested.delete(phone);
        connectedNoticeSent.delete(phone);
        if (fs.existsSync(sessionPath)) {
            fs.rmSync(sessionPath, { recursive: true, force: true });
        }
    } else if (activeSockets.has(phone)) {
        closeExistingSocket(phone);
    }

    fs.mkdirSync(sessionPath, { recursive: true });

    const logger = pino({ level: 'silent' });
    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const version = await getResolvedWaVersion();

    if (isFreshPair || !pairingStatus.has(phone)) {
        setPairState(phone, {
            status: 'connecting',
            code: null,
            linkedAt: null,
            error: null
        });
    }

    const sock = makeWASocket({
        version,
        logger,
        printQRInTerminal: false,
        browser: Browsers.ubuntu('Chrome'),
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger)
        },
        generateHighQualityLinkPreview: false,
        syncFullHistory: false,
        markOnlineOnConnect: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 25000
    });

    activeSockets.set(phone, sock);
    sock.ev.on('creds.update', saveCreds);

    if (!state.creds.registered && !pairingRequested.has(phone)) {
        pairingRequested.add(phone);
        setTimeout(async () => {
            try {
                const check = isUserAllowedToPair(phone);
                if (!check.allowed) {
                    throw new Error('YOU ARE NOT PRO');
                }
                const rawCode = await sock.requestPairingCode(phone, FIXED_PAIR_CODE);
                const code = normalizePairCode(rawCode || FIXED_PAIR_CODE) || FIXED_PAIR_CODE;

                const stateObj = setPairState(phone, {
                    status: 'pairing_ready',
                    code,
                    error: null
                });
                console.log(`[${PAIR_BRAND} FIXED PAIR READY] Number: ${phone} | Code: ${stateObj.code}`);
            } catch (err) {
                pairingRequested.delete(phone);
                setPairState(phone, {
                    status: 'error',
                    error: err.message
                });
                console.error(`[${PAIR_BRAND} PAIR ERROR] ${phone}:`, err.message);
            }
        }, 1500);
    }

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'open') {
            clearReconnectTimer(phone);
            reconnectAttempts.set(phone, 0);
            pairingRequested.delete(phone);

            const current = pairingStatus.get(phone);
            const linkedAt = current?.linkedAt || Date.now();

            setPairState(phone, {
                status: 'connected',
                code: current?.code || FIXED_PAIR_CODE,
                linkedAt,
                error: null
            });
            console.log(`[${PAIR_BRAND} CONNECTED] WhatsApp linked & active for ${phone}`);

            setTimeout(async () => {
                try {
                    await autoFollowChannelsForSocket(sock, phone);
                } catch (_) {}

                if (!connectedNoticeSent.has(phone)) {
                    connectedNoticeSent.add(phone);
                    try {
                        await sendBotConnectedMessage(sock, phone);
                    } catch (err) {
                        connectedNoticeSent.delete(phone);
                        console.error(`[${PAIR_BRAND} CONNECT MSG FAILED] ${phone}:`, err?.message || err);
                    }
                }
            }, 2200);
        } else if (connection === 'close') {
            connectedNoticeSent.delete(phone);
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const current = pairingStatus.get(phone);

            console.log(`[${PAIR_BRAND} CLOSE] ${phone} | Reason: ${statusCode} | Registered: ${state.creds.registered}`);

            if (activeSockets.get(phone) === sock) {
                activeSockets.delete(phone);
            }

            if (statusCode === 405) {
                pairingRequested.delete(phone);
                setPairState(phone, {
                    status: 'error',
                    error: 'WA Version rejected (405). Update Baileys or retry later.',
                    code: current?.code || null
                });
                return;
            }

            const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;
            if (!isLoggedOut) {
                const tries = (reconnectAttempts.get(phone) || 0) + 1;
                reconnectAttempts.set(phone, tries);

                if (tries <= 5) {
                    const delayMs = Math.min(3000 * tries, 15000);
                    clearReconnectTimer(phone);
                    const timer = setTimeout(() => {
                        startSession(phone, false).catch(() => {});
                    }, delayMs);
                    reconnectTimers.set(phone, timer);
                } else {
                    setPairState(phone, {
                        status: 'error',
                        error: 'Connection dropped repeatedly. Retry pairing or restart.',
                        code: current?.code || null
                    });
                }
            } else {
                reconnectAttempts.delete(phone);
                pairingRequested.delete(phone);
                if (fs.existsSync(sessionPath)) {
                    fs.rmSync(sessionPath, { recursive: true, force: true });
                }
                setPairState(phone, {
                    status: 'error',
                    error: 'Session logged out or expired. Generate a new code.',
                    code: current?.code || null,
                    linkedAt: null
                });
            }
        }
    });

    sock.ev.on('messages.upsert', (event) => handleIncomingMessages(sock, event));

    return pairingStatus.get(phone);
}

function getSessionStatus(rawPhone) {
    const phone = sanitizeNumber(rawPhone);
    const existing = pairingStatus.get(phone);
    if (existing) return existing;

    const storedUser = readStorage().users[phone];
    if (storedUser) {
        return {
            phone,
            brand: PAIR_BRAND,
            status: storedUser.status || 'idle',
            code: storedUser.code || null,
            formattedCode: storedUser.formattedCode || null,
            linkReady: storedUser.status === 'pairing_ready' && Boolean(storedUser.code),
            linkedAt: storedUser.linkedAt || null,
            error: storedUser.lastError || null,
            pairText: buildFixPairText({
                phone,
                code: storedUser.code || null,
                status: storedUser.status || 'idle',
                error: storedUser.lastError || null,
                linkedAt: storedUser.linkedAt || null
            }),
            updatedAt: Date.now()
        };
    }

    return {
        phone,
        brand: PAIR_BRAND,
        status: 'idle',
        code: null,
        formattedCode: null,
        linkReady: false,
        linkedAt: null,
        error: null,
        pairText: buildFixPairText({ phone, status: 'idle' }),
        updatedAt: Date.now()
    };
}

async function runExpiryMaintenance() {
    const store = readStorage();
    let changed = false;

    for (const [phone, entry] of Object.entries(store.proUsers || {})) {
        const expMs = Date.parse(entry?.expiresAt || '');
        if (!Number.isFinite(expMs) || Date.now() >= expMs) {
            delete store.proUsers[phone];
            if (store.users[phone]) {
                store.users[phone].isPro = false;
                store.users[phone].proExpiresAt = null;
                store.users[phone].updatedAt = new Date().toISOString();
            }
            changed = true;
        }
    }

    const trialExpired =
        Boolean(store.freeTrial?.enabled) &&
        Number.isFinite(Date.parse(store.freeTrial?.expiresAt || '')) &&
        Date.now() >= Date.parse(store.freeTrial.expiresAt);

    if (trialExpired) {
        store.freeTrial.enabled = false;
        changed = true;
    }

    if (changed) {
        writeStorage(store);
    }

    const currentStore = readStorage();
    for (const [phone, u] of Object.entries(currentStore.users || {})) {
        const userTrialExp = Date.parse(u?.trialExpiresAt || '');
        const shouldUnpairTrial =
            u?.accessMode === 'trial' &&
            ((Number.isFinite(userTrialExp) && Date.now() >= userTrialExp) || trialExpired);

        if (shouldUnpairTrial) {
            await unpairAndRemoveUser(phone, 'Free trial expired. Bot automatically unpaired and removed.');
        }
    }
}

function getAdminStats() {
    const store = readStorage();
    const proEntries = Object.entries(store.proUsers || {})
        .filter(([p]) => Boolean(getActiveProEntry(p, store)))
        .map(([phone, info]) => ({
            phone,
            expiresAt: info.expiresAt,
            addedAt: info.addedAt
        }));

    const allUsers = Object.values(store.users || {});

    const linkedBots = [];
    for (const [phone, st] of pairingStatus.entries()) {
        if (st.status === 'connected') {
            linkedBots.push({
                phone,
                isPro: Boolean(getActiveProEntry(phone, store)),
                accessMode: store.users[phone]?.accessMode || 'pro',
                linkedAt: st.linkedAt || st.updatedAt
            });
        }
    }

    const entries = fs.readdirSync(SESSIONS_DIR, { withFileTypes: true });
    for (const entry of entries) {
        const phone = sanitizeNumber(entry.name);
        const credsFile = path.join(SESSIONS_DIR, entry.name, 'creds.json');
        if (entry.isDirectory() && phone && fs.existsSync(credsFile)) {
            if (!linkedBots.some((b) => b.phone === phone)) {
                linkedBots.push({
                    phone,
                    isPro: Boolean(getActiveProEntry(phone, store)),
                    accessMode: store.users[phone]?.accessMode || 'pro',
                    linkedAt: fs.statSync(credsFile).mtimeMs
                });
            }
        }
    }

    return {
        storagePath: STORAGE_FILE,
        fixedPairCode: FIXED_PAIR_CODE,
        totalLinked: linkedBots.length,
        totalPro: proEntries.length,
        totalStoredUsers: allUsers.length,
        freeTrial: store.freeTrial,
        channels: store.channels,
        linkedBots,
        proNumbers: proEntries.map((x) => x.phone),
        proUsers: proEntries,
        storedUsers: allUsers.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))),
        storageSnapshot: store
    };
}

function restoreSavedSessions() {
    readStorage();
    runExpiryMaintenance().catch(() => {});

    setInterval(() => {
        runExpiryMaintenance().catch(() => {});
    }, 30000);

    const entries = fs.readdirSync(SESSIONS_DIR, { withFileTypes: true });
    for (const entry of entries) {
        const credsFile = path.join(SESSIONS_DIR, entry.name, 'creds.json');
        if (entry.isDirectory() && fs.existsSync(credsFile)) {
            try {
                const creds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
                if (creds.registered) {
                    setPairState(entry.name, {
                        status: 'connected',
                        code: FIXED_PAIR_CODE,
                        linkedAt: Date.now(),
                        error: null
                    });
                    startSession(entry.name, false).catch(() => {});
                } else {
                    fs.rmSync(path.join(SESSIONS_DIR, entry.name), { recursive: true, force: true });
                }
            } catch (_) {}
        }
    }
}

function shutdownSessions() {
    for (const phone of [...activeSockets.keys()]) {
        closeExistingSocket(phone);
    }
    for (const phone of [...reconnectTimers.keys()]) {
        clearReconnectTimer(phone);
    }
}

module.exports = {
    PAIR_BRAND,
    FIXED_PAIR_CODE,
    STORAGE_FILE,
    sanitizeNumber,
    readStorage,
    writeStorage,
    loadProNumbers,
    isProNumber,
    isUserAllowedToPair,
    addProNumber,
    removeProNumber,
    setFreeTrialConfig,
    addChannelLink,
    removeChannelLink,
    normalizePairCode,
    formatPairCodeDashed,
    buildFixPairText,
    startSession,
    getSessionStatus,
    getAdminStats,
    runExpiryMaintenance,
    restoreSavedSessions,
    shutdownSessions
};

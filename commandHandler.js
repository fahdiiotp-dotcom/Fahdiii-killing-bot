const fs = require('fs');
const path = require('path');
const { jidNormalizedUser, generateWAMessageFromContent, proto } = require('@whiskeysockets/baileys');
const { SESSIONS_DIR } = require('./railwayStorage');

const PREFIX = '.';
const COMMANDS_DIR = path.join(__dirname, 'commands');
const ASSETS_DIR = path.join(__dirname, 'assets');
const MENU_VIDEO_PATH = path.join(ASSETS_DIR, 'menu.mp4');

// Used by the "Owner" / "Channel" buttons in the tap-to-open menu — update these
const OWNER_NUMBER = '923147847534'; // TODO: your WhatsApp number, country code + number, no "+"
const OWNER_URL = `https://wa.me/${OWNER_NUMBER}`;
const CHANNEL_URL = 'https://whatsapp.com/channel/your-channel-id'; // TODO: your channel link

const sentBotIds = new Set();
const wiredCallSockets = new WeakSet();
const pendingCategoryPickPrompts = new Map();

fs.mkdirSync(COMMANDS_DIR, { recursive: true });
fs.mkdirSync(SESSIONS_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

const SMALL_CAPS_MAP = {
    a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ',
    h: 'ʜ', i: 'ɪ', j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ',
    o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ', s: 'ꜱ', t: 'ᴛ', u: 'ᴜ',
    v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ'
};

function toSmallCaps(str) {
    return String(str || '')
        .toLowerCase()
        .split('')
        .map((ch) => SMALL_CAPS_MAP[ch] || ch)
        .join('');
}

function formatUptime() {
    const total = Math.floor(process.uptime());
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${h}h ${m}m ${s}s`;
}

function withTimeout(promise, ms = 2500) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
    ]);
}

function trackSentMessage(sentMsg) {
    const id = sentMsg?.key?.id;
    if (!id) return;
    sentBotIds.add(id);
    setTimeout(() => sentBotIds.delete(id), 30000);
}

function getSessionPhone(sock) {
    const rawId = sock?.user?.id || sock?.authState?.creds?.me?.id || '';
    return rawId.split(':')[0].split('@')[0].replace(/[^0-9]/g, '') || 'default';
}

function safeRequireCommand(fileName) {
    const fullPath = path.join(COMMANDS_DIR, fileName);
    if (!fs.existsSync(fullPath)) return null;
    try {
        return require(fullPath);
    } catch (err) {
        console.error(`[MODULE ERR] ${fileName}:`, err.message);
        return null;
    }
}

function readSessionFlag(phone, fileName, fallback = false) {
    try {
        const filePath = path.join(SESSIONS_DIR, phone, fileName);
        if (fs.existsSync(filePath)) {
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (typeof data.enabled === 'boolean') return data.enabled;
            if (typeof data.mode === 'string') return data.mode !== 'off';
        }
    } catch (_) {}
    return fallback;
}

async function sendConnectMessage(sock, phone, imageUrl) {
    const targetJid = `${phone}@s.whatsapp.net`;
    const caption =
        `┌── *ꜰᴀʜᴅɪɪ x ᴍᴅ*\n` +
        `│ *ᴅᴇᴠ:* ꜰᴀʜᴅɪɪ ᴅᴇᴠ\n` +
        `│ *ɴᴜᴍ:* +${phone}\n` +
        `└ *ᴘʀᴇꜰɪx:* ${PREFIX}\n` +
        `⚡ *${PREFIX}menu*`;

    try {
        const sent = await sock.sendMessage(targetJid, {
            image: { url: imageUrl },
            caption
        });
        trackSentMessage(sent);
    } catch (_) {
        try {
            const sent = await sock.sendMessage(targetJid, { text: caption });
            trackSentMessage(sent);
        } catch (_) {}
    }
}

function loadCommands() {
    const commands = new Map();
    const files = fs.readdirSync(COMMANDS_DIR).filter((f) => f.endsWith('.js'));

    for (const file of files) {
        const fullPath = path.join(COMMANDS_DIR, file);
        delete require.cache[require.resolve(fullPath)];
        try {
            const cmd = require(fullPath);
            if (cmd && cmd.name && typeof cmd.execute === 'function') {
                const cleanName = String(cmd.name).replace(/^\.+/, '').trim().toLowerCase();
                if (!cleanName) continue;
                commands.set(cleanName, {
                    name: cleanName,
                    aliases: Array.isArray(cmd.aliases)
                        ? cmd.aliases.map((a) => String(a).replace(/^\.+/, '').trim().toLowerCase())
                        : [],
                    category: String(cmd.category || 'GENERAL').trim().toUpperCase(),
                    description: cmd.description || 'No description',
                    execute: cmd.execute
                });
            }
        } catch (err) {
            console.error(`[CMD ERROR] ${file}:`, err.message);
        }
    }
    return commands;
}

function collectCategoriesMap(commands) {
    const map = new Map();
    const menuNames = new Set(['menu', 'fahdii', 'help', 'list', 'allmenu']);

    map.set('CORE', ['menu']);

    for (const cmd of commands.values()) {
        const cleanName = String(cmd.name || '').replace(/^\.+/, '').trim().toLowerCase();
        if (!cleanName || menuNames.has(cleanName)) continue;

        const catUpper = String(cmd.category || 'GENERAL').trim().toUpperCase();
        if (!map.has(catUpper)) map.set(catUpper, []);
        if (!map.get(catUpper).includes(cleanName)) {
            map.get(catUpper).push(cleanName);
        }
    }

    return map;
}

function buildAllMenuText(commands) {
    const catMap = collectCategoriesMap(commands);
    let totalCount = 0;
    for (const list of catMap.values()) totalCount += list.length;

    let text =
        `┌── *ꜰᴀʜᴅɪɪ x ᴍᴅ*\n` +
        `│ *ᴜᴘᴛɪᴍᴇ:* ${formatUptime()}\n` +
        `└ *ᴄᴍᴅꜱ:* ${totalCount}\n\n`;

    for (const [catUpper, list] of catMap.entries()) {
        text += `┌ *${toSmallCaps(catUpper)}*\n`;
        for (const cmdName of list) {
            text += `│ ${PREFIX}${toSmallCaps(cmdName)}\n`;
        }
        text += `└────\n\n`;
    }

    return text.trim();
}

// WhatsApp requires these binary wrapper nodes around a native-flow
// interactive message, or the client just drops it silently (no error,
// no button — exactly what plain sendMessage({ interactiveButtons }) did).
function buildNativeFlowWrapperNodes(jid) {
    const nodes = [
        {
            tag: 'biz',
            attrs: {},
            content: [
                {
                    tag: 'interactive',
                    attrs: { type: 'native_flow', v: '1' },
                    content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
                }
            ]
        }
    ];
    if (!String(jid).endsWith('@g.us')) {
        nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });
    }
    return nodes;
}

// Sends a real tap-to-open interactive message (native_flow buttons).
// Baileys' own sendMessage() has no branch for interactiveMessage and
// just ignores an `interactiveButtons` field — this builds the message
// the way the official client does and relays it directly.
async function sendInteractiveButtons(safeSock, msg, { text, footer = '', title = '', buttons }) {
    const jid = msg.key.remoteJid;
    const generated = generateWAMessageFromContent(
        jid,
        {
            viewOnceMessage: {
                message: {
                    messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2
                    },
                    interactiveMessage: proto.Message.InteractiveMessage.create({
                        header: proto.Message.InteractiveMessage.Header.create({
                            title,
                            hasMediaAttachment: false
                        }),
                        body: proto.Message.InteractiveMessage.Body.create({ text }),
                        footer: proto.Message.InteractiveMessage.Footer.create({ text: footer }),
                        nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({ buttons })
                    })
                }
            }
        },
        { quoted: msg, userJid: safeSock.user?.id }
    );

    await safeSock.relayMessage(jid, generated.message, {
        messageId: generated.key.id,
        additionalNodes: buildNativeFlowWrapperNodes(jid)
    });
    trackSentMessage(generated);
    return generated.key;
}

async function sendButtonMenu(safeSock, msg, commands) {
    const from = msg.key.remoteJid;
    const catMap = collectCategoriesMap(commands);
    let totalCount = 0;
    for (const list of catMap.values()) totalCount += list.length;

    const menuCardText =
        `┌── *ꜰᴀʜᴅɪɪ x ᴍᴅ*\n` +
        `│ *ᴅᴇᴠ:* ꜰᴀʜᴅɪɪ ᴅᴇᴠ\n` +
        `│ *ᴘʀᴇꜰɪx:* ${PREFIX}\n` +
        `│ *ᴜᴘᴛɪᴍᴇ:* ${formatUptime()}\n` +
        `│ *ᴄᴍᴅꜱ:* ${totalCount}\n` +
        `└ *ᴄᴀᴛꜱ:* ${catMap.size}`;

    // 1) stats card — video if available, else plain text (unchanged behaviour)
    if (fs.existsSync(MENU_VIDEO_PATH)) {
        try {
            const videoBuf = fs.readFileSync(MENU_VIDEO_PATH);
            await withTimeout(
                safeSock.sendMessage(
                    from,
                    { video: videoBuf, caption: menuCardText, gifPlayback: false },
                    { quoted: msg }
                ),
                2500
            );
        } catch (_) {
            try {
                await safeSock.sendMessage(from, { text: menuCardText }, { quoted: msg });
            } catch (_) {}
        }
    } else {
        try {
            await safeSock.sendMessage(from, { text: menuCardText }, { quoted: msg });
        } catch (_) {}
    }

    // 2) the tap-to-open menu itself
    const menuButtons = [
        {
            name: 'single_select',
            buttonParamsJson: JSON.stringify({
                title: '📌 Tap to Open Menu 💻',
                sections: [
                    {
                        title: 'Categories',
                        rows: Array.from(catMap.entries()).map(([cat, cmdList]) => ({
                            header: '',
                            title: toSmallCaps(cat),
                            description: `${cmdList.length} commands`,
                            id: `cat_select_${encodeURIComponent(cat)}`
                        }))
                    }
                ]
            })
        },
        {
            name: 'quick_reply',
            buttonParamsJson: JSON.stringify({
                display_text: '⚡ Ping',
                id: `${PREFIX}ping`
            })
        },
        {
            name: 'cta_url',
            buttonParamsJson: JSON.stringify({
                display_text: '👑 Owner',
                url: OWNER_URL,
                merchant_url: OWNER_URL
            })
        },
        {
            name: 'cta_url',
            buttonParamsJson: JSON.stringify({
                display_text: '📣 Channel',
                url: CHANNEL_URL,
                merchant_url: CHANNEL_URL
            })
        }
    ];

    try {
        await sendInteractiveButtons(safeSock, msg, {
            text: '💖 *Tap to open menu below to select a category*',
            buttons: menuButtons
        });
    } catch (err) {
        console.error('[MENU BUTTONS ERR]:', err.message);
        await sendSelectCategoryButtons(safeSock, msg, commands);
    }
}

async function sendSelectCategoryButtons(safeSock, msg, commands) {
    const from = msg.key.remoteJid;
    const catMap = collectCategoriesMap(commands);
    const categories = Array.from(catMap.keys());

    if (categories.length <= 3) {
        const buttons = categories.map((cat) => ({
            buttonId: `cat_select_${encodeURIComponent(cat)}`,
            buttonText: { displayText: `Select ${cat}` },
            type: 1
        }));

        await safeSock.sendMessage(
            from,
            {
                text: `┌── *ᴄᴀᴛᴇɢᴏʀɪᴇꜱ*\n└ *ᴛᴀᴘ:* ꜱᴇʟᴇᴄᴛ`,
                buttons,
                headerType: 1
            },
            { quoted: msg }
        );
        return;
    }

    let listText = `┌── *ᴄᴀᴛᴇɢᴏʀɪᴇꜱ*\n`;
    categories.forEach((cat, idx) => {
        const cmdCount = catMap.get(cat).length;
        listText += `│ ${idx + 1}. *${toSmallCaps(cat)}* (${cmdCount})\n`;
    });
    listText += `└ *ʀᴇᴘʟʏ ɴᴜᴍʙᴇʀ*`;

    const sent = await safeSock.sendMessage(from, { text: listText.trim() }, { quoted: msg });
    if (sent?.key?.id) {
        pendingCategoryPickPrompts.set(sent.key.id, {
            categories,
            expiresAt: Date.now() + 180000
        });
        setTimeout(() => pendingCategoryPickPrompts.delete(sent.key.id), 180000);
    }
}

function buildSingleCategoryCommandsText(catUpper, cmdList) {
    let text = `┌ *${toSmallCaps(catUpper)}*\n`;
    for (const cmdName of cmdList) {
        text += `│ ${PREFIX}${toSmallCaps(cmdName)}\n`;
    }
    text += `└ *ᴛᴏᴛᴀʟ:* ${cmdList.length}`;
    return text.trim();
}

function unwrapMessage(msg) {
    const m = msg?.message;
    if (!m) return null;
    return (
        m.ephemeralMessage?.message ||
        m.viewOnceMessage?.message ||
        m.viewOnceMessageV2?.message ||
        m.documentWithCaptionMessage?.message ||
        m
    );
}

function extractMessageText(msg) {
    const inner = unwrapMessage(msg);
    if (!inner) return '';

    if (inner.buttonsResponseMessage?.selectedButtonId) {
        return String(inner.buttonsResponseMessage.selectedButtonId).trim();
    }

    if (inner.listResponseMessage?.singleSelectReply?.selectedRowId) {
        return String(inner.listResponseMessage.singleSelectReply.selectedRowId).trim();
    }

    if (inner.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson) {
        try {
            const parsed = JSON.parse(inner.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson);
            if (parsed.id) return String(parsed.id).trim();
            if (parsed.selectedId) return String(parsed.selectedId).trim();
        } catch (_) {}
    }

    if (inner.templateButtonReplyMessage?.selectedId) {
        return String(inner.templateButtonReplyMessage.selectedId).trim();
    }

    return (
        inner.conversation ||
        inner.extendedTextMessage?.text ||
        inner.imageMessage?.caption ||
        inner.videoMessage?.caption ||
        ''
    );
}

function wrapSafeSock(sock) {
    return new Proxy(sock, {
        get(obj, prop) {
            if (prop === 'sendMessage') {
                return async (...sendArgs) => {
                    const res = await obj.sendMessage(...sendArgs);
                    trackSentMessage(res);
                    return res;
                };
            }
            if (prop === 'relayMessage') {
                return async (...relayArgs) => {
                    const res = await obj.relayMessage(...relayArgs);
                    if (res?.key?.id) trackSentMessage(res);
                    return res;
                };
            }
            return typeof obj[prop] === 'function' ? obj[prop].bind(obj) : obj[prop];
        }
    });
}

// 1. AUTO REACT FUNCTION
async function runAutoReact(safeSock, msg, isOwner) {
    if (!msg?.key?.id || !msg?.key?.remoteJid) return;
    if (isOwner) return;

    const phone = getSessionPhone(safeSock);
    const autoReactMod = safeRequireCommand('autoreact.js');

    if (typeof autoReactMod?.handleAutoReact === 'function') {
        await autoReactMod.handleAutoReact(safeSock, msg);
        return;
    }

    const enabled =
        typeof autoReactMod?.isAutoReactEnabled === 'function'
            ? autoReactMod.isAutoReactEnabled(phone)
            : readSessionFlag(phone, 'autoreact.json', false);

    if (!enabled) return;

    const emojis =
        Array.isArray(autoReactMod?.emojis) && autoReactMod.emojis.length > 0
            ? autoReactMod.emojis
            : ['⚡', '🔥', '✨', '🤖'];
    const emoji = emojis[Math.floor(Math.random() * emojis.length)];

    try {
        await safeSock.sendMessage(msg.key.remoteJid, {
            react: {
                text: emoji,
                key: msg.key
            }
        });
    } catch (_) {}
}

// 2. ANTI CALL FUNCTION
async function handleIncomingCalls(sock, calls) {
    const list = Array.isArray(calls) ? calls : [calls];
    const phone = getSessionPhone(sock);
    const antiCallMod = safeRequireCommand('anticall.js');

    for (const call of list) {
        if (!call) continue;

        if (typeof antiCallMod?.handleCall === 'function') {
            await antiCallMod.handleCall(sock, call);
            continue;
        }

        const enabled =
            typeof antiCallMod?.isAntiCallEnabled === 'function'
                ? antiCallMod.isAntiCallEnabled(phone)
                : readSessionFlag(phone, 'anticall.json', false);

        if (!enabled) continue;
        if (call.status !== 'offer' && call.isOffer !== true) continue;

        const rawCaller = call.from || call.chatId || call.callerPn || call.caller;
        const callerJid = rawCaller ? jidNormalizedUser(rawCaller) : null;
        const callId = call.id;

        try {
            if (callId && callerJid && typeof sock.rejectCall === 'function') {
                await sock.rejectCall(callId, callerJid);
            }
        } catch (_) {}

        if (callerJid) {
            try {
                await sock.sendMessage(callerJid, {
                    text:
                        `📵 *ᴀɴᴛɪ-ᴄᴀʟʟ*\n` +
                        `> *ꜰᴀʜᴅɪɪ x ᴍᴅ* ᴅᴏᴇꜱ ɴᴏᴛ ᴀᴄᴄᴇᴘᴛ ᴄᴀʟʟꜱ.`
                });
            } catch (_) {}

            if (antiCallMod?.blockCaller && typeof sock.updateBlockStatus === 'function') {
                try {
                    await sock.updateBlockStatus(callerJid, 'block');
                } catch (_) {}
            }
        }
    }
}

function attachAntiCallListener(sock) {
    if (!sock || !sock.ev || wiredCallSockets.has(sock)) return;
    wiredCallSockets.add(sock);
    sock.ev.on('call', (calls) => {
        handleIncomingCalls(sock, calls).catch((err) => {
            console.error('[ANTI-CALL ERR]:', err?.message || err);
        });
    });
}

// 3. AUTO STATUS SEEN FUNCTION
async function runAutoStatus(sock, msg) {
    const autoStatusMod = safeRequireCommand('autostatus.js');
    if (typeof autoStatusMod?.handleStatusBroadcast === 'function') {
        await autoStatusMod.handleStatusBroadcast(sock, msg);
        return;
    }

    const phone = getSessionPhone(sock);
    const enabled =
        typeof autoStatusMod?.isAutoStatusEnabled === 'function'
            ? autoStatusMod.isAutoStatusEnabled(phone)
            : readSessionFlag(phone, 'autostatus.json', false);

    if (enabled && !msg?.key?.fromMe) {
        try {
            await sock.readMessages([msg.key]);
        } catch (_) {}
    }
}

async function handleIncomingMessages(sock, { messages, type }) {
    if (type !== 'notify' && type !== 'append') return;

    attachAntiCallListener(sock);

    const modeModule = safeRequireCommand('mode.js');
    const autoStatusMod = safeRequireCommand('autostatus.js');
    const antiCallMod = safeRequireCommand('anticall.js');

    for (const msg of messages) {
        if (!msg) continue;

        if (msg.key?.remoteJid === 'status@broadcast') {
            await runAutoStatus(sock, msg);
            continue;
        }

        if (!msg.message) continue;
        if (msg.key?.id && sentBotIds.has(msg.key.id)) continue;

        const isOwner = Boolean(msg.key.fromMe);
        const body = extractMessageText(msg).trim();
        const lowerBody = body.toLowerCase();
        const safeSock = wrapSafeSock(sock);

        if (lowerBody === 'menu_all_menu' || lowerBody === 'all menu') {
            const commands = loadCommands();
            const allText = buildAllMenuText(commands);
            await safeSock.sendMessage(msg.key.remoteJid, { text: allText }, { quoted: msg });
            continue;
        }

        if (lowerBody === 'menu_view_category' || lowerBody === 'view category') {
            const commands = loadCommands();
            await sendSelectCategoryButtons(safeSock, msg, commands);
            continue;
        }

        if (lowerBody.startsWith('cat_select_')) {
            const encodedCat = lowerBody.slice('cat_select_'.length);
            const catUpper = decodeURIComponent(encodedCat).toUpperCase();
            const commands = loadCommands();
            const catMap = collectCategoriesMap(commands);
            const cmdList = catMap.get(catUpper) || [];
            const outText = buildSingleCategoryCommandsText(catUpper, cmdList);
            await safeSock.sendMessage(msg.key.remoteJid, { text: outText }, { quoted: msg });
            continue;
        }

        const catPromptEntry = Array.from(pendingCategoryPickPrompts.values()).pop();
        if (catPromptEntry && Array.isArray(catPromptEntry.categories)) {
            const cats = catPromptEntry.categories;
            let matchedCat = null;
            const numChoice = parseInt(lowerBody, 10);
            if (!Number.isNaN(numChoice) && numChoice >= 1 && numChoice <= cats.length) {
                matchedCat = cats[numChoice - 1];
            } else {
                matchedCat = cats.find((c) => c.toLowerCase() === lowerBody) || null;
            }
            if (matchedCat) {
                const commands = loadCommands();
                const catMap = collectCategoriesMap(commands);
                const cmdList = catMap.get(matchedCat) || [];
                const outText = buildSingleCategoryCommandsText(matchedCat, cmdList);
                await safeSock.sendMessage(msg.key.remoteJid, { text: outText }, { quoted: msg });
                continue;
            }
        }

        if (isOwner && typeof autoStatusMod?.handleAutoStatusReply === 'function') {
            const handledStatus = await autoStatusMod.handleAutoStatusReply(
                safeSock,
                msg,
                body,
                isOwner
            );
            if (handledStatus) continue;
        }

        if (isOwner && typeof antiCallMod?.handleAntiCallReply === 'function') {
            const handledCall = await antiCallMod.handleAntiCallReply(
                safeSock,
                msg,
                body,
                isOwner
            );
            if (handledCall) continue;
        }

        if (isOwner && modeModule?.pendingModePrompts) {
            const choice = body.toLowerCase();
            const isValidModeChoice =
                choice === '1' ||
                choice === '2' ||
                choice === 'private' ||
                choice === 'public' ||
                choice === 'mode_private' ||
                choice === 'mode_public';

            if (isValidModeChoice) {
                const pendingEntry = Array.from(modeModule.pendingModePrompts.values()).pop();
                const phone = pendingEntry?.phone || getSessionPhone(sock);
                const selected =
                    choice === '1' || choice === 'private' || choice === 'mode_private'
                        ? 'private'
                        : 'public';

                modeModule.setBotMode(phone, selected);

                await safeSock.sendMessage(
                    msg.key.remoteJid,
                    {
                        text:
                            `✅ *ᴍᴏᴅᴇ:* ${selected.toUpperCase()}`
                    },
                    { quoted: msg }
                );
                continue;
            }
        }

        const phone = getSessionPhone(sock);
        const currentMode = modeModule?.getBotMode ? modeModule.getBotMode(phone) : 'public';
        if (currentMode === 'private' && !isOwner) {
            continue;
        }

        if (!body.startsWith(PREFIX)) {
            await runAutoReact(safeSock, msg, isOwner);
            continue;
        }

        const withoutPrefix = body.slice(PREFIX.length).trim();
        const [cmdNameRaw, ...args] = withoutPrefix.split(/\s+/);
        const cmdName = (cmdNameRaw || '').replace(/^\.+/, '').toLowerCase();
        if (!cmdName) continue;

        const commands = loadCommands();

        if (
            cmdName === 'menu' ||
            cmdName === 'fahdii' ||
            cmdName === 'help' ||
            cmdName === 'list' ||
            cmdName === 'allmenu'
        ) {
            await sendButtonMenu(safeSock, msg, commands);
            continue;
        }

        const target =
            commands.get(cmdName) ||
            Array.from(commands.values()).find((c) => c.aliases.includes(cmdName));

        if (!target) continue;

        try {
            await target.execute({
                sock: safeSock,
                msg,
                from: msg.key.remoteJid,
                sender: msg.key.participant || msg.key.remoteJid,
                isOwner,
                args,
                fullText: body,
                commands
            });
        } catch (err) {
            console.error(`[EXEC ERROR] .${cmdName}:`, err.message);
        }
    }
}

module.exports = {
    loadCommands,
    handleIncomingMessages,
    handleIncomingCalls,
    attachAntiCallListener,
    sendConnectMessage,
    PREFIX
};

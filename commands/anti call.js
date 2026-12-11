const fs = require('fs');
const path = require('path');
const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { SESSIONS_DIR } = require('../railwayStorage');

const pendingCallPrompts = new Map();
const warnedCallers = new Map();

// Modes: 'block' | 'cut' | 'cut_msg' | 'off'
const VALID_MODES = new Set(['block', 'cut', 'cut_msg', 'off']);

function getSessionPhone(sock) {
    const rawId = sock?.user?.id || sock?.authState?.creds?.me?.id || '';
    return rawId.split(':')[0].split('@')[0].replace(/[^0-9]/g, '') || 'default';
}

function getAntiCallFile(phone) {
    const dir = path.join(SESSIONS_DIR, phone);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'anticall.json');
}

function getAntiCallMode(phone) {
    try {
        const file = getAntiCallFile(phone);
        if (fs.existsSync(file)) {
            const data = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (VALID_MODES.has(data.mode)) return data.mode;
            if (typeof data.enabled === 'boolean') return data.enabled ? 'cut_msg' : 'off';
        }
    } catch (_) {}
    return 'off';
}

function setAntiCallMode(phone, mode) {
    const cleanMode = VALID_MODES.has(mode) ? mode : 'off';
    fs.writeFileSync(
        getAntiCallFile(phone),
        JSON.stringify(
            {
                mode: cleanMode,
                enabled: cleanMode !== 'off',
                updatedAt: Date.now()
            },
            null,
            2
        ),
        'utf8'
    );
    return cleanMode;
}

function formatModeLabel(mode) {
    if (mode === 'block') return 'Block 🚫';
    if (mode === 'cut') return 'Cut 📵';
    if (mode === 'cut_msg') return 'Cut and msg 💬📵';
    return 'Off 🔴';
}

function parseChoiceToMode(input) {
    const val = String(input || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (
        val === '1' ||
        val === 'block' ||
        val === 'anticall_block'
    ) {
        return 'block';
    }
    if (
        val === '2' ||
        val === 'cut' ||
        val === 'reject' ||
        val === 'anticall_cut'
    ) {
        return 'cut';
    }
    if (
        val === '3' ||
        val === 'cut and msg' ||
        val === 'cut_msg' ||
        val === 'cutmsg' ||
        val === 'msg' ||
        val === 'anticall_cut_msg'
    ) {
        return 'cut_msg';
    }
    if (
        val === '4' ||
        val === 'off' ||
        val === 'disable' ||
        val === 'anticall_off'
    ) {
        return 'off';
    }
    return null;
}

function getQuotedId(msg) {
    const m = msg?.message;
    if (!m) return null;
    const inner =
        m.ephemeralMessage?.message ||
        m.viewOnceMessage?.message ||
        m.viewOnceMessageV2?.message ||
        m;
    return (
        inner.extendedTextMessage?.contextInfo?.stanzaId ||
        inner.buttonsResponseMessage?.contextInfo?.stanzaId ||
        inner.interactiveResponseMessage?.contextInfo?.stanzaId ||
        null
    );
}

async function sendCallOptionsPrompt(sock, from, msg, currentMode) {
    const text =
        `┏━━━━━━━━━━━━━━━━━━━━━━┓\n` +
        `┃    📵 *ᴀɴᴛɪ-ᴄᴀʟʟ*    ┃\n` +
        `┗━━━━━━━━━━━━━━━━━━━━━━┛\n\n` +
        `> *ᴄᴜʀʀᴇɴᴛ:* *${formatModeLabel(currentMode)}*\n\n` +
        `Reply to this message with:\n` +
        `• *1* ➔ *Block*\n` +
        `• *2* ➔ *Cut*\n` +
        `• *3* ➔ *Cut and msg*\n` +
        `• *4* ➔ *Off*`;

    try {
        return await sock.sendMessage(
            from,
            {
                text,
                footer: '⚡ ꜰᴀʜᴅɪɪ x ᴍᴅ • Reply 1, 2, 3 or 4',
                buttons: [
                    { buttonId: 'anticall_block', buttonText: { displayText: 'Block' }, type: 1 },
                    { buttonId: 'anticall_cut', buttonText: { displayText: 'Cut' }, type: 1 },
                    { buttonId: 'anticall_cut_msg', buttonText: { displayText: 'Cut and msg' }, type: 1 },
                    { buttonId: 'anticall_off', buttonText: { displayText: 'Off' }, type: 1 }
                ],
                headerType: 1
            },
            { quoted: msg }
        );
    } catch (_) {
        return await sock.sendMessage(from, { text }, { quoted: msg });
    }
}

function shouldSendCooldownMsg(phone, callerJid) {
    const key = `${phone}:${callerJid}`;
    const last = warnedCallers.get(key) || 0;
    const now = Date.now();
    if (now - last < 60000) return false;
    warnedCallers.set(key, now);
    return true;
}

async function handleCall(sock, call) {
    if (!call) return;
    const isOffer = call.status === 'offer' || call.isOffer === true;
    if (!isOffer) return;

    const phone = getSessionPhone(sock);
    const mode = getAntiCallMode(phone);
    if (mode === 'off') return;

    const rawCaller = call.from || call.chatId || call.callerPn || call.caller;
    const callerJid = rawCaller ? jidNormalizedUser(rawCaller) : null;
    const callId = call.id;

    // Reject / Cut incoming call
    if (callId && callerJid && typeof sock.rejectCall === 'function') {
        try {
            await sock.rejectCall(callId, callerJid);
        } catch (_) {}
    }

    if (!callerJid) return;

    if (mode === 'cut_msg') {
        if (shouldSendCooldownMsg(phone, callerJid)) {
            try {
                await sock.sendMessage(callerJid, {
                    text:
                        `📵 *ᴀɴᴛɪ-ᴄᴀʟʟ ᴀᴄᴛɪᴠᴇ*\n\n` +
                        `> *ꜰᴀʜᴅɪɪ x ᴍᴅ* ᴅᴏᴇꜱ ɴᴏᴛ ᴀᴄᴄᴇᴘᴛ ᴄᴀʟʟꜱ.\n` +
                        `> _ᴘʟᴇᴀꜱᴇ ꜱᴇɴᴅ ᴀ ᴛᴇxᴛ ᴍᴇꜱꜱᴀɢᴇ ɪɴꜱᴛᴇᴀᴅ._`
                });
            } catch (_) {}
        }
    }

    if (mode === 'block' && typeof sock.updateBlockStatus === 'function') {
        try {
            await sock.updateBlockStatus(callerJid, 'block');
        } catch (_) {}
    }
}

async function handleAntiCallReply(sock, msg, body, isOwner) {
    if (!isOwner) return false;

    const selectedMode = parseChoiceToMode(body);
    if (!selectedMode) return false;

    const quotedId = getQuotedId(msg);
    const entry =
        (quotedId && pendingCallPrompts.get(quotedId)) ||
        Array.from(pendingCallPrompts.values()).pop();

    if (!entry) return false;

    const phone = entry.phone || getSessionPhone(sock);
    const saved = setAntiCallMode(phone, selectedMode);
    if (quotedId) pendingCallPrompts.delete(quotedId);

    await sock.sendMessage(
        msg.key.remoteJid,
        {
            text:
                `✅ *ᴀɴᴛɪ-ᴄᴀʟʟ ᴜᴘᴅᴀᴛᴇᴅ*\n\n` +
                `> *ᴍᴏᴅᴇ:* *${formatModeLabel(saved)}*`
        },
        { quoted: msg }
    );

    return true;
}

module.exports = {
    name: 'anticall',
    aliases: ['callblock', 'rejectcall', 'nocall'],
    category: 'OWNER',
    description: 'Anti-call controller with Block, Cut, Cut and msg, and Off options',
    getAntiCallMode,
    setAntiCallMode,
    handleCall,
    handleAntiCallReply,
    pendingCallPrompts,
    async execute({ sock, msg, from, isOwner, args }) {
        if (!isOwner) {
            return await sock.sendMessage(
                from,
                { text: '🚫 *ᴏɴʟʏ ʙᴏᴛ ᴏᴡɴᴇʀ ᴄᴀɴ ᴄʜᴀɴɢᴇ ᴀɴᴛɪ-ᴄᴀʟʟ*' },
                { quoted: msg }
            );
        }

        const phone = getSessionPhone(sock);
        const joinedArg = (args || []).join(' ').trim();
        const directMode = parseChoiceToMode(joinedArg);

        if (directMode) {
            const saved = setAntiCallMode(phone, directMode);
            return await sock.sendMessage(
                from,
                {
                    text:
                        `✅ *ᴀɴᴛɪ-ᴄᴀʟʟ ᴜᴘᴅᴀᴛᴇᴅ*\n\n` +
                        `> *ᴍᴏᴅᴇ:* *${formatModeLabel(saved)}*`
                },
                { quoted: msg }
            );
        }

        const currentMode = getAntiCallMode(phone);
        const sent = await sendCallOptionsPrompt(sock, from, msg, currentMode);

        if (sent?.key?.id) {
            pendingCallPrompts.set(sent.key.id, {
                phone,
                expiresAt: Date.now() + 180000
            });
            setTimeout(() => pendingCallPrompts.delete(sent.key.id), 180000);
        }
    }
};

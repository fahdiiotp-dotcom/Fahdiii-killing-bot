const fs = require('fs');
const path = require('path');
const { SESSIONS_DIR } = require('../railwayStorage');

const pendingModePrompts = new Map();

function getSessionPhone(sock) {
    const rawId = sock?.user?.id || '';
    return rawId.split(':')[0].split('@')[0].replace(/[^0-9]/g, '') || 'default';
}

function getModeFile(phone) {
    const dir = path.join(SESSIONS_DIR, phone);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'mode.json');
}

function getBotMode(phone) {
    try {
        const file = getModeFile(phone);
        if (fs.existsSync(file)) {
            const data = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (data.mode === 'private' || data.mode === 'public') {
                return data.mode;
            }
        }
    } catch (_) {}
    return 'public';
}

function setBotMode(phone, mode) {
    const cleanMode = mode === 'private' ? 'private' : 'public';
    fs.writeFileSync(
        getModeFile(phone),
        JSON.stringify({ mode: cleanMode, updatedAt: Date.now() }, null, 2),
        'utf8'
    );
    return cleanMode;
}

async function sendModePrompt(sock, from, msg, currentMode) {
    const statusBadge = currentMode === 'private' ? 'PRIVATE 🔒' : 'PUBLIC 🌐';
    const text =
        `┏━━━━━━━━━━━━━━━━━━━━━━┓\n` +
        `┃   ⚙️ *ʙᴏᴛ ᴍᴏᴅᴇ ꜱᴇᴛᴜᴘ*   ┃\n` +
        `┗━━━━━━━━━━━━━━━━━━━━━━┛\n\n` +
        `> *ᴘʟᴇᴀꜱᴇ ꜱᴇʟᴇᴄᴛ ᴍᴏᴅᴇ*\n` +
        `> *ꜱᴛᴀᴛᴜꜱ:* *${statusBadge}*\n\n` +
        `Reply to this message with:\n` +
        `• *1* ➔ 🔒 *PRIVATE* (Owner Only)\n` +
        `• *2* ➔ 🌐 *PUBLIC* (All Users)\n\n` +
        `💡 _Or use: *.mode private* / *.mode public*_`;

    // Try buttons first if supported by socket/client
    try {
        return await sock.sendMessage(
            from,
            {
                text,
                footer: '⚡ ꜰᴀʜᴅɪɪ x ᴍᴅ • Reply 1 or 2',
                buttons: [
                    { buttonId: 'mode_private', buttonText: { displayText: '🔒 PRIVATE' }, type: 1 },
                    { buttonId: 'mode_public', buttonText: { displayText: '🌐 PUBLIC' }, type: 1 }
                ],
                headerType: 1
            },
            { quoted: msg }
        );
    } catch (btnErr) {
        console.log('[MODE BTN FALLBACK]', btnErr?.message || btnErr);
    }

    // Guaranteed text prompt fallback
    return await sock.sendMessage(from, { text }, { quoted: msg });
}

module.exports = {
    name: 'mode',
    aliases: ['botmode', 'setmode'],
    category: 'OWNER',
    description: 'Switch bot mode between Private and Public',
    getBotMode,
    setBotMode,
    pendingModePrompts,
    async execute({ sock, msg, from, isOwner, args }) {
        try {
            if (!isOwner) {
                return await sock.sendMessage(
                    from,
                    { text: '🚫 *ᴏɴʟʏ ʙᴏᴛ ᴏᴡɴᴇʀ ᴄᴀɴ ᴄʜᴀɴɢᴇ ᴍᴏᴅᴇ*' },
                    { quoted: msg }
                );
            }

            const phone = getSessionPhone(sock);
            const arg = String(args?.[0] || '').trim().toLowerCase();

            if (arg === 'private' || arg === 'public') {
                const updated = setBotMode(phone, arg);
                const badge = updated === 'private' ? 'PRIVATE 🔒' : 'PUBLIC 🌐';
                return await sock.sendMessage(
                    from,
                    {
                        text:
                            `✅ *ꜰᴀʜᴅɪɪ x ᴍᴅ ᴍᴏᴅᴇ ᴜᴘᴅᴀᴛᴇᴅ*\n\n` +
                            `> *ꜱᴛᴀᴛᴜꜱ:* *${badge}*`
                    },
                    { quoted: msg }
                );
            }

            const currentMode = getBotMode(phone);
            const sent = await sendModePrompt(sock, from, msg, currentMode);

            if (sent?.key?.id) {
                pendingModePrompts.set(sent.key.id, {
                    phone,
                    expiresAt: Date.now() + 180000
                });
                setTimeout(() => pendingModePrompts.delete(sent.key.id), 180000);
            }
        } catch (err) {
            console.error('[MODE CMD ERROR]', err);
            try {
                await sock.sendMessage(
                    from,
                    { text: `⚠️ *Mode error:* ${err?.message || 'Unknown error'}` },
                    { quoted: msg }
                );
            } catch (_) {}
        }
    }
};

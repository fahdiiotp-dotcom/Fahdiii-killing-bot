const { generateWAMessageFromContent, proto } = require('@whiskeysockets/baileys');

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

function unwrapInnerMessage(rawMsg) {
    if (!rawMsg) return null;
    return (
        rawMsg.ephemeralMessage?.message ||
        rawMsg.viewOnceMessage?.message ||
        rawMsg.viewOnceMessageV2?.message ||
        rawMsg.documentWithCaptionMessage?.message ||
        rawMsg
    );
}

function getQuotedContext(msg) {
    const inner = unwrapInnerMessage(msg?.message);
    return (
        inner?.extendedTextMessage?.contextInfo ||
        inner?.imageMessage?.contextInfo ||
        inner?.videoMessage?.contextInfo ||
        inner?.stickerMessage?.contextInfo ||
        inner?.documentMessage?.contextInfo ||
        null
    );
}

function extractInviteCode(text) {
    const str = String(text || '').trim();
    const match = str.match(/(?:https?:\/\/)?(?:chat\.)?whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{15,35})/i);
    if (match && match[1]) return match[1];
    if (/^[A-Za-z0-9_-]{20,26}$/.test(str)) return str;
    return null;
}

function normalizeJid(raw) {
    if (!raw) return null;
    const str = String(raw).trim();
    if (
        str.endsWith('@s.whatsapp.net') ||
        str.endsWith('@g.us') ||
        str.endsWith('@newsletter') ||
        str.endsWith('@lid')
    ) {
        return str;
    }
    const digits = str.replace(/\D/g, '');
    return digits ? `${digits}@s.whatsapp.net` : null;
}

function extractNewsletterJid(msg, args, fullText) {
    const rawArg =
        (Array.isArray(args) && args.length > 0 ? args.join(' ') : '') ||
        String(fullText || '').replace(/^\S+\s*/, '');
    const trimmed = String(rawArg || '').trim();

    if (trimmed.endsWith('@newsletter')) {
        return trimmed;
    }

    const linkMatch = trimmed.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
    if (linkMatch) {
        return `${linkMatch[1]}@newsletter`;
    }

    const ctx = getQuotedContext(msg);
    const forwardedNewsletter =
        ctx?.forwardedNewsletterMessageInfo?.newsletterJid ||
        ctx?.newsletterJid ||
        null;
    if (forwardedNewsletter) {
        return forwardedNewsletter;
    }

    if (String(msg?.key?.remoteJid || '').endsWith('@newsletter')) {
        return msg.key.remoteJid;
    }

    return null;
}

function resolveUserJid(msg, args, fullText) {
    const ctx = getQuotedContext(msg);
    const mentioned = ctx?.mentionedJid?.[0];
    if (mentioned) return normalizeJid(mentioned);

    const quotedParticipant = ctx?.participant;
    if (quotedParticipant) return normalizeJid(quotedParticipant);

    const rawArg =
        (Array.isArray(args) && args.length > 0 ? args.join(' ') : '') ||
        String(fullText || '').replace(/^\S+\s*/, '');
    const normalizedArg = normalizeJid(rawArg);
    if (normalizedArg && !normalizedArg.endsWith('@g.us') && !normalizedArg.endsWith('@newsletter')) {
        return normalizedArg;
    }

    const remoteJid = msg?.key?.remoteJid;
    if (remoteJid && remoteJid.endsWith('@s.whatsapp.net')) {
        return remoteJid;
    }

    return normalizeJid(remoteJid);
}

async function resolveGroupInfoFromInvite(sock, inviteCode) {
    if (typeof sock.groupGetInviteInfo === 'function') {
        const info = await sock.groupGetInviteInfo(inviteCode);
        const jid = info?.id || info?.jid || (info?.gid ? `${info.gid}@g.us` : null);
        return {
            jid,
            subject: info?.subject || ''
        };
    }
    throw new Error('groupGetInviteInfo not supported');
}

async function resolveGroupJid(sock, msg, args, fullText) {
    const rawArg =
        (Array.isArray(args) && args.length > 0 ? args.join(' ') : '') ||
        String(fullText || '').replace(/^\S+\s*/, '');
    const trimmed = String(rawArg || '').trim();

    if (trimmed.endsWith('@g.us')) {
        return { jid: trimmed, subject: '' };
    }

    const inviteCode = extractInviteCode(trimmed);
    if (inviteCode) {
        return await resolveGroupInfoFromInvite(sock, inviteCode);
    }

    const remoteJid = msg?.key?.remoteJid;
    if (remoteJid && remoteJid.endsWith('@g.us')) {
        return { jid: remoteJid, subject: '' };
    }

    const ctx = getQuotedContext(msg);
    const groupRemote = ctx?.remoteJid;
    if (groupRemote && String(groupRemote).endsWith('@g.us')) {
        return { jid: String(groupRemote), subject: '' };
    }

    return null;
}

async function sendWithCopyButton(sock, from, msg, textBody, copyValue) {
    try {
        if (
            typeof generateWAMessageFromContent === 'function' &&
            proto?.Message?.InteractiveMessage &&
            sock?.user?.id
        ) {
            const interactiveMsg = generateWAMessageFromContent(
                from,
                {
                    viewOnceMessage: {
                        message: {
                            messageContextInfo: {
                                deviceListMetadata: {},
                                deviceListMetadataVersion: 2
                            },
                            interactiveMessage: proto.Message.InteractiveMessage.fromObject({
                                body: proto.Message.InteractiveMessage.Body.create({
                                    text: textBody
                                }),
                                nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                                    buttons: [
                                        {
                                            name: 'cta_copy',
                                            buttonParamsJson: JSON.stringify({
                                                display_text: 'Copy JID',
                                                id: 'copy_jid_btn',
                                                copy_code: String(copyValue || '')
                                            })
                                        }
                                    ]
                                })
                            })
                        }
                    }
                },
                { quoted: msg, userJid: sock.user.id }
            );

            await sock.relayMessage(from, interactiveMsg.message, {
                messageId: interactiveMsg.key.id
            });
            return;
        }
    } catch (_) {}

    await sock.sendMessage(from, { text: textBody }, { quoted: msg });
}

async function runJidCommand({ sock, msg, from, args, fullText }) {
    const firstToken = String(fullText || '')
        .trim()
        .split(/\s+/)[0]
        .replace(/^[./!#]+/, '')
        .toLowerCase();

    const rawArg =
        (Array.isArray(args) && args.length > 0 ? args.join(' ') : '') ||
        String(fullText || '').replace(/^\S+\s*/, '');
    const trimmedArg = String(rawArg || '').trim();

    // 1. CHANNEL JID (.chjid)
    if (firstToken === 'chjid' || firstToken === 'channeljid') {
        const chJid = extractNewsletterJid(msg, args, fullText);

        if (!chJid) {
            await sock.sendMessage(
                from,
                {
                    text:
                        `┌ *${toSmallCaps('channel jid')}*\n` +
                        `│ *${toSmallCaps('usage')}:* .ᴄʜᴊɪᴅ <ᴄʜᴀɴɴᴇʟ ʟɪɴᴋ / @ɴᴇᴡꜱʟᴇᴛᴛᴇʀ>\n` +
                        `└ *${toSmallCaps('tip')}:* ꜰᴏʀᴡᴀʀᴅᴇᴅ ᴄʜᴀɴɴᴇʟ ᴍꜱɢ ᴘᴀʀ ʀᴇᴘʟʏ ᴋᴀʀᴇɪɴ`
                },
                { quoted: msg }
            );
            return;
        }

        let resolvedJid = chJid;
        let titleText = '';
        try {
            if (typeof sock.newsletterMetadata === 'function') {
                const codeOrJid = chJid.endsWith('@newsletter')
                    ? chJid
                    : chJid.replace(/@newsletter$/, '');
                const meta = await sock.newsletterMetadata(
                    chJid.endsWith('@newsletter') ? 'jid' : 'invite',
                    codeOrJid
                );
                resolvedJid = meta?.id || chJid;
                const name = meta?.name || meta?.thread_metadata?.name?.text || '';
                titleText = name ? `│ *${toSmallCaps('name')}:* ${name}\n` : '';
            }
        } catch (_) {}

        const outText =
            `┌ *${toSmallCaps('channel jid')}*\n` +
            titleText +
            `│ *${toSmallCaps('jid')}:* ${resolvedJid}\n` +
            `└ *${toSmallCaps('dev')}:* ꜰᴀʜᴅɪɪ ᴅᴇᴠ`;

        await sendWithCopyButton(sock, from, msg, outText, resolvedJid);
        return;
    }

    // 2. GROUP JID (.gjid یا .jid کے آگے گروپ لنک)
    const inviteCode = extractInviteCode(trimmedArg);
    if (firstToken === 'gjid' || firstToken === 'groupjid' || inviteCode) {
        try {
            const gInfo = await resolveGroupJid(sock, msg, args, fullText);

            if (!gInfo?.jid) {
                await sock.sendMessage(
                    from,
                    {
                        text:
                            `┌ *${toSmallCaps('group jid')}*\n` +
                            `└ *${toSmallCaps('info')}:* ɢʀᴏᴜᴘ ᴍᴇɪɴ .ɢᴊɪᴅ ʏᴀ ɢʀᴏᴜᴘ ʟɪɴᴋ ᴅᴇɪɴ`
                    },
                    { quoted: msg }
                );
                return;
            }

            let subjectLine = gInfo.subject
                ? `│ *${toSmallCaps('group')}:* ${gInfo.subject}\n`
                : '';

            if (!subjectLine && typeof sock.groupMetadata === 'function') {
                try {
                    const meta = await sock.groupMetadata(gInfo.jid);
                    if (meta?.subject) {
                        subjectLine = `│ *${toSmallCaps('group')}:* ${meta.subject}\n`;
                    }
                } catch (_) {}
            }

            const outText =
                `┌ *${toSmallCaps('group jid')}*\n` +
                subjectLine +
                `│ *${toSmallCaps('jid')}:* ${gInfo.jid}\n` +
                `└ *${toSmallCaps('dev')}:* ꜰᴀʜᴅɪɪ ᴅᴇᴠ`;

            await sendWithCopyButton(sock, from, msg, outText, gInfo.jid);
            return;
        } catch (err) {
            await sock.sendMessage(
                from,
                {
                    text:
                        `┌ *${toSmallCaps('group jid error')}*\n` +
                        `└ *${toSmallCaps('info')}:* ${toSmallCaps(err.message)}`
                },
                { quoted: msg }
            );
            return;
        }
    }

    // 3. USER / CHAT JID (.jid)
    const userJid = resolveUserJid(msg, args, fullText) || from;
    const outText =
        `┌ *${toSmallCaps('user jid')}*\n` +
        `│ *${toSmallCaps('jid')}:* ${userJid}\n` +
        `└ *${toSmallCaps('dev')}:* ꜰᴀʜᴅɪɪ ᴅᴇᴠ`;

    await sendWithCopyButton(sock, from, msg, outText, userJid);
}

module.exports = {
    name: 'jid',
    command: ['jid', 'gjid', 'chjid'],
    aliases: ['gjid', 'chjid', 'groupjid', 'channeljid'],
    category: 'TOOLS',
    description: toSmallCaps('get user, group, or channel jid from chat or link'),
    execute: runJidCommand,
    run: runJidCommand
};

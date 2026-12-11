const http = require('http');
const https = require('https');
const { generateWAMessageFromContent, proto } = require('@whiskeysockets/baileys');

const API_URL = 'https://wasifali.biz.id/public_apis/sim-info-api.php';
const requestLog = new Map();
const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS = 5;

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

function buildSearchUrl(searchVal) {
    const cleanBase = String(API_URL || '').trim();
    const urlObj = new URL(cleanBase);
    urlObj.searchParams.set('search', String(searchVal).trim());
    return urlObj;
}

function fetchJson(urlObj, timeoutMs = 25000, redirectsLeft = 3) {
    return new Promise((resolve, reject) => {
        const client = urlObj.protocol === 'http:' ? http : https;

        const req = client.get(
            urlObj,
            {
                headers: {
                    Accept: 'application/json',
                    'User-Agent': 'FAHDII-X-MD/1.0'
                }
            },
            (res) => {
                if (
                    res.statusCode >= 300 &&
                    res.statusCode < 400 &&
                    res.headers.location &&
                    redirectsLeft > 0
                ) {
                    res.resume();
                    try {
                        const nextUrl = new URL(res.headers.location, urlObj);
                        return fetchJson(nextUrl, timeoutMs, redirectsLeft - 1)
                            .then(resolve)
                            .catch(reject);
                    } catch (_) {
                        return reject(new Error('Redirect URL error'));
                    }
                }

                let raw = '';
                res.on('data', (chunk) => {
                    raw += chunk;
                });
                res.on('end', () => {
                    if (res.statusCode >= 400) {
                        return reject(new Error(`HTTP ${res.statusCode}`));
                    }
                    try {
                        resolve(JSON.parse(raw));
                    } catch (_) {
                        reject(new Error('Invalid JSON response'));
                    }
                });
            }
        );

        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error('Request timeout'));
        });
        req.on('error', (err) => reject(err));
    });
}

function cleanValue(val) {
    if (
        val === null ||
        val === undefined ||
        val === '' ||
        String(val).toLowerCase() === 'null'
    ) {
        return null;
    }
    return String(val).trim();
}

function extractQueries(rawInput) {
    const tokens = String(rawInput || '')
        .split(/[\s,;|]+/)
        .map((t) => t.replace(/[-\s]/g, '').trim())
        .filter(Boolean);

    const valid = [];
    for (const tok of tokens) {
        if (/^03\d{9}$/.test(tok) || /^\d{13}$/.test(tok)) {
            if (!valid.includes(tok)) valid.push(tok);
        }
    }
    return valid.slice(0, 5);
}

function buildRecordBox(record, index) {
    const lines = [];
    lines.push(`┌── *${toSmallCaps('record')} ${index + 1}* ──`);

    const priorityKeys = ['name', 'mobile', 'phone', 'number', 'cnic', 'address', 'network', 'operator'];
    const shownKeys = new Set();

    for (const pKey of priorityKeys) {
        for (const [k, raw] of Object.entries(record || {})) {
            if (shownKeys.has(k)) continue;
            if (k.toLowerCase() === pKey) {
                const val = cleanValue(raw);
                if (val && typeof raw !== 'object') {
                    lines.push(`│ *${toSmallCaps(k.replace(/[_-]+/g, ' '))}:* ${val}`);
                    shownKeys.add(k);
                }
            }
        }
    }

    for (const [k, raw] of Object.entries(record || {})) {
        if (shownKeys.has(k)) continue;
        if (['success', 'developer', 'telegram', 'channel', 'status', 'message'].includes(k.toLowerCase())) {
            continue;
        }
        const val = typeof raw === 'object' ? JSON.stringify(raw) : cleanValue(raw);
        if (val) {
            lines.push(`│ *${toSmallCaps(k.replace(/[_-]+/g, ' '))}:* ${val}`);
            shownKeys.add(k);
        }
    }

    lines.push(`└────────────────`);
    return lines.join('\n');
}

function buildPlainCopyText(record, index, queryVal) {
    const lines = [`Record ${index + 1} (${queryVal})`];
    for (const [k, raw] of Object.entries(record || {})) {
        if (['success', 'developer', 'telegram', 'channel'].includes(k.toLowerCase())) continue;
        const val = cleanValue(raw);
        if (val && typeof raw !== 'object') {
            lines.push(`${k}: ${val}`);
        }
    }
    return lines.join('\n');
}

async function sendRecordWithCopyButton(sock, from, msg, boxText, copyPayloadText) {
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
                                    text: boxText
                                }),
                                nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                                    buttons: [
                                        {
                                            name: 'cta_copy',
                                            buttonParamsJson: JSON.stringify({
                                                display_text: 'Copy All',
                                                id: 'copy_all_record',
                                                copy_code: copyPayloadText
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

    await sock.sendMessage(from, { text: boxText }, { quoted: msg });
}

function extractRecordsList(payload) {
    if (!payload) return [];
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload.records)) return payload.records;
    if (Array.isArray(payload.data)) return payload.data;
    if (payload.data && Array.isArray(payload.data.records)) return payload.data.records;
    if (typeof payload === 'object') return [payload];
    return [];
}

module.exports = {
    name: 'sim',
    aliases: ['siminfo', 'numberinfo', 'num', 'cnic'],
    category: 'TOOLS',
    description: 'Lookup Pakistani mobile number or CNIC details in separate boxes',
    async execute({ sock, msg, from, args, fullText }) {
        const rawInput =
            (args && args.length > 0 ? args.join(' ') : '') ||
            String(fullText || '').replace(/^\S+\s*/, '');

        const queries = extractQueries(rawInput);

        if (queries.length === 0) {
            await sock.sendMessage(
                from,
                {
                    text:
                        `┌ *${toSmallCaps('sim / cnic lookup')}*\n` +
                        `│ *${toSmallCaps('single')}:* .ꜱɪᴍ 03001234567\n` +
                        `│ *${toSmallCaps('multi')}:* .ꜱɪᴍ 03001234567 03011234567\n` +
                        `└ *${toSmallCaps('cnic')}:* .ꜱɪᴍ 3520212345671`
                },
                { quoted: msg }
            );
            return;
        }

        const now = Date.now();
        const recent = (requestLog.get(from) || []).filter(
            (timestamp) => now - timestamp < WINDOW_MS
        );
        if (recent.length >= MAX_REQUESTS) {
            await sock.sendMessage(
                from,
                {
                    text:
                        `┌ *${toSmallCaps('rate limit')}*\n` +
                        `└ *${toSmallCaps('info')}:* 1 ᴍɪɴ ʙᴀᴀᴅ ᴛʀʏ ᴋᴀʀᴇɪɴ`
                },
                { quoted: msg }
            );
            return;
        }

        recent.push(now);
        requestLog.set(from, recent);

        try {
            await sock.sendMessage(from, { react: { text: '🔎', key: msg.key } });

            let totalBoxesSent = 0;

            for (const qItem of queries) {
                let data = null;

                try {
                    const targetUrl = buildSearchUrl(qItem);
                    data = await fetchJson(targetUrl, 25000);
                } catch (err) {
                    await sock.sendMessage(
                        from,
                        {
                            text:
                                `┌ *${toSmallCaps('query error')}*\n` +
                                `│ *${toSmallCaps('search')}:* ${qItem}\n` +
                                `└ *${toSmallCaps('info')}:* ${toSmallCaps(err.message)}`
                        },
                        { quoted: msg }
                    );
                    continue;
                }

                if (!data || data.success === false) {
                    await sock.sendMessage(
                        from,
                        {
                            text:
                                `┌ *${toSmallCaps('no record')}*\n` +
                                `│ *${toSmallCaps('search')}:* ${qItem}\n` +
                                `└ *${toSmallCaps('info')}:* ${toSmallCaps(data?.message || data?.error || 'ɴᴏᴛ ꜰᴏᴜɴᴅ')}`
                        },
                        { quoted: msg }
                    );
                    continue;
                }

                const payload = data.data || data.result || data;
                const records = extractRecordsList(payload);

                if (!records.length) {
                    await sock.sendMessage(
                        from,
                        {
                            text:
                                `┌ *${toSmallCaps('no record')}*\n` +
                                `└ *${toSmallCaps('search')}:* ${qItem}`
                        },
                        { quoted: msg }
                    );
                    continue;
                }

                for (let i = 0; i < records.length; i++) {
                    const boxText = buildRecordBox(records[i], i);
                    const copyText = buildPlainCopyText(records[i], i, qItem);
                    await sendRecordWithCopyButton(sock, from, msg, boxText, copyText);
                    totalBoxesSent++;
                    await new Promise((r) => setTimeout(r, 150));
                }
            }

            if (totalBoxesSent > 0) {
                await sock.sendMessage(from, { react: { text: '✅', key: msg.key } });
            } else {
                await sock.sendMessage(from, { react: { text: '❌', key: msg.key } });
            }
        } catch (error) {
            await sock.sendMessage(
                from,
                {
                    text:
                        `┌ *${toSmallCaps('lookup failed')}*\n` +
                        `└ *${toSmallCaps('info')}:* ${toSmallCaps(error.message)}`
                },
                { quoted: msg }
            );
            try {
                await sock.sendMessage(from, { react: { text: '❌', key: msg.key } });
            } catch (_) {}
        }
    }
};

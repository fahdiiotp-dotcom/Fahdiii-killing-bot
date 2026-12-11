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

function measureEventLoopMs() {
    return new Promise((resolve) => {
        const start = process.hrtime.bigint();
        setImmediate(() => {
            const diffMs = Number(process.hrtime.bigint() - start) / 1e6;
            resolve(Math.max(0.1, Number(diffMs.toFixed(1))));
        });
    });
}

function formatUptime() {
    const total = Math.floor(process.uptime());
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${h}h ${m}m ${s}s`;
}

module.exports = {
    name: 'ping',
    aliases: ['p', 'speed', 'latency'],
    category: 'CORE',
    description: 'Check real bot and server latency',
    async execute({ sock, msg, from }) {
        const loopMs = await measureEventLoopMs();
        const sendStart = Date.now();

        const initialText =
            `┌ *${toSmallCaps('ping')}*\n` +
            `│ *${toSmallCaps('status')}:* ᴄʜᴇᴄᴋɪɴɢ...\n` +
            `└ *${toSmallCaps('loop')}:* ${loopMs}ms`;

        let sent = null;
        try {
            sent = await sock.sendMessage(from, { text: initialText }, { quoted: msg });
        } catch (_) {
            return;
        }

        const rttMs = Math.max(1, Date.now() - sendStart);
        const memMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);

        const finalText =
            `┌ *${toSmallCaps('pong')}*\n` +
            `│ *${toSmallCaps('ping')}:* ${rttMs}ms\n` +
            `│ *${toSmallCaps('loop')}:* ${loopMs}ms\n` +
            `│ *${toSmallCaps('ram')}:* ${memMb}MB\n` +
            `└ *${toSmallCaps('uptime')}:* ${formatUptime()}`;

        if (sent?.key && typeof sock.sendMessage === 'function') {
            try {
                await sock.sendMessage(from, {
                    text: finalText,
                    edit: sent.key
                });
                return;
            } catch (_) {}
        }

        try {
            await sock.sendMessage(from, { text: finalText }, { quoted: msg });
        } catch (_) {}
    }
};

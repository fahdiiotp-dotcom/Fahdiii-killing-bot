const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

let jpegJs = null;
try {
    jpegJs = require('jpeg-js');
} catch (_) {}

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

const FONT_5X7 = {
    ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
    '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
    '"': ['01010', '01010', '00000', '00000', '00000', '00000', '00000'],
    '#': ['01010', '11111', '01010', '11111', '01010', '00000', '00000'],
    '$': ['01110', '10100', '01110', '00101', '11110', '00100', '00000'],
    '%': ['11001', '11010', '00100', '01011', '10011', '00000', '00000'],
    '&': ['01100', '10010', '01100', '10101', '10010', '00000', '00000'],
    "'": ['00100', '00100', '00000', '00000', '00000', '00000', '00000'],
    '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
    ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
    '*': ['00000', '10101', '01110', '11111', '01110', '10101', '00000'],
    '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
    ',': ['00000', '00000', '00000', '00000', '00100', '00100', '01000'],
    '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
    '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
    '/': ['00001', '00010', '00100', '01000', '10000', '00000', '00000'],
    '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
    '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
    '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
    '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
    '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
    '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
    '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
    '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
    ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
    ';': ['00000', '01100', '01100', '00000', '01100', '01100', '01000'],
    '<': ['00010', '00100', '01000', '10000', '01000', '00100', '00010'],
    '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
    '>': ['01000', '00100', '00010', '00001', '00010', '00100', '01000'],
    '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
    '@': ['01110', '10001', '10111', '10101', '10111', '10000', '01110'],
    'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
    'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
    'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
    'D': ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
    'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
    'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
    'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
    'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
    'I': ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
    'J': ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
    'K': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
    'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
    'M': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
    'N': ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
    'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
    'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
    'Q': ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
    'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
    'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
    'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
    'U': ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
    'V': ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
    'W': ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
    'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
    'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
    'Z': ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
    '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
    '\\': ['10000', '01000', '00100', '00010', '00001', '00000', '00000'],
    ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
    '^': ['00100', '01010', '10001', '00000', '00000', '00000', '00000'],
    '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
    '`': ['01000', '00100', '00000', '00000', '00000', '00000', '00000']
};

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowStart = y * (stride + 1);
        raw[rowStart] = 0;
        rgba.copy(raw, rowStart + 1, y * stride, y * stride + stride);
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const idat = zlib.deflateSync(raw, { level: 6 });
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

function sanitizeAsciiLabel(str, fallback = 'GENERAL') {
    const cleaned = String(str || '')
        .replace(/[^\x20-\x7E]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || fallback;
}

function decodePngToRgba(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 33) return null;
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) {
        if (buf[i] !== sig[i]) return null;
    }

    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    const idatParts = [];

    while (offset + 8 <= buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.toString('ascii', offset + 4, offset + 8);
        const dataStart = offset + 8;
        const dataEnd = dataStart + len;
        if (dataEnd + 4 > buf.length) break;
        const chunkData = buf.subarray(dataStart, dataEnd);

        if (type === 'IHDR') {
            width = chunkData.readUInt32BE(0);
            height = chunkData.readUInt32BE(4);
            bitDepth = chunkData[8];
            colorType = chunkData[9];
        } else if (type === 'IDAT') {
            idatParts.push(chunkData);
        } else if (type === 'IEND') {
            break;
        }
        offset = dataEnd + 4;
    }

    if (!width || !height || bitDepth !== 8) return null;
    const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : null;
    if (!channels) return null;

    let raw;
    try {
        raw = zlib.inflateSync(Buffer.concat(idatParts));
    } catch (_) {
        return null;
    }

    const stride = width * channels;
    if (raw.length < (stride + 1) * height) return null;

    const out = Buffer.alloc(width * height * 4);
    const prevRow = Buffer.alloc(stride);
    const curRow = Buffer.alloc(stride);

    const paeth = (a, b, c) => {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        if (pa <= pb && pa <= pc) return a;
        if (pb <= pc) return b;
        return c;
    };

    for (let y = 0; y < height; y++) {
        const filterType = raw[y * (stride + 1)];
        const rowOffset = y * (stride + 1) + 1;

        for (let i = 0; i < stride; i++) {
            const x = raw[rowOffset + i];
            const a = i >= channels ? curRow[i - channels] : 0;
            const b = prevRow[i];
            const c = i >= channels ? prevRow[i - channels] : 0;

            let val = x;
            if (filterType === 1) val = (x + a) & 0xff;
            else if (filterType === 2) val = (x + b) & 0xff;
            else if (filterType === 3) val = (x + ((a + b) >> 1)) & 0xff;
            else if (filterType === 4) val = (x + paeth(a, b, c)) & 0xff;
            curRow[i] = val;
        }

        for (let x = 0; x < width; x++) {
            const srcIdx = x * channels;
            const dstIdx = (y * width + x) * 4;
            out[dstIdx] = curRow[srcIdx];
            out[dstIdx + 1] = curRow[srcIdx + 1];
            out[dstIdx + 2] = curRow[srcIdx + 2];
            out[dstIdx + 3] = channels === 4 ? curRow[srcIdx + 3] : 255;
        }

        curRow.copy(prevRow);
    }

    return { width, height, rgba: out };
}

function decodeJpegViaFfmpeg(buf) {
    let tmpIn = '';
    let tmpOut = '';
    try {
        const stamp = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        tmpIn = path.join(os.tmpdir(), `fahdii_dp_${stamp}.jpg`);
        tmpOut = path.join(os.tmpdir(), `fahdii_dp_${stamp}.png`);
        fs.writeFileSync(tmpIn, buf);

        execFileSync('ffmpeg', ['-y', '-i', tmpIn, '-vf', 'scale=128:128', tmpOut], {
            stdio: 'ignore',
            timeout: 5000
        });

        if (fs.existsSync(tmpOut)) {
            const pngBuf = fs.readFileSync(tmpOut);
            return decodePngToRgba(pngBuf);
        }
    } catch (_) {
    } finally {
        try { if (tmpIn && fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch (_) {}
        try { if (tmpOut && fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch (_) {}
    }
    return null;
}

function decodeImageToRgba(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 8) return null;

    if (buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71) {
        return decodePngToRgba(buf);
    }

    if (buf[0] === 0xff && buf[1] === 0xd8) {
        if (jpegJs) {
            try {
                const decoded = jpegJs.decode(buf, { useTArray: true });
                if (decoded && decoded.width > 0 && decoded.height > 0 && decoded.data) {
                    return {
                        width: decoded.width,
                        height: decoded.height,
                        rgba: Buffer.from(decoded.data)
                    };
                }
            } catch (_) {}
        }
        return decodeJpegViaFfmpeg(buf);
    }

    return null;
}

class Canvas2D {
    constructor(width, height, bgHex = '#120e06') {
        this.width = width;
        this.height = height;
        this.rgba = Buffer.alloc(width * height * 4);
        this.fillRect(0, 0, width, height, bgHex);
    }

    static parseHex(hex) {
        const clean = String(hex || '#000000').replace('#', '');
        if (clean.length === 8) {
            return [
                parseInt(clean.slice(0, 2), 16),
                parseInt(clean.slice(2, 4), 16),
                parseInt(clean.slice(4, 6), 16),
                parseInt(clean.slice(6, 8), 16)
            ];
        }
        return [
            parseInt(clean.slice(0, 2), 16),
            parseInt(clean.slice(2, 4), 16),
            parseInt(clean.slice(4, 6), 16),
            255
        ];
    }

    blendPixel(x, y, r, g, b, a) {
        if (x < 0 || y < 0 || x >= this.width || y >= this.height || a <= 0) return;
        const idx = (y * this.width + x) * 4;
        if (a >= 255) {
            this.rgba[idx] = r;
            this.rgba[idx + 1] = g;
            this.rgba[idx + 2] = b;
            this.rgba[idx + 3] = 255;
            return;
        }
        const alpha = a / 255;
        const inv = 1 - alpha;
        this.rgba[idx] = Math.round(r * alpha + this.rgba[idx] * inv);
        this.rgba[idx + 1] = Math.round(g * alpha + this.rgba[idx + 1] * inv);
        this.rgba[idx + 2] = Math.round(b * alpha + this.rgba[idx + 2] * inv);
        this.rgba[idx + 3] = Math.min(255, Math.round(a + this.rgba[idx + 3] * inv));
    }

    fillRect(x, y, w, h, hex) {
        const [r, g, b, a] = Canvas2D.parseHex(hex);
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(this.width, Math.ceil(x + w));
        const y1 = Math.min(this.height, Math.ceil(y + h));
        for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
                this.blendPixel(px, py, r, g, b, a);
            }
        }
    }

    strokeRect(x, y, w, h, hex, thickness = 1) {
        for (let t = 0; t < thickness; t++) {
            this.fillRect(x + t, y + t, w - t * 2, 1, hex);
            this.fillRect(x + t, y + h - 1 - t, w - t * 2, 1, hex);
            this.fillRect(x + t, y + t, 1, h - t * 2, hex);
            this.fillRect(x + w - 1 - t, y + t, 1, h - t * 2, hex);
        }
    }

    drawText(text, x, y, hex = '#f5d27a', scale = 2) {
        const upper = String(text || '').toUpperCase();
        const [r, g, b, a] = Canvas2D.parseHex(hex);
        let cursorX = Math.floor(x);
        const startY = Math.floor(y);

        for (let i = 0; i < upper.length; i++) {
            const ch = upper[i];
            const glyph = FONT_5X7[ch] || FONT_5X7['?'];
            for (let row = 0; row < 7; row++) {
                const bits = glyph[row];
                for (let col = 0; col < 5; col++) {
                    if (bits[col] === '1') {
                        for (let sy = 0; sy < scale; sy++) {
                            for (let sx = 0; sx < scale; sx++) {
                                this.blendPixel(
                                    cursorX + col * scale + sx,
                                    startY + row * scale + sy,
                                    r,
                                    g,
                                    b,
                                    a
                                );
                            }
                        }
                    }
                }
            }
            cursorX += (5 + 1) * scale;
        }
    }

    drawUserAvatar(x, y, size, dpBuffer, userName) {
        this.fillRect(x, y, size, size, '#241908');
        const decoded = dpBuffer ? decodeImageToRgba(dpBuffer) : null;

        if (decoded && decoded.width > 0 && decoded.height > 0) {
            for (let py = 0; py < size; py++) {
                const sy = Math.min(decoded.height - 1, Math.floor((py * decoded.height) / size));
                for (let px = 0; px < size; px++) {
                    const sx = Math.min(decoded.width - 1, Math.floor((px * decoded.width) / size));
                    const idx = (sy * decoded.width + sx) * 4;
                    this.blendPixel(
                        x + px,
                        y + py,
                        decoded.rgba[idx],
                        decoded.rgba[idx + 1],
                        decoded.rgba[idx + 2],
                        decoded.rgba[idx + 3]
                    );
                }
            }
        } else {
            const initials = sanitizeAsciiLabel(userName, 'FD')
                .split(/\s+/)
                .map((w) => w[0] || '')
                .join('')
                .slice(0, 2)
                .toUpperCase() || 'FD';
            this.drawText(initials, x + 14, y + Math.floor(size / 2) - 10, '#f8d881', 3);
        }

        this.strokeRect(x, y, size, size, '#e2b448', 2);
    }

    drawProgressBar(x, y, w, h, pct, fillHex = '#e0b349', trackHex = '#261c09') {
        const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
        this.fillRect(x, y, w, h, trackHex);
        const fillW = Math.round((w * clamped) / 100);
        if (fillW > 0) {
            this.fillRect(x, y, fillW, h, fillHex);
        }
        this.strokeRect(x, y, w, h, '#8c6920', 1);
    }

    toPngBuffer() {
        return encodePng(this.width, this.height, this.rgba);
    }
}

function normalizeJidForDp(rawJid) {
    const s = String(rawJid || '').trim();
    if (!s) return '';
    if (s.includes('@g.us')) return s;
    const userPart = s.split('@')[0].split(':')[0].replace(/\D/g, '');
    return userPart ? `${userPart}@s.whatsapp.net` : s;
}

async function fetchUserDpBuffer(sock, msg, from) {
    const candidates = [];
    if (msg?.key?.participant) candidates.push(msg.key.participant);
    if (msg?.participant) candidates.push(msg.participant);
    if (msg?.key?.fromMe && sock?.user?.id) candidates.push(sock.user.id);
    if (from && !String(from).endsWith('@g.us')) candidates.push(from);
    if (sock?.user?.id) candidates.push(sock.user.id);

    if (!sock || typeof sock.profilePictureUrl !== 'function') {
        return null;
    }

    for (const raw of candidates) {
        const jid = normalizeJidForDp(raw);
        if (!jid) continue;
        try {
            const picUrl = await sock.profilePictureUrl(jid, 'image');
            if (!picUrl || typeof fetch !== 'function') continue;

            const resp = await fetch(picUrl);
            if (!resp || !resp.ok) continue;

            const buf = Buffer.from(await resp.arrayBuffer());
            if (decodeImageToRgba(buf)) {
                return buf;
            }
        } catch (_) {}
    }

    return null;
}

function loadCommandsSummary() {
    const commandsDir = path.join(__dirname);
    const grouped = {};
    let total = 0;

    if (!fs.existsSync(commandsDir)) {
        return { grouped, total };
    }

    const files = fs
        .readdirSync(commandsDir)
        .filter((f) => f.endsWith('.js') && f !== 'menu2.js');

    for (const file of files) {
        try {
            const mod = require(path.join(commandsDir, file));
            const rawName = String(mod?.name || file.replace(/\.js$/i, '')).trim();
            const cmdName = sanitizeAsciiLabel(rawName, file.replace(/\.js$/i, ''));
            if (!cmdName) continue;

            const rawCat = sanitizeAsciiLabel(mod?.category || 'TOOLS', 'TOOLS');
            const catKey = rawCat.toLowerCase();

            if (!grouped[catKey]) {
                grouped[catKey] = {
                    label: rawCat,
                    commands: []
                };
            }

            if (!grouped[catKey].commands.includes(cmdName)) {
                grouped[catKey].commands.push(cmdName);
                total += 1;
            }
        } catch (err) {
            console.log(`[menu2 load skip ${file}]:`, err.message);
        }
    }

    return { grouped, total };
}

function formatUptime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function measureCategoriesBlockHeight(categories) {
    let h = 96;
    categories.forEach((cat) => {
        const cmds = cat.commands.length > 0 ? cat.commands : ['NO COMMANDS'];
        h += 34 + cmds.length * 24 + 14;
    });
    return h;
}

function renderAllCommandsByCategoryPng({
    userName,
    userDpBuffer,
    botName,
    timeStr,
    modeStr,
    versionStr,
    prefixStr,
    statusStr,
    ramPercent,
    up24Percent,
    pingStr,
    uptimeStr,
    totalCommands,
    botsCount,
    categories
}) {
    const width = 680;
    const catSectionH = measureCategoriesBlockHeight(categories);

    const catSectionY = 638;
    const footerY = catSectionY + catSectionH + 18;
    const footerH = 44;
    const height = footerY + footerH + 28;

    const c = new Canvas2D(width, height, '#110d06');

    c.strokeRect(18, 18, width - 36, height - 36, '#d9a93c', 3);
    c.strokeRect(26, 26, width - 52, height - 52, '#6d5015', 1);

    let y = 44;
    c.fillRect(44, y, width - 88, 92, '#1c1509');
    c.strokeRect(44, y, width - 88, 92, '#d9a93c', 2);
    c.drawUserAvatar(62, y + 14, 64, userDpBuffer, userName);
    c.drawText('USER PROFILE', 142, y + 18, '#c9a34e', 2);
    c.drawText(sanitizeAsciiLabel(userName, 'FAHDII DEV'), 142, y + 44, '#fff4d4', 3);

    y = 152;
    c.fillRect(44, y, width - 88, 76, '#171209');
    c.strokeRect(44, y, width - 88, 76, '#b88b2a', 2);
    c.drawText('BOT NAME', 66, y + 16, '#c9a34e', 2);
    c.drawText(sanitizeAsciiLabel(botName, 'FAHDII-MD'), 66, y + 40, '#f8d77f', 3);
    c.fillRect(496, y + 22, 120, 32, '#123821');
    c.strokeRect(496, y + 22, 120, 32, '#3ea866', 1);
    c.drawText(statusStr, 514, y + 31, '#a9f2c4', 2);

    y = 246;
    c.fillRect(44, y, width - 88, 186, '#1b1409');
    c.strokeRect(44, y, width - 88, 186, '#9c7522', 2);
    c.drawText('BOT INFO', 66, y + 14, '#f8d77f', 2);
    c.fillRect(66, y + 34, width - 132, 1, '#5e4614');

    const infoRows = [
        `TIME     : ${timeStr}`,
        `MODE     : ${modeStr}`,
        `VERSION  : ${versionStr}`,
        `PREFIX   : ${prefixStr}`,
        `COMMAND  : .MENU2`
    ];
    infoRows.forEach((row, idx) => {
        c.drawText(row, 66, y + 48 + idx * 24, '#f3e5bd', 2);
    });

    y = 450;
    const gap = 12;
    const boxW = (width - 88 - gap * 3) / 4;
    const metricCards = [
        { val: pingStr, lbl: 'PING' },
        { val: uptimeStr, lbl: 'UPTIME' },
        { val: String(totalCommands), lbl: 'COMMANDS' },
        { val: String(botsCount), lbl: 'BOTS' }
    ];
    metricCards.forEach((m, i) => {
        const bx = 44 + i * (boxW + gap);
        c.fillRect(bx, y, boxW, 76, '#1c1509');
        c.strokeRect(bx, y, boxW, 76, '#b88b2a', 2);
        c.drawText(m.val, bx + 12, y + 16, '#f8d77f', 2);
        c.drawText(m.lbl, bx + 12, y + 46, '#c7a65c', 2);
    });

    y = 544;
    c.fillRect(44, y, width - 88, 76, '#181208');
    c.strokeRect(44, y, width - 88, 76, '#9c7522', 2);
    c.drawText(`RAM ${ramPercent}%`, 66, y + 16, '#f3e5bd', 2);
    c.drawProgressBar(175, y + 15, 420, 14, ramPercent, '#e0b349', '#291e09');
    c.drawText(`UP24 ${up24Percent}%`, 66, y + 44, '#a9f2c4', 2);
    c.drawProgressBar(175, y + 43, 420, 14, up24Percent, '#3ea866', '#102e1b');

    c.fillRect(44, catSectionY, width - 88, catSectionH, '#123d23');
    c.strokeRect(44, catSectionY, width - 88, catSectionH, '#3ea866', 2);
    c.drawText('ALL COMMANDS BY CATEGORY', 66, catSectionY + 16, '#ecffef', 3);
    c.drawText('ONE COMMAND PER LINE', 66, catSectionY + 46, '#9fe3b7', 2);
    c.fillRect(66, catSectionY + 68, width - 132, 1, '#2c7849');

    let cy = catSectionY + 82;
    categories.forEach((cat) => {
        const label = sanitizeAsciiLabel(cat.label || cat.key, 'GENERAL').toUpperCase();
        const cmds = cat.commands.length > 0 ? cat.commands : ['NO COMMANDS'];

        c.fillRect(60, cy, width - 120, 30, '#0d2b18');
        c.strokeRect(60, cy, width - 120, 30, '#3ea866', 1);
        c.drawText(`${label} (${cat.commands.length})`, 74, cy + 8, '#f8d77f', 2);
        cy += 34;

        cmds.forEach((cmd) => {
            c.fillRect(68, cy, width - 136, 20, '#081c10');
            c.drawText(`• .${cmd.slice(0, 42)}`, 82, cy + 3, '#e6ffed', 2);
            cy += 24;
        });

        cy += 14;
    });

    c.fillRect(44, footerY, width - 88, footerH, '#1c1509');
    c.strokeRect(44, footerY, width - 88, footerH, '#d9a93c', 2);
    c.drawText('POWERED BY FAHDII DEV', 198, footerY + 15, '#f8d77f', 2);

    return c.toPngBuffer();
}

async function runMenu2Command(ctx = {}) {
    const sock = ctx.sock || ctx.conn;
    const from = ctx.from || ctx.chat || ctx.msg?.key?.remoteJid;
    const msg = ctx.msg || ctx.m || ctx.mek;

    if (!sock || !from) {
        console.log('[menu2] missing sock or from in context');
        return;
    }

    const startTs = Date.now();
    const { grouped, total } = loadCommandsSummary();
    const catKeys = Object.keys(grouped).length > 0 ? Object.keys(grouped) : ['owner', 'group', 'tools'];
    const categories = catKeys.map((key) => ({
        key,
        label: grouped[key]?.label || key,
        commands: grouped[key]?.commands || []
    }));

    const mem = process.memoryUsage();
    const rssMb = Math.round((mem.rss || 0) / 1024 / 1024);
    const ramPercent = Math.min(99, Math.max(5, Math.round((rssMb / 512) * 100)));
    const uptimeSec = process.uptime();
    const up24Percent = Math.min(100, Math.max(1, Math.round((uptimeSec / 86400) * 100)));
    const pingMs = Math.max(1, Date.now() - startTs);

    const senderPushName = String(msg?.pushName || '').trim();
    const userName = sanitizeAsciiLabel(senderPushName, 'FAHDII DEV');
    const userDpBuffer = await fetchUserDpBuffer(sock, msg, from);

    const timeStr = new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
    });

    const pngBuffer = renderAllCommandsByCategoryPng({
        userName,
        userDpBuffer,
        botName: 'FAHDII-MD',
        timeStr,
        modeStr: 'PRIVATE / MD',
        versionStr: '6.0',
        prefixStr: '.',
        statusStr: 'ONLINE',
        ramPercent,
        up24Percent,
        pingStr: `${pingMs}MS`,
        uptimeStr: formatUptime(uptimeSec),
        totalCommands: total,
        botsCount: 1,
        categories
    });

    const caption = `*${toSmallCaps('fahdii md menu')}* • *${toSmallCaps('dev')}:* ꜰᴀʜᴅɪɪ ᴅᴇᴠ`;

    try {
        await sock.sendMessage(
            from,
            {
                image: pngBuffer,
                mimetype: 'image/png',
                caption
            },
            { quoted: msg }
        );
    } catch (err) {
        console.log('[menu2 send image error]:', err.message);
    }
}

module.exports = {
    name: 'menu2',
    command: ['menu2', 'm2'],
    aliases: ['m2'],
    category: 'MAIN',
    description: toSmallCaps('fahdii md all commands by category image menu'),
    execute: runMenu2Command,
    run: runMenu2Command
};

const http = require('http');
const https = require('https');
const { URL } = require('url');

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 32 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, rejectUnauthorized: false });

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function makeProgressBar(percent) {
    const pct = Math.max(0, Math.min(100, Number(percent) || 0));
    const totalBlocks = 10;
    const filled = Math.round((pct / 100) * totalBlocks);
    return '▓'.repeat(filled) + '░'.repeat(totalBlocks - filled);
}

function extractRawTextFromMsg(msg) {
    const m = msg?.message || {};
    return String(
        m.conversation ||
        m.extendedTextMessage?.text ||
        m.imageMessage?.caption ||
        m.videoMessage?.caption ||
        m.buttonsResponseMessage?.selectedButtonId ||
        m.templateButtonReplyMessage?.selectedId ||
        m.listResponseMessage?.singleSelectReply?.selectedRowId ||
        m.ephemeralMessage?.message?.conversation ||
        m.ephemeralMessage?.message?.extendedTextMessage?.text ||
        ''
    ).trim();
}

function resolveTargetInput(args, extra, msg) {
    if (Array.isArray(args) && args.length > 0) {
        const joined = args.join(' ').trim();
        if (joined) return joined;
    }

    if (typeof args === 'string' && args.trim()) {
        const cleaned = args.trim().replace(/^\.?(?:webclone|web\s*clone|wc)\b\s*/i, '').trim();
        if (cleaned) return cleaned;
    }

    if (typeof extra === 'string' && extra.trim()) {
        const cleaned = extra.trim().replace(/^\.?(?:webclone|web\s*clone|wc)\b\s*/i, '').trim();
        if (cleaned) return cleaned;
    }

    const msgText = extractRawTextFromMsg(msg);
    if (msgText) {
        const match = msgText.match(/^\.?(?:webclone|web\s*clone|wc)(?:\s+([\s\S]+))?$/i);
        if (match && match[1]) {
            return match[1].trim();
        }
    }

    return '';
}

function parseTargetUrl(rawInput) {
    const clean = String(rawInput || '')
        .trim()
        .replace(/^<|>$/g, '');
    if (!clean) return null;

    const urlMatch = clean.match(/(https?:\/\/[^\s]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?)/i);
    const candidate = urlMatch ? urlMatch[1] : clean;
    if (!candidate || /\s/.test(candidate)) return null;

    const withScheme = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
    try {
        const parsed = new URL(withScheme);
        if (!['http:', 'https:'].includes(parsed.protocol)) return null;
        if (!parsed.hostname || !parsed.hostname.includes('.')) return null;
        return parsed;
    } catch (_) {
        return null;
    }
}

function toAbsoluteUrl(baseUrl, linkVal) {
    const val = String(linkVal || '').trim();
    if (
        !val ||
        val.startsWith('#') ||
        val.startsWith('data:') ||
        val.startsWith('blob:') ||
        val.startsWith('javascript:') ||
        val.startsWith('mailto:') ||
        val.startsWith('tel:')
    ) {
        return val;
    }
    try {
        return new URL(val, baseUrl).href;
    } catch (_) {
        return val;
    }
}

function extractHtmlSectionFromContent(rawContent, sourceUrl) {
    let content = String(rawContent || '').trim();

    // If raw PHP source tags exist, strip <?php ... ?> blocks while keeping embedded HTML
    content = content.replace(/<\?(?:php|=)?[\s\S]*?\?>/gi, '');

    // Extract <html ...>...</html> if present
    const htmlMatch = content.match(/<html[\s\S]*?<\/html>/i);
    if (htmlMatch && htmlMatch[0]) {
        content = htmlMatch[0];
    } else {
        // Wrap partial HTML fragments into a clean HTML document
        const hasDocStructure = /<!doctype\s+html|<head[\s\S]*?>|<body[\s\S]*?>/i.test(content);
        if (!hasDocStructure) {
            content = [
                '<!DOCTYPE html>',
                '<html lang="en">',
                '<head>',
                '<meta charset="UTF-8">',
                `<meta name="viewport" content="width=device-width, initial-scale=1.0">`,
                `<title>Cloned - ${sourceUrl}</title>`,
                '</head>',
                '<body>',
                content,
                '</body>',
                '</html>'
            ].join('\n');
        }
    }

    return content;
}

function resolveAssetsAndStyles(html, baseUrl) {
    let output = String(html || '');

    output = output.replace(
        /(\b(?:href|src|poster|data-src)\s*=\s*)(["'])([^"']*)\2/gi,
        (match, prefix, quote, urlVal) => {
            const abs = toAbsoluteUrl(baseUrl, urlVal);
            return `${prefix}${quote}${abs}${quote}`;
        }
    );

    output = output.replace(
        /(\bsrcset\s*=\s*)(["'])([^"']*)\2/gi,
        (match, prefix, quote, srcsetVal) => {
            const rewritten = srcsetVal
                .split(',')
                .map((part) => {
                    const trimmed = part.trim();
                    if (!trimmed) return '';
                    const pieces = trimmed.split(/\s+/);
                    pieces[0] = toAbsoluteUrl(baseUrl, pieces[0]);
                    return pieces.join(' ');
                })
                .filter(Boolean)
                .join(', ');
            return `${prefix}${quote}${rewritten}${quote}`;
        }
    );

    output = output.replace(
        /url\(\s*(["']?)([^"')]+)\1\s*\)/gi,
        (match, quote, urlVal) => {
            const abs = toAbsoluteUrl(baseUrl, urlVal);
            return `url(${quote}${abs}${quote})`;
        }
    );

    return output;
}

function collectAssetUrls(html) {
    const found = new Set();
    const regex = /\b(?:href|src|poster|data-src)\s*=\s*["'](https?:\/\/[^"']+)["']/gi;
    let m;
    while ((m = regex.exec(html)) !== null) {
        found.add(m[1]);
        if (found.size >= 40) break;
    }
    return Array.from(found);
}

function fastHeadOrGet(assetUrl, timeoutMs = 2500) {
    return new Promise((resolve) => {
        let parsed;
        try {
            parsed = new URL(assetUrl);
        } catch (_) {
            return resolve(false);
        }

        const isHttps = parsed.protocol === 'https:';
        const client = isHttps ? https : http;
        const agent = isHttps ? httpsAgent : httpAgent;

        const req = client.request(
            {
                protocol: parsed.protocol,
                hostname: parsed.hostname,
                port: parsed.port || (isHttps ? 443 : 80),
                path: `${parsed.pathname || '/'}${parsed.search || ''}`,
                method: 'GET',
                agent,
                timeout: timeoutMs,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
                    'Connection': 'keep-alive'
                }
            },
            (res) => {
                res.destroy();
                resolve((res.statusCode || 0) < 500);
            }
        );

        req.on('timeout', () => {
            req.destroy();
            resolve(false);
        });
        req.on('error', () => resolve(false));
        req.end();
    });
}

async function scanAssetsFast(assetUrls, onStep) {
    let checked = 0;
    let verified = 0;
    const concurrency = 8;
    let idx = 0;

    async function worker() {
        while (idx < assetUrls.length) {
            const currentIdx = idx++;
            const ok = await fastHeadOrGet(assetUrls[currentIdx], 2500);
            checked += 1;
            if (ok) verified += 1;
            if (typeof onStep === 'function') {
                onStep(checked, assetUrls.length, verified);
            }
        }
    }

    if (assetUrls.length > 0) {
        const pool = Array.from({ length: Math.min(concurrency, assetUrls.length) }, () => worker());
        await Promise.all(pool);
    }

    return { checked, verified };
}

function fetchPageFast(targetUrl, maxRedirects = 5, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        function requestOnce(currentHref, redirectsLeft) {
            let parsed;
            try {
                parsed = new URL(currentHref);
            } catch (err) {
                return reject(err);
            }

            const isHttps = parsed.protocol === 'https:';
            const client = isHttps ? https : http;
            const agent = isHttps ? httpsAgent : httpAgent;

            const req = client.request(
                {
                    protocol: parsed.protocol,
                    hostname: parsed.hostname,
                    port: parsed.port || (isHttps ? 443 : 80),
                    path: `${parsed.pathname || '/'}${parsed.search || ''}`,
                    method: 'GET',
                    agent,
                    timeout: timeoutMs,
                    headers: {
                        'User-Agent':
                            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                        'Accept-Language': 'en-US,en;q=0.9',
                        'Connection': 'keep-alive'
                    }
                },
                (res) => {
                    const status = res.statusCode || 0;
                    const location = res.headers?.location;

                    if (status >= 300 && status < 400 && location && redirectsLeft > 0) {
                        res.resume();
                        const nextUrl = new URL(location, currentHref).href;
                        return requestOnce(nextUrl, redirectsLeft - 1);
                    }

                    const chunks = [];
                    res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
                    res.on('end', () => {
                        const rawBuffer = Buffer.concat(chunks);
                        const contentType = String(res.headers?.['content-type'] || '');
                        resolve({
                            finalUrl: currentHref,
                            statusCode: status,
                            contentType,
                            rawText: rawBuffer.toString('utf8'),
                            byteLength: rawBuffer.length
                        });
                    });
                }
            );

            req.on('timeout', () => {
                req.destroy();
                reject(new Error('Request timed out while fetching target'));
            });

            req.on('error', (err) => reject(err));
            req.end();
        }

        requestOnce(targetUrl.href, maxRedirects);
    });
}

function buildSafeHtmlFileName(urlObj) {
    const hostPart = String(urlObj.hostname || 'website')
        .toLowerCase()
        .replace(/[^a-z0-9.-]/g, '_')
        .replace(/\.+/g, '_');

    const pathBase = String(urlObj.pathname || '')
        .split('/')
        .pop()
        .replace(/\.(php|phtml|html|htm)$/i, '')
        .replace(/[^a-z0-9_-]/gi, '_');

    const base = pathBase ? `${hostPart}_${pathBase}` : hostPart;
    return `${base || 'cloned_site'}.html`;
}

async function updateAnimatedStatus(sock, chatId, statusMsg, percent, stageLabel, extraLine = '') {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    const frame = SPINNER_FRAMES[Math.floor(pct / 10) % SPINNER_FRAMES.length];
    const bar = makeProgressBar(pct);

    const text = [
        `┌── ꜰᴀʜᴅɪɪ x ᴍᴅ • ꜰᴀꜱᴛ ᴡᴇʙ ᴄʟᴏɴᴇ ${frame}`,
        `│ 📊 ᴘʀᴏɢʀᴇꜱꜱ: [${bar}] ${pct}%`,
        `│ ⚡ ꜱᴛᴀɢᴇ: ${stageLabel}`,
        extraLine ? `│ ${extraLine}` : null,
        `└ ꜱᴛᴀᴛᴜꜱ: ᴄʟᴏɴɪɴɢ...`
    ]
        .filter(Boolean)
        .join('\n');

    if (statusMsg?.key) {
        try {
            await sock.sendMessage(chatId, { text, edit: statusMsg.key });
            return statusMsg;
        } catch (_) {}
    }

    return await sock.sendMessage(chatId, { text });
}

async function runWebCloneCommand(sock, msg, args = [], extra = '') {
    const chatId = msg?.key?.remoteJid;
    if (!sock || !chatId) return;

    const rawInput = resolveTargetInput(args, extra, msg);
    const parsedUrl = parseTargetUrl(rawInput);

    if (!parsedUrl) {
        await sock.sendMessage(
            chatId,
            {
                text: [
                    `┌── ꜰᴀʜᴅɪɪ x ᴍᴅ • ᴡᴇʙ ᴄʟᴏɴᴇ`,
                    `│ ❌ ᴜꜱᴀɢᴇ: .webclone <link>`,
                    `│ 💡 ᴇxᴀᴍᴘʟᴇ: .webclone https://example.com/index.php`,
                    `└ ꜱᴛᴀᴛᴜꜱ: ɪɴᴠᴀʟɪᴅ ᴏʀ ᴍɪꜱꜱɪɴɢ ᴜʀʟ`
                ].join('\n')
            },
            { quoted: msg }
        );
        return;
    }

    let statusMsg = await sock.sendMessage(
        chatId,
        {
            text: [
                `┌── ꜰᴀʜᴅɪɪ x ᴍᴅ • ꜰᴀꜱᴛ ᴡᴇʙ ᴄʟᴏɴᴇ ⠋`,
                `│ 📊 ᴘʀᴏɢʀᴇꜱꜱ: [${makeProgressBar(10)}] 10%`,
                `│ 🌐 ᴛᴀʀɢᴇᴛ: ${parsedUrl.href}`,
                `└ ꜱᴛᴀᴛᴜꜱ: ᴄᴏɴɴᴇᴄᴛɪɴɢ...`
            ].join('\n')
        },
        { quoted: msg }
    );

    const startedAt = Date.now();

    try {
        statusMsg = await updateAnimatedStatus(
            sock,
            chatId,
            statusMsg,
            25,
            'FETCHING SOURCE (HTML / PHP)',
            `🌐 ᴜʀʟ: ${parsedUrl.href}`
        );

        const fetched = await fetchPageFast(parsedUrl);
        if (!fetched.rawText || fetched.byteLength === 0) {
            throw new Error('Empty response received from target');
        }

        const isPhpSource =
            /\.php(\?|#|$)/i.test(fetched.finalUrl) ||
            /php/i.test(fetched.contentType) ||
            /<\?php/i.test(fetched.rawText);

        statusMsg = await updateAnimatedStatus(
            sock,
            chatId,
            statusMsg,
            50,
            isPhpSource ? 'EXTRACTING HTML SECTION FROM PHP' : 'PARSING HTML STRUCTURE',
            `📄 ᴛʏᴘᴇ: ${isPhpSource ? 'PHP -> HTML EXTRACT' : 'HTML DOCUMENT'}`
        );

        const extractedHtml = extractHtmlSectionFromContent(fetched.rawText, fetched.finalUrl);
        const rewrittenHtml = resolveAssetsAndStyles(extractedHtml, fetched.finalUrl);
        const assets = collectAssetUrls(rewrittenHtml);

        let lastStepPct = 50;
        const assetStats = await scanAssetsFast(assets, (checked, total) => {
            const ratio = total > 0 ? checked / total : 1;
            const nextPct = 50 + Math.floor(ratio * 35); // 50% -> 85%
            if (nextPct >= lastStepPct + 10) {
                lastStepPct = nextPct;
                updateAnimatedStatus(
                    sock,
                    chatId,
                    statusMsg,
                    nextPct,
                    'FAST ASSET & LINK SYNC',
                    `🔗 ᴀꜱꜱᴇᴛꜱ: ${checked}/${total}`
                ).catch(() => {});
            }
        });

        statusMsg = await updateAnimatedStatus(
            sock,
            chatId,
            statusMsg,
            95,
            'BUILDING .HTML FILE',
            `✅ ᴠᴇʀɪꜰɪᴇᴅ ᴀꜱꜱᴇᴛꜱ: ${assetStats.verified}/${assetStats.checked}`
        );

        const finalUrlObj = new URL(fetched.finalUrl);
        const fileName = buildSafeHtmlFileName(finalUrlObj);
        const fileBuffer = Buffer.from(rewrittenHtml, 'utf8');
        const sizeKb = (fileBuffer.length / 1024).toFixed(2);
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);

        await updateAnimatedStatus(
            sock,
            chatId,
            statusMsg,
            100,
            'CLONE COMPLETE • SENDING FILE',
            `⏱️ ᴛɪᴍᴇ: ${elapsedSec}ꜱ | 📦 ꜱɪᴢᴇ: ${sizeKb} ᴋʙ`
        );

        await sock.sendMessage(
            chatId,
            {
                document: fileBuffer,
                fileName,
                mimetype: 'text/html',
                caption: [
                    `┌── ꜰᴀʜᴅɪɪ x ᴍᴅ • ᴡᴇʙ ᴄʟᴏɴᴇ ᴅᴏɴᴇ`,
                    `│ 📄 ꜰɪʟᴇ: ${fileName}`,
                    `│ 🧩 ᴍᴏᴅᴇ: ${isPhpSource ? 'ᴘʜᴘ ʜᴛᴍʟ ꜱᴇᴄᴛɪᴏɴ' : 'ꜰᴜʟʟ ʜᴛᴍʟ'}`,
                    `│ 📦 ꜱɪᴢᴇ: ${sizeKb} ᴋʙ | ⏱️ ${elapsedSec}ꜱ`,
                    `│ 🔗 ꜱᴏᴜʀᴄᴇ: ${fetched.finalUrl}`,
                    `└ ꜱᴛᴀᴛᴜꜱ: 100% ᴄᴏᴍᴘʟᴇᴛᴇᴅ`
                ].join('\n')
            },
            { quoted: msg }
        );
    } catch (err) {
        await sock.sendMessage(
            chatId,
            {
                text: [
                    `┌── ꜰᴀʜᴅɪɪ x ᴍᴅ • ᴡᴇʙ ᴄʟᴏɴᴇ ꜰᴀɪʟᴇᴅ`,
                    `│ 🌐 ᴛᴀʀɢᴇᴛ: ${parsedUrl.href}`,
                    `│ ⚠️ ᴇʀʀᴏʀ: ${err?.message || 'Unable to clone website'}`,
                    `└ ꜱᴛᴀᴛᴜꜱ: ꜰᴀɪʟᴇᴅ`
                ].join('\n')
            },
            { quoted: msg }
        );
    }
}

module.exports = {
    name: 'webclone',
    command: ['webclone', 'wc'],
    aliases: ['wc', 'cloneweb', 'htmlclone'],
    category: 'tools',
    description: 'Fast clone website/PHP HTML section with live progress and send .html file',
    execute: runWebCloneCommand,
    run: runWebCloneCommand,
    handler: runWebCloneCommand
};

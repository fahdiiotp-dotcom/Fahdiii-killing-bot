const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

function runFfmpeg(args) {
    return new Promise((resolve, reject) => {
        execFile('ffmpeg', args, { timeout: 15000 }, (err, _stdout, stderr) => {
            if (err) {
                return reject(new Error(stderr || err.message));
            }
            resolve();
        });
    });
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

function getTargetMedia(msg) {
    const inner = unwrapInnerMessage(msg?.message);
    if (!inner) return null;

    const contextInfo =
        inner.extendedTextMessage?.contextInfo ||
        inner.imageMessage?.contextInfo ||
        inner.videoMessage?.contextInfo ||
        null;

    const quoted = unwrapInnerMessage(contextInfo?.quotedMessage);
    if (quoted) {
        if (quoted.videoMessage) return { type: 'video', media: quoted.videoMessage };
        if (quoted.imageMessage) return { type: 'image', media: quoted.imageMessage };
        if (quoted.stickerMessage) return { type: 'sticker', media: quoted.stickerMessage };
    }

    if (inner.videoMessage) return { type: 'video', media: inner.videoMessage };
    if (inner.imageMessage) return { type: 'image', media: inner.imageMessage };

    return null;
}

async function streamToBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

module.exports = {
    name: 'ss',
    aliases: ['sticker', 's', 'vsticker'],
    category: 'TOOLS',
    description: 'Fast video/image to sticker',
    async execute({ sock, msg, from }) {
        const target = getTargetMedia(msg);

        if (!target) {
            await sock.sendMessage(
                from,
                {
                    text:
                        `┌ *ꜱᴛɪᴄᴋᴇʀ ᴍᴀᴋᴇʀ*\n` +
                        `│ *ᴜꜱᴀɢᴇ:* ʀᴇᴘʟʏ ᴛᴏ ᴀ ᴠɪᴅᴇᴏ ᴏʀ ɪᴍᴀɢᴇ\n` +
                        `└ *ᴄᴍᴅ:* .ꜱꜱ`
                },
                { quoted: msg }
            );
            return;
        }

        const stamp = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
        const tmpDir = os.tmpdir();
        const ext = target.type === 'video' ? 'mp4' : target.type === 'sticker' ? 'webp' : 'jpg';
        const inputPath = path.join(tmpDir, `f_in_${stamp}.${ext}`);
        const outputPath = path.join(tmpDir, `f_out_${stamp}.webp`);
        const loopMp4Path = path.join(tmpDir, `f_loop_${stamp}.mp4`);

        try {
            const stream = await downloadContentFromMessage(target.media, target.type);
            const rawBuf = await streamToBuffer(stream);

            if (!rawBuf || rawBuf.length === 0) {
                throw new Error('Empty media buffer');
            }

            if (target.type === 'sticker') {
                await sock.sendMessage(from, { sticker: rawBuf }, { quoted: msg });
                return;
            }

            fs.writeFileSync(inputPath, rawBuf);

            if (target.type === 'video') {
                // Fast animated WebP (max 5s, 10fps, 320x320, fast compression)
                try {
                    await runFfmpeg([
                        '-y',
                        '-i', inputPath,
                        '-t', '5',
                        '-vf', 'fps=10,scale=320:320:force_original_aspect_ratio=decrease',
                        '-vcodec', 'libwebp',
                        '-lossless', '0',
                        '-compression_level', '2',
                        '-q:v', '45',
                        '-loop', '0',
                        '-an',
                        outputPath
                    ]);

                    const webpBuf = fs.readFileSync(outputPath);
                    await sock.sendMessage(from, { sticker: webpBuf }, { quoted: msg });
                    return;
                } catch (_) {
                    // Fast looping GIF/MP4 fallback (no separate audio message)
                    await runFfmpeg([
                        '-y',
                        '-i', inputPath,
                        '-t', '5',
                        '-vf', 'fps=12,scale=320:320:force_original_aspect_ratio=decrease',
                        '-c:v', 'libx264',
                        '-preset', 'ultrafast',
                        '-crf', '28',
                        '-pix_fmt', 'yuv420p',
                        '-an',
                        loopMp4Path
                    ]);

                    const mp4Buf = fs.readFileSync(loopMp4Path);
                    await sock.sendMessage(
                        from,
                        {
                            video: mp4Buf,
                            gifPlayback: true
                        },
                        { quoted: msg }
                    );
                    return;
                }
            }

            // Fast image to sticker
            await runFfmpeg([
                '-y',
                '-i', inputPath,
                '-vf', 'scale=512:512:force_original_aspect_ratio=decrease',
                '-vcodec', 'libwebp',
                '-lossless', '0',
                '-compression_level', '2',
                '-q:v', '65',
                '-an',
                outputPath
            ]);

            const webpBuf = fs.readFileSync(outputPath);
            await sock.sendMessage(from, { sticker: webpBuf }, { quoted: msg });
        } catch (err) {
            console.error('[.SS ERROR]:', err.message);
            await sock.sendMessage(
                from,
                {
                    text:
                        `┌ *ꜱᴛɪᴄᴋᴇʀ ᴇʀʀᴏʀ*\n` +
                        `└ *ɪɴꜰᴏ:* ꜰꜰᴍᴘᴇɢ ᴄᴏɴᴠᴇʀᴛ ꜰᴀɪʟᴇᴅ`
                },
                { quoted: msg }
            );
        } finally {
            try { if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath); } catch (_) {}
            try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
            try { if (fs.existsSync(loopMp4Path)) fs.unlinkSync(loopMp4Path); } catch (_) {}
        }
    }
};

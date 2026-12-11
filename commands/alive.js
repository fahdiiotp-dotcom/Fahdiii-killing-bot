module.exports = {
    name: 'alive',
    aliases: ['bot', 'status'],
    category: 'SYSTEM',
    description: 'Check bot uptime and status',
    async execute({ sock, from, msg }) {
        const sec = Math.floor(process.uptime());
        const mins = Math.floor(sec / 60);
        const hrs = Math.floor(mins / 60);
        await sock.sendMessage(
            from,
            {
                text: `🟢 *ꜰᴀʜᴅɪɪ x ᴍᴅ ɪꜱ ᴏɴʟɪɴᴇ*\n⏱️ *ᴜᴘᴛɪᴍᴇ:* ${hrs}h ${mins % 60}m ${sec % 60}s`
            },
            { quoted: msg }
        );
    }
};

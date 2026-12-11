const fs = require('fs');
const express = require('express');
const path = require('path');
const { DATA_DIR, STORAGE_FILE } = require('./railwayStorage');
const { requireAdmin } = require('./adminAuth');

const {
    sanitizeNumber,
    isProNumber,
    isUserAllowedToPair,
    addProNumber,
    removeProNumber,
    setFreeTrialConfig,
    addChannelLink,
    removeChannelLink,
    startSession,
    getSessionStatus,
    getAdminStats,
    restoreSavedSessions,
    shutdownSessions
} = require('./PairSystem');

const { loadCommands } = require('./commandHandler');

const app = express();
const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 20032);
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_HTML_FILE = path.join(PUBLIC_DIR, 'admin.html');

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.get('/health', (_req, res) => {
    try {
        fs.accessSync(DATA_DIR, fs.constants.R_OK | fs.constants.W_OK);
        return res.status(200).json({ status: 'ok' });
    } catch (_) {
        return res.status(503).json({ status: 'storage_unavailable' });
    }
});
app.use(express.static(PUBLIC_DIR, {
    etag: true,
    maxAge: '1h',
    setHeaders(res, filePath) {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    }
}));
app.use('/api/admin', requireAdmin);

app.get('/admin', (req, res) => {
    if (fs.existsSync(ADMIN_HTML_FILE)) {
        return res.sendFile(ADMIN_HTML_FILE);
    }
    return res.status(404).send('public/admin.html not found');
});

app.post('/api/pair', async (req, res) => {
    try {
        const number = req.body?.number || req.body?.phone;
        const cleanPhone = sanitizeNumber(number);

        if (!cleanPhone || cleanPhone.length < 7) {
            return res.status(400).json({
                status: false,
                message: 'Valid phone number with country code required (e.g. 923001234567)'
            });
        }

        const allowedCheck = typeof isUserAllowedToPair === 'function'
            ? isUserAllowedToPair(cleanPhone)
            : { allowed: typeof isProNumber === 'function' ? isProNumber(cleanPhone) : true };

        if (!allowedCheck.allowed) {
            return res.status(403).json({
                status: false,
                codeName: 'NOT_PRO',
                message: 'YOU ARE NOT PRO',
                data: {
                    phone: cleanPhone,
                    status: 'error',
                    error: 'YOU ARE NOT PRO'
                }
            });
        }

        await startSession(cleanPhone, true);

        let current = getSessionStatus(cleanPhone);
        for (let i = 0; i < 20 && current && (!current.code && current.status !== 'error'); i++) {
            await new Promise(r => setTimeout(r, 500));
            current = getSessionStatus(cleanPhone);
        }

        res.json({
            status: true,
            developer: 'FAHDII DEV',
            bot: 'FAHDII X MD',
            accessMode: allowedCheck.mode || 'pro',
            connectAlertEnabled: true,
            data: current
        });
    } catch (err) {
        res.status(400).json({
            status: false,
            message: err.message
        });
    }
});

app.get('/api/status/:phone', (req, res) => {
    res.json({
        status: true,
        connectAlertEnabled: true,
        data: getSessionStatus(req.params.phone)
    });
});

app.get('/api/commands', (req, res) => {
    const commands = loadCommands();
    const list = Array.from(commands.values()).map(c => ({
        name: c.name,
        aliases: c.aliases,
        category: c.category,
        description: c.description
    }));
    res.json({ status: true, count: list.length, commands: list });
});

app.get('/api/admin/stats', (req, res) => {
    try {
        if (typeof getAdminStats === 'function') {
            return res.json({ status: true, data: getAdminStats() });
        }
        const raw = JSON.parse(fs.readFileSync(STORAGE_FILE, 'utf8'));
        const usersList = Object.values(raw.users || {});
        return res.json({
            status: true,
            data: {
                storagePath: STORAGE_FILE,
                totalLinked: usersList.filter(u => u.status === 'connected').length,
                totalPro: Array.isArray(raw.proNumbers) ? raw.proNumbers.length : 0,
                totalStoredUsers: usersList.length,
                linkedBots: usersList.filter(u => u.status === 'connected'),
                proNumbers: Array.isArray(raw.proNumbers) ? raw.proNumbers : [],
                storedUsers: usersList,
                storageSnapshot: raw
            }
        });
    } catch (err) {
        res.status(500).json({ status: false, message: err.message });
    }
});

app.post('/api/admin/pro/add', (req, res) => {
    try {
        const phone = sanitizeNumber(req.body?.number || req.body?.phone || req.query?.number);
        const expiresAt = req.body?.expiresAt || req.query?.expiresAt || '';
        if (!phone || phone.length < 7) {
            return res.status(400).json({
                status: false,
                message: 'Valid phone number with country code required (e.g. 923001234567)'
            });
        }

        const list = addProNumber(phone, expiresAt);
        const adminData = typeof getAdminStats === 'function' ? getAdminStats() : null;

        return res.json({
            status: true,
            message: `PRO added: ${phone}`,
            proNumbers: list,
            adminData
        });
    } catch (err) {
        res.status(400).json({ status: false, message: err.message });
    }
});

app.post('/api/admin/pro/remove', (req, res) => {
    try {
        const phone = sanitizeNumber(req.body?.number || req.body?.phone || req.query?.number);
        const list = removeProNumber(phone);
        const adminData = typeof getAdminStats === 'function' ? getAdminStats() : null;

        return res.json({
            status: true,
            message: `PRO removed: ${phone}`,
            proNumbers: list,
            adminData
        });
    } catch (err) {
        res.status(400).json({ status: false, message: err.message });
    }
});

app.post('/api/admin/trial/set', (req, res) => {
    try {
        const enabled = Boolean(req.body?.enabled);
        const expiresAt = req.body?.expiresAt || '';
        const trial = setFreeTrialConfig(enabled, expiresAt);
        const adminData = typeof getAdminStats === 'function' ? getAdminStats() : null;
        return res.json({
            status: true,
            message: `Free trial ${trial.enabled ? 'enabled' : 'disabled'}`,
            trial,
            adminData
        });
    } catch (err) {
        res.status(400).json({ status: false, message: err.message });
    }
});

app.post('/api/admin/channel/add', (req, res) => {
    try {
        const url = req.body?.url || req.body?.channel || '';
        const channels = addChannelLink(url);
        const adminData = typeof getAdminStats === 'function' ? getAdminStats() : null;
        return res.json({
            status: true,
            message: 'Channel link added',
            channels,
            adminData
        });
    } catch (err) {
        res.status(400).json({ status: false, message: err.message });
    }
});

app.post('/api/admin/channel/remove', (req, res) => {
    try {
        const url = req.body?.url || req.body?.channel || '';
        const channels = removeChannelLink(url);
        const adminData = typeof getAdminStats === 'function' ? getAdminStats() : null;
        return res.json({
            status: true,
            message: 'Channel link removed',
            channels,
            adminData
        });
    } catch (err) {
        res.status(400).json({ status: false, message: err.message });
    }
});

function printConsoleLinks(port) {
    const baseUrl = process.env.RAILWAY_PUBLIC_DOMAIN
        ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
        : `http://localhost:${port}`;
    console.log('\n====================================================');
    console.log('⚡ FAHDII X MD WEB BOARD IS ONLINE');
    console.log(`Dashboard: ${baseUrl}/`);
    console.log(`Admin panel: ${baseUrl}/admin`);
    console.log(`Health check: ${baseUrl}/health`);
    console.log('====================================================\n');
}

const server = app.listen(PORT, '0.0.0.0', () => {
    printConsoleLinks(PORT);
    restoreSavedSessions();
});

let shuttingDown = false;
function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received; closing HTTP and WhatsApp sessions`);
    const forceExit = setTimeout(() => process.exit(1), 10000);
    forceExit.unref();
    shutdownSessions();
    server.close(() => {
        clearTimeout(forceExit);
        process.exit(0);
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

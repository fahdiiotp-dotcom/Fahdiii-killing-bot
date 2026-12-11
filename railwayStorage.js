const fs = require('fs');
const path = require('path');

const ROOT_DIR = __dirname;
const IS_RAILWAY = Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);

if (IS_RAILWAY && !process.env.RAILWAY_VOLUME_MOUNT_PATH) {
    throw new Error(
        'Railway Volume is required for persistent WhatsApp sessions. Attach a Volume mounted at /data before starting this service.'
    );
}

const DATA_DIR = path.resolve(
    process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.DATA_DIR || path.join(ROOT_DIR, 'data')
);
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');
const STORAGE_FILE = path.join(DATA_DIR, 'fahdii_storage.json');
const LEGACY_STORAGE_FILE = path.join(ROOT_DIR, 'public', 'storage', 'fahdii_storage.json');
const SEED_STORAGE_FILE = path.join(ROOT_DIR, 'data-seed', 'fahdii_storage.json');

function ensureStorage() {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    fs.mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 });

    if (!fs.existsSync(STORAGE_FILE)) {
        const source = [LEGACY_STORAGE_FILE, SEED_STORAGE_FILE].find((file) => fs.existsSync(file));
        const initialData = source
            ? fs.readFileSync(source)
            : Buffer.from(JSON.stringify({ proNumbers: [], users: {}, updatedAt: new Date().toISOString() }, null, 2));
        fs.writeFileSync(STORAGE_FILE, initialData, { flag: 'wx', mode: 0o600 });
    }
}

function writeFileAtomically(filePath, contents) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.writeFileSync(tempPath, contents, { mode: 0o600 });
        fs.renameSync(tempPath, filePath);
    } finally {
        try {
            if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        } catch (_) {}
    }
}

ensureStorage();

module.exports = {
    ROOT_DIR,
    DATA_DIR,
    SESSIONS_DIR,
    STORAGE_FILE,
    ensureStorage,
    writeFileAtomically
};

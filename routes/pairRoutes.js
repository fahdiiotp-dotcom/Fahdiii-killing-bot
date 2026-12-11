const express = require('express');
const path = require('path');
const {
    sanitizeNumber,
    isProNumber,
    addProNumber,
    removeProNumber,
    startSession,
    getSessionStatus,
    getAdminStats
} = require('../PairSystem');

const router = express.Router();
const { requireAdmin } = require('../adminAuth');

router.use('/api/admin', requireAdmin);

// /admin route opens Admin Panel directly on web
router.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'admin.html'));
});

// Pair request (Pro-only)
router.post('/api/pair', async (req, res) => {
    try {
        const phone = sanitizeNumber(req.body?.number || req.body?.phone);
        if (!phone || phone.length < 7) {
            return res.status(400).json({ status: false, message: 'Valid phone number required' });
        }

        if (!isProNumber(phone)) {
            return res.status(403).json({
                status: false,
                codeName: 'NOT_PRO',
                message: 'YOU ARE NOT PRO',
                data: {
                    phone,
                    status: 'error',
                    error: 'YOU ARE NOT PRO'
                }
            });
        }

        const data = await startSession(phone, true);
        return res.json({ status: true, message: 'Pair code generated', data });
    } catch (err) {
        return res.status(403).json({
            status: false,
            message: err.message || 'YOU ARE NOT PRO',
            data: err.pairState || null
        });
    }
});

// Pair status poll
router.get('/api/status/:phone', (req, res) => {
    const data = getSessionStatus(req.params.phone);
    return res.json({ status: true, data });
});

// Admin stats (protected by ADMIN_TOKEN; state is stored on the private Railway Volume)
router.get('/api/admin/stats', (req, res) => {
    return res.json({ status: true, data: getAdminStats() });
});

// Add Pro number
router.post('/api/admin/pro/add', (req, res) => {
    try {
        const phone = sanitizeNumber(req.body?.number || req.body?.phone);
        const list = addProNumber(phone);
        return res.json({
            status: true,
            message: `PRO added: ${phone}`,
            proNumbers: list,
            adminData: getAdminStats()
        });
    } catch (err) {
        return res.status(400).json({ status: false, message: err.message });
    }
});

// Remove Pro number
router.post('/api/admin/pro/remove', (req, res) => {
    const phone = sanitizeNumber(req.body?.number || req.body?.phone);
    const list = removeProNumber(phone);
    return res.json({
        status: true,
        message: `PRO removed: ${phone}`,
        proNumbers: list,
        adminData: getAdminStats()
    });
});

module.exports = router;

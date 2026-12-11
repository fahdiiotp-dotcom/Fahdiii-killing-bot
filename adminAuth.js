const crypto = require('crypto');

function requireAdmin(req, res, next) {
    const expected = process.env.ADMIN_TOKEN;
    if (!expected || expected.length < 24) {
        return res.status(503).json({
            status: false,
            message: 'Admin API is disabled: configure a strong ADMIN_TOKEN (at least 24 characters).'
        });
    }

    const authorization = req.get('authorization') || '';
    const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
    const supplied = req.get('x-admin-token') || bearer || '';
    const expectedBuffer = Buffer.from(expected);
    const suppliedBuffer = Buffer.from(supplied);

    if (
        suppliedBuffer.length !== expectedBuffer.length ||
        !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)
    ) {
        return res.status(401).json({ status: false, message: 'Admin token is missing or invalid.' });
    }

    return next();
}

module.exports = { requireAdmin };

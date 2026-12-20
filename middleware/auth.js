const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'ip-ams-local-dev-secret-change-in-production';

function generateOfficerToken(officer) {
    return jwt.sign(
        {
            sub: officer.id,
            name: officer.name,
            email: officer.email,
            department: officer.department,
            state: officer.state,
            role: 'officer'
        },
        JWT_SECRET,
        { expiresIn: '12h' }
    );
}

function requireOfficerAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
            error: 'Authentication required. Please log in as a government official.'
        });
    }

    const token = authHeader.slice(7).trim();
    try {
        const payload = jwt.verify(token, JWT_SECRET);
        if (payload.role !== 'officer') {
            return res.status(403).json({ error: 'Insufficient permissions.' });
        }
        req.officer = {
            id: payload.sub,
            name: payload.name,
            email: payload.email,
            department: payload.department,
            state: payload.state
        };
        next();
    } catch (err) {
        return res.status(401).json({
            error: 'Session expired or invalid token. Please log in again.'
        });
    }
}

module.exports = {
    JWT_SECRET,
    generateOfficerToken,
    requireOfficerAuth
};

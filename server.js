require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const bcrypt = require('bcryptjs');

const { db, dbPath } = require('./db/database');
const { generateOfficerToken, requireOfficerAuth } = require('./middleware/auth');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}

// Middleware
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// Static assets: uploaded evidence photos & frontend portal
app.use('/uploads', express.static(uploadsDir));
app.use(express.static(path.join(__dirname, 'public')));

// Configure multer for geo-tagged evidence photo uploads
const ALLOWED_MIME_TYPES = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif'
};

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsDir),
    filename: (_req, file, cb) => {
        const ext = ALLOWED_MIME_TYPES[file.mimetype] || '.jpg';
        const uniqueName = `evidence-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
        cb(null, uniqueName);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
    fileFilter: (_req, file, cb) => {
        if (!ALLOWED_MIME_TYPES[file.mimetype]) {
            return cb(new Error('Only JPG, PNG, WEBP, or GIF image files are allowed.'));
        }
        cb(null, true);
    }
});

// Helper: assign department from complaint category
function assignDepartment(category) {
    const value = String(category || '');
    if (value.includes('Electricity')) return 'DISCOM Power Grid Cell';
    if (value.includes('Water')) return 'Urban Water Supply & Drainage';
    if (value.includes('Drainage') || value.includes('Sanitation') || value.includes('Waste')) {
        return 'Gram Panchayat / Municipal Ward Cell';
    }
    if (value.includes('Transport') || value.includes('Rail')) {
        return 'Public Transport & Rail Infrastructure Cell';
    }
    return 'State PWD Assistant Executive Engineer';
}

// Helper: generate unique National Ticket ID
function generateUniqueTicketId() {
    const checkStmt = db.prepare('SELECT 1 FROM tickets WHERE id = ?');
    for (let attempt = 0; attempt < 25; attempt++) {
        const year = new Date().getFullYear();
        const digits = crypto.randomInt(10000, 99999);
        const candidate = `IND-${year}-${digits}`;
        if (!checkStmt.get(candidate)) return candidate;
    }
    return `IND-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;
}

// Helper: attach audit history to a ticket row
function attachHistory(ticket) {
    if (!ticket) return null;
    const history = db.prepare(`
        SELECT id, status, note, updated_by, created_at
        FROM ticket_history
        WHERE ticket_id = ?
        ORDER BY id ASC
    `).all(ticket.id);
    return { ...ticket, history };
}

const VALID_PRIORITIES = new Set(['Low', 'Medium', 'Urgent']);
const VALID_STATUSES = new Set(['Pending', 'Under Review', 'Work Assigned', 'Resolved']);

// ============================================================================
// 1. HEALTH CHECK
// ============================================================================
app.get('/api/health', (_req, res) => {
    const total = db.prepare('SELECT COUNT(*) AS count FROM tickets').get().count;
    res.json({
        status: 'ok',
        service: 'IP-AMS Backend API',
        database: 'SQLite (node:sqlite)',
        dbPath,
        ticketsCount: total,
        timestamp: new Date().toISOString()
    });
});

// ============================================================================
// 2. AUTHENTICATION ROUTES
// ============================================================================

// Officer login (email + password verified against bcrypt hash in SQLite)
app.post('/api/auth/login', (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const selectedState = req.body.state ? String(req.body.state).trim() : null;

    if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required.' });
    }

    const officer = db.prepare(`
        SELECT id, name, email, password_hash, department, state
        FROM officers
        WHERE email = ?
    `).get(email);

    if (!officer || !bcrypt.compareSync(password, officer.password_hash)) {
        return res.status(401).json({ error: 'Invalid officer email or password.' });
    }

    // Union/ALL officers may choose a state jurisdiction at login; state-scoped officers keep theirs
    const activeState = officer.state === 'ALL' && selectedState ? selectedState : officer.state;

    const safeOfficer = {
        id: officer.id,
        name: officer.name,
        email: officer.email,
        department: officer.department,
        state: activeState,
        baseJurisdiction: officer.state
    };

    const token = generateOfficerToken(safeOfficer);
    res.json({ token, officer: safeOfficer });
});

// Verify active officer session
app.get('/api/auth/me', requireOfficerAuth, (req, res) => {
    res.json({ officer: req.officer });
});

// Citizen quick mobile access (records citizen mobile number in SQLite)
app.post('/api/auth/citizen', (req, res) => {
    const phone = String(req.body.phone || '').trim();
    if (!/^\d{10}$/.test(phone)) {
        return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
    }

    db.prepare(`
        INSERT INTO citizens (phone, last_login_at)
        VALUES (?, datetime('now'))
        ON CONFLICT(phone) DO UPDATE SET last_login_at = datetime('now')
    `).run(phone);

    const citizen = db.prepare('SELECT id, phone, last_login_at FROM citizens WHERE phone = ?').get(phone);
    res.json({
        message: 'Citizen mobile verified for demo session.',
        citizen
    });
});

// ============================================================================
// 3. TICKET ROUTES (PUBLIC CITIZEN + PROTECTED OFFICER)
// ============================================================================

// List all tickets with optional filters (?state=...&status=...&category=...)
app.get('/api/tickets', (req, res) => {
    const { state, status, category } = req.query;
    const clauses = [];
    const params = [];

    if (state && state !== 'ALL') {
        clauses.push('state = ?');
        params.push(String(state));
    }
    if (status && status !== 'ALL') {
        clauses.push('status = ?');
        params.push(String(status));
    }
    if (category && category !== 'ALL') {
        clauses.push('category = ?');
        params.push(String(category));
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const tickets = db.prepare(`
        SELECT * FROM tickets
        ${whereSql}
        ORDER BY created_at DESC, rowid DESC
    `).all(...params);

    res.json({ tickets });
});

// Track ticket by Ticket ID or 10-digit mobile number (must come BEFORE /:id)
app.get('/api/tickets/track', (req, res) => {
    const query = String(req.query.q || '').trim();
    if (!query) {
        return res.status(400).json({ error: 'Please provide a Ticket ID or 10-digit mobile number.' });
    }

    const matches = db.prepare(`
        SELECT * FROM tickets
        WHERE UPPER(id) = UPPER(?) OR phone = ?
        ORDER BY created_at DESC, rowid DESC
    `).all(query, query);

    if (matches.length === 0) {
        return res.status(404).json({ error: `No record found for "${query}". Check Ticket ID or Phone.` });
    }

    const enriched = matches.map(attachHistory);
    res.json({
        ticket: enriched[0],
        matches: enriched
    });
});

// Get single ticket with full history
app.get('/api/tickets/:id', (req, res) => {
    const ticket = db.prepare('SELECT * FROM tickets WHERE UPPER(id) = UPPER(?)').get(req.params.id.trim());
    if (!ticket) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }
    res.json({ ticket: attachHistory(ticket) });
});

// Submit a new citizen complaint (supports multipart/form-data with optional photo OR JSON)
app.post('/api/tickets', (req, res, next) => {
    upload.single('photo')(req, res, (err) => {
        if (err) {
            return res.status(400).json({ error: err.message || 'Invalid photo upload.' });
        }
        next();
    });
}, (req, res) => {
    const {
        category,
        state,
        district,
        taluka,
        hobli,
        village,
        pincode,
        priority = 'Low',
        phone,
        lat,
        lng,
        address,
        desc
    } = req.body;

    // Validate required fields
    const requiredFields = { category, state, district, taluka, hobli, village, pincode, phone, address, desc };
    for (const [field, value] of Object.entries(requiredFields)) {
        if (!value || !String(value).trim()) {
            if (req.file) fs.unlink(req.file.path, () => {});
            return res.status(400).json({ error: `Missing required field: ${field}` });
        }
    }

    if (!/^\d{6}$/.test(String(pincode).trim())) {
        if (req.file) fs.unlink(req.file.path, () => {});
        return res.status(400).json({ error: 'Pincode must be a 6-digit number.' });
    }

    if (!/^\d{10}$/.test(String(phone).trim())) {
        if (req.file) fs.unlink(req.file.path, () => {});
        return res.status(400).json({ error: 'Phone number must be a valid 10-digit number.' });
    }

    const cleanPriority = VALID_PRIORITIES.has(priority) ? priority : 'Low';
    const parsedLat = Number.parseFloat(lat);
    const parsedLng = Number.parseFloat(lng);
    const safeLat = Number.isFinite(parsedLat) ? parsedLat : 20.5937;
    const safeLng = Number.isFinite(parsedLng) ? parsedLng : 78.9629;

    const id = generateUniqueTicketId();
    const dept = assignDepartment(category);
    const date = new Date().toISOString().split('T')[0];
    const photoUrl = req.file ? `/uploads/${req.file.filename}` : null;

    db.prepare(`
        INSERT INTO tickets (
            id, category, state, district, taluka, hobli, village, pincode,
            priority, phone, lat, lng, address, desc, photo_url, status, dept, notes, date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, '', ?)
    `).run(
        id,
        String(category).trim(),
        String(state).trim(),
        String(district).trim(),
        String(taluka).trim(),
        String(hobli).trim(),
        String(village).trim(),
        String(pincode).trim(),
        cleanPriority,
        String(phone).trim(),
        safeLat,
        safeLng,
        String(address).trim(),
        String(desc).trim(),
        photoUrl,
        dept,
        date
    );

    db.prepare(`
        INSERT INTO ticket_history (ticket_id, status, note, updated_by)
        VALUES (?, 'Pending', ?, 'Citizen Submission')
    `).run(id, `Grievance registered and auto-routed to ${dept}.`);

    const created = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
    res.status(201).json({
        message: 'Grievance registered successfully.',
        ticket: attachHistory(created)
    });
});

// Update complaint status & officer remarks (Protected: Officers only)
app.patch('/api/tickets/:id/status', requireOfficerAuth, (req, res) => {
    const ticketId = req.params.id.trim();
    const { status, notes = '' } = req.body;

    if (!VALID_STATUSES.has(status)) {
        return res.status(400).json({
            error: 'Invalid status. Must be one of: Pending, Under Review, Work Assigned, Resolved.'
        });
    }

    const existing = db.prepare('SELECT * FROM tickets WHERE UPPER(id) = UPPER(?)').get(ticketId);
    if (!existing) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }

    const cleanNotes = String(notes).trim();
    db.prepare(`
        UPDATE tickets
        SET status = ?, notes = ?, updated_at = datetime('now')
        WHERE id = ?
    `).run(status, cleanNotes, existing.id);

    db.prepare(`
        INSERT INTO ticket_history (ticket_id, status, note, updated_by)
        VALUES (?, ?, ?, ?)
    `).run(
        existing.id,
        status,
        cleanNotes || `Status changed to ${status}.`,
        req.officer.name
    );

    const updated = db.prepare('SELECT * FROM tickets WHERE id = ?').get(existing.id);
    res.json({
        message: `Ticket ${existing.id} updated successfully.`,
        ticket: attachHistory(updated)
    });
});

// Delete a ticket (Protected: Officers only — useful for cleaning up test submissions)
app.delete('/api/tickets/:id', requireOfficerAuth, (req, res) => {
    const ticketId = req.params.id.trim();
    const existing = db.prepare('SELECT * FROM tickets WHERE UPPER(id) = UPPER(?)').get(ticketId);
    if (!existing) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }

    if (existing.photo_url) {
        const filename = path.basename(existing.photo_url);
        const filePath = path.join(uploadsDir, filename);
        if (fs.existsSync(filePath)) {
            fs.unlink(filePath, () => {});
        }
    }

    db.prepare('DELETE FROM tickets WHERE id = ?').run(existing.id);
    res.json({ message: `Ticket ${existing.id} deleted.` });
});

// ============================================================================
// 4. ANALYTICS ROUTE (Protected: Officers only)
// ============================================================================
app.get('/api/analytics', requireOfficerAuth, (_req, res) => {
    const kpiRow = db.prepare(`
        SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN status = 'Under Review' THEN 1 ELSE 0 END) AS underReview,
            SUM(CASE WHEN status = 'Work Assigned' THEN 1 ELSE 0 END) AS workAssigned,
            SUM(CASE WHEN status = 'Resolved' THEN 1 ELSE 0 END) AS resolved
        FROM tickets
    `).get();

    const byStateRows = db.prepare(`
        SELECT state, COUNT(*) AS count
        FROM tickets
        GROUP BY state
        ORDER BY count DESC
    `).all();

    const byCategoryRows = db.prepare(`
        SELECT category, COUNT(*) AS count
        FROM tickets
        GROUP BY category
        ORDER BY count DESC
    `).all();

    const resolvedTiming = db.prepare(`
        SELECT AVG(MAX(0.1, julianday(updated_at) - julianday(created_at))) AS avgDays
        FROM tickets
        WHERE status = 'Resolved'
    `).get();

    const byState = {};
    for (const row of byStateRows) byState[row.state] = row.count;

    const byCategory = {};
    for (const row of byCategoryRows) byCategory[row.category] = row.count;

    const byStatus = {
        Pending: kpiRow.pending || 0,
        'Under Review': kpiRow.underReview || 0,
        'Work Assigned': kpiRow.workAssigned || 0,
        Resolved: kpiRow.resolved || 0
    };

    const avgDays = resolvedTiming && resolvedTiming.avgDays != null
        ? Number(resolvedTiming.avgDays).toFixed(1)
        : '0.0';

    res.json({
        kpis: {
            total: kpiRow.total || 0,
            pending: kpiRow.pending || 0,
            underReview: kpiRow.underReview || 0,
            workAssigned: kpiRow.workAssigned || 0,
            resolved: kpiRow.resolved || 0,
            assigned: (kpiRow.underReview || 0) + (kpiRow.workAssigned || 0),
            avgResolutionDays: avgDays
        },
        byState,
        byStatus,
        byCategory
    });
});

// Fallback for unknown API routes
app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
});

// Serve index.html for root route
app.get('*', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
    console.log('=======================================================');
    console.log(`  IP-AMS Backend Server running at http://localhost:${PORT}`);
    console.log(`  SQLite Database : ${dbPath}`);
    console.log(`  Uploads Folder  : ${uploadsDir}`);
    console.log('  Demo Officers   :');
    console.log('    official@gov.in    / admin123  (All-India Union)');
    console.log('    pwd@gov.in         / pwd123    (Karnataka PWD)');
    console.log('    electricity@gov.in / discom123 (Maharashtra DISCOM)');
    console.log('    water@gov.in       / water123  (Tamil Nadu Water)');
    console.log('=======================================================');
});

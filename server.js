
require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const bcrypt = require('bcryptjs');

const { pool, initDatabase } = require('./db/database');
const { generateOfficerToken, requireOfficerAuth } = require('./middleware/auth');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

app.use('/uploads', express.static(uploadsDir));
app.use(express.static(path.join(__dirname, 'public')));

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
        const name = `evidence-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
        cb(null, name);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (!ALLOWED_MIME_TYPES[file.mimetype]) {
            return cb(new Error('Only JPG, PNG, WEBP, or GIF image files are allowed.'));
        }
        cb(null, true);
    }
});

const asyncHandler = (fn) => (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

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

async function generateUniqueTicketId() {
    for (let attempt = 0; attempt < 25; attempt++) {
        const year = new Date().getFullYear();
        const digits = crypto.randomInt(10000, 99999);
        const candidate = `IND-${year}-${digits}`;

        const result = await pool.query(
            'SELECT 1 FROM tickets WHERE id = $1',
            [candidate]
        );

        if (result.rowCount === 0) return candidate;
    }

    return `IND-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;
}

async function attachHistory(ticket) {
    if (!ticket) return null;

    const result = await pool.query(
        `SELECT id, status, note, updated_by, created_at
         FROM ticket_history
         WHERE ticket_id = $1
         ORDER BY id ASC`,
        [ticket.id]
    );

    return { ...ticket, history: result.rows };
}

const VALID_PRIORITIES = new Set(['Low', 'Medium', 'Urgent']);
const VALID_STATUSES = new Set(['Pending', 'Under Review', 'Work Assigned', 'Resolved']);

// 1. HEALTH CHECK
app.get('/api/health', asyncHandler(async (_req, res) => {
    const result = await pool.query('SELECT COUNT(*)::int AS count FROM tickets');

    res.json({
        status: 'ok',
        service: 'IP-AMS Backend API',
        database: 'Supabase PostgreSQL',
        ticketsCount: result.rows[0].count,
        timestamp: new Date().toISOString()
    });
}));

// 2. AUTHENTICATION

app.post('/api/auth/login', asyncHandler(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const selectedState = req.body.state ? String(req.body.state).trim() : null;

    if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required.' });
    }

    const result = await pool.query(
        `SELECT id, name, email, password_hash, department, state
         FROM officers WHERE email = $1`,
        [email]
    );

    const officer = result.rows[0];

    if (!officer || !(await bcrypt.compare(password, officer.password_hash))) {
        return res.status(401).json({ error: 'Invalid officer email or password.' });
    }

    const activeState = officer.state === 'ALL' && selectedState
        ? selectedState
        : officer.state;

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
}));

app.get('/api/auth/me', requireOfficerAuth, (req, res) => {
    res.json({ officer: req.officer });
});

app.post('/api/auth/citizen', asyncHandler(async (req, res) => {
    const phone = String(req.body.phone || '').trim();

    if (!/^\d{10}$/.test(phone)) {
        return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
    }

    await pool.query(
        `INSERT INTO citizens (phone, last_login_at)
         VALUES ($1, NOW())
         ON CONFLICT(phone)
         DO UPDATE SET last_login_at = NOW()`,
        [phone]
    );

    const result = await pool.query(
        'SELECT id, phone, last_login_at FROM citizens WHERE phone = $1',
        [phone]
    );

    res.json({
        message: 'Citizen mobile verified for demo session.',
        citizen: result.rows[0]
    });
}));

// 3. TICKET ROUTES

app.get('/api/tickets', asyncHandler(async (req, res) => {
    const { state, status, category } = req.query;
    const clauses = [];
    const params = [];

    if (state && state !== 'ALL') {
        params.push(String(state));
        clauses.push(`state = $${params.length}`);
    }

    if (status && status !== 'ALL') {
        params.push(String(status));
        clauses.push(`status = $${params.length}`);
    }

    if (category && category !== 'ALL') {
        params.push(String(category));
        clauses.push(`category = $${params.length}`);
    }

    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

    const result = await pool.query(
        `SELECT * FROM tickets
         ${whereSql}
         ORDER BY created_at DESC, id DESC`,
        params
    );

    res.json({ tickets: result.rows });
}));

app.get('/api/tickets/track', asyncHandler(async (req, res) => {
    const query = String(req.query.q || '').trim();

    if (!query) {
        return res.status(400).json({
            error: 'Please provide a Ticket ID or 10-digit mobile number.'
        });
    }

    const result = await pool.query(
        `SELECT * FROM tickets
         WHERE UPPER(id) = UPPER($1) OR phone = $2
         ORDER BY created_at DESC, id DESC`,
        [query, query]
    );

    if (result.rows.length === 0) {
        return res.status(404).json({
            error: `No record found for "${query}". Check Ticket ID or Phone.`
        });
    }

    const enriched = await Promise.all(result.rows.map(attachHistory));

    res.json({
        ticket: enriched[0],
        matches: enriched
    });
}));

app.get('/api/tickets/:id', asyncHandler(async (req, res) => {
    const result = await pool.query(
        'SELECT * FROM tickets WHERE UPPER(id) = UPPER($1)',
        [req.params.id.trim()]
    );

    const ticket = result.rows[0];

    if (!ticket) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }

    res.json({ ticket: await attachHistory(ticket) });
}));

// Submit a new complaint with optional photo
app.post('/api/tickets', (req, res, next) => {
    upload.single('photo')(req, res, (err) => {
        if (err) {
            return res.status(400).json({
                error: err.message || 'Invalid photo upload.'
            });
        }
        next();
    });
}, asyncHandler(async (req, res) => {
    const {
        category, state, district, taluka, hobli, village,
        pincode, priority = 'Low', phone, lat, lng, address, desc
    } = req.body;

    const requiredFields = {
        category, state, district, taluka, hobli,
        village, pincode, phone, address, desc
    };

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

    const id = await generateUniqueTicketId();
    const dept = assignDepartment(category);
    const date = new Date().toISOString().split('T')[0];
    const photoUrl = req.file ? `/uploads/${req.file.filename}` : null;

    try {
        await pool.query(
            `INSERT INTO tickets (
                id, category, state, district, taluka, hobli, village, pincode,
                priority, phone, lat, lng, address, "desc", photo_url,
                status, dept, notes, date
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
                $11,$12,$13,$14,$15,'Pending',$16,'',$17
            )`,
            [
                id, String(category).trim(), String(state).trim(),
                String(district).trim(), String(taluka).trim(),
                String(hobli).trim(), String(village).trim(),
                String(pincode).trim(), cleanPriority, String(phone).trim(),
                safeLat, safeLng, String(address).trim(),
                String(desc).trim(), photoUrl, dept, date
            ]
        );

        await pool.query(
            `INSERT INTO ticket_history (ticket_id, status, note, updated_by)
             VALUES ($1, 'Pending', $2, 'Citizen Submission')`,
            [id, `Grievance registered and auto-routed to ${dept}.`]
        );

        const created = await pool.query(
            'SELECT * FROM tickets WHERE id = $1',
            [id]
        );

        res.status(201).json({
            message: 'Grievance registered successfully.',
            ticket: await attachHistory(created.rows[0])
        });
    } catch (error) {
        if (req.file) fs.unlink(req.file.path, () => {});
        throw error;
    }
}));

// Update complaint status
app.patch('/api/tickets/:id/status', requireOfficerAuth, asyncHandler(async (req, res) => {
    const ticketId = req.params.id.trim();
    const { status, notes = '' } = req.body;

    if (!VALID_STATUSES.has(status)) {
        return res.status(400).json({
            error: 'Invalid status. Must be one of: Pending, Under Review, Work Assigned, Resolved.'
        });
    }

    const result = await pool.query(
        'SELECT * FROM tickets WHERE UPPER(id) = UPPER($1)',
        [ticketId]
    );

    const existing = result.rows[0];

    if (!existing) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }

    const cleanNotes = String(notes).trim();
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        await client.query(
            `UPDATE tickets
             SET status = $1, notes = $2, updated_at = NOW()
             WHERE id = $3`,
            [status, cleanNotes, existing.id]
        );

        await client.query(
            `INSERT INTO ticket_history (ticket_id, status, note, updated_by)
             VALUES ($1, $2, $3, $4)`,
            [
                existing.id,
                status,
                cleanNotes || `Status changed to ${status}.`,
                req.officer.name
            ]
        );

        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }

    const updated = await pool.query(
        'SELECT * FROM tickets WHERE id = $1',
        [existing.id]
    );

    res.json({
        message: `Ticket ${existing.id} updated successfully.`,
        ticket: await attachHistory(updated.rows[0])
    });
}));

// Delete a complaint
app.delete('/api/tickets/:id', requireOfficerAuth, asyncHandler(async (req, res) => {
    const ticketId = req.params.id.trim();

    const result = await pool.query(
        'SELECT * FROM tickets WHERE UPPER(id) = UPPER($1)',
        [ticketId]
    );

    const existing = result.rows[0];

    if (!existing) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }

    await pool.query('DELETE FROM tickets WHERE id = $1', [existing.id]);

    if (existing.photo_url) {
        const filename = path.basename(existing.photo_url);
        const filePath = path.join(uploadsDir, filename);
        if (fs.existsSync(filePath)) {
            fs.unlink(filePath, () => {});
        }
    }

    res.json({ message: `Ticket ${existing.id} deleted.` });
}));

// 4. ANALYTICS

app.get('/api/analytics', requireOfficerAuth, asyncHandler(async (_req, res) => {
    const kpiResult = await pool.query(`
        SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'Pending')::int AS pending,
            COUNT(*) FILTER (WHERE status = 'Under Review')::int AS "underReview",
            COUNT(*) FILTER (WHERE status = 'Work Assigned')::int AS "workAssigned",
            COUNT(*) FILTER (WHERE status = 'Resolved')::int AS resolved
        FROM tickets
    `);

    const byStateResult = await pool.query(`
        SELECT state, COUNT(*)::int AS count
        FROM tickets
        GROUP BY state
        ORDER BY count DESC
    `);

    const byCategoryResult = await pool.query(`
        SELECT category, COUNT(*)::int AS count
        FROM tickets
        GROUP BY category
        ORDER BY count DESC
    `);

    const timingResult = await pool.query(`
        SELECT AVG(
            GREATEST(0.1, EXTRACT(EPOCH FROM (updated_at - created_at)) / 86400.0)
        ) AS "avgDays"
        FROM tickets
        WHERE status = 'Resolved'
    `);

    const kpiRow = kpiResult.rows[0];

    const byState = {};
    for (const row of byStateResult.rows) byState[row.state] = row.count;

    const byCategory = {};
    for (const row of byCategoryResult.rows) byCategory[row.category] = row.count;

    const byStatus = {
        Pending: kpiRow.pending || 0,
        'Under Review': kpiRow.underReview || 0,
        'Work Assigned': kpiRow.workAssigned || 0,
        Resolved: kpiRow.resolved || 0
    };

    const avgDays = timingResult.rows[0].avgDays != null
        ? Number(timingResult.rows[0].avgDays).toFixed(1)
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
}));

app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
});

app.get('*', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Error handler
app.use((err, _req, res, _next) => {
    console.error('Request error:', err.message);
    res.status(500).json({ error: 'An internal server error occurred.' });
});

// Start only after PostgreSQL connection and initialization succeed
initDatabase()
    .then(() => {
        app.listen(PORT, () => {
            console.log(`IP-AMS server running on port ${PORT}`);
            console.log('Database: Supabase PostgreSQL');
            console.log(`Uploads folder: ${uploadsDir}`);
        });
    })
    .catch((error) => {
        console.error('Database initialization failed:', error.message);
        process.exit(1);
    });

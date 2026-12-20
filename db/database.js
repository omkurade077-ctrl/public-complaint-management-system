const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.join(dataDir, 'ipams.db');

const db = new DatabaseSync(dbPath);

// Enable foreign keys and WAL mode for reliable local persistence
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

function initSchema() {
    db.exec(`
        CREATE TABLE IF NOT EXISTS officers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            department TEXT NOT NULL,
            state TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS citizens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            phone TEXT UNIQUE NOT NULL,
            last_login_at TEXT DEFAULT (datetime('now')),
            created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS tickets (
            id TEXT PRIMARY KEY,
            category TEXT NOT NULL,
            state TEXT NOT NULL,
            district TEXT NOT NULL,
            taluka TEXT NOT NULL,
            hobli TEXT NOT NULL,
            village TEXT NOT NULL,
            pincode TEXT NOT NULL,
            priority TEXT NOT NULL CHECK(priority IN ('Low', 'Medium', 'Urgent')),
            phone TEXT NOT NULL,
            lat REAL NOT NULL,
            lng REAL NOT NULL,
            address TEXT NOT NULL,
            desc TEXT NOT NULL,
            photo_url TEXT,
            status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending', 'Under Review', 'Work Assigned', 'Resolved')),
            dept TEXT NOT NULL,
            notes TEXT DEFAULT '',
            date TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS ticket_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ticket_id TEXT NOT NULL,
            status TEXT NOT NULL,
            note TEXT DEFAULT '',
            updated_by TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_tickets_state ON tickets(state);
        CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
        CREATE INDEX IF NOT EXISTS idx_tickets_phone ON tickets(phone);
        CREATE INDEX IF NOT EXISTS idx_history_ticket ON ticket_history(ticket_id);
    `);
}

function seedOfficers() {
    const countRow = db.prepare('SELECT COUNT(*) AS count FROM officers').get();
    if (countRow.count > 0) return;

    const insertOfficer = db.prepare(`
        INSERT INTO officers (name, email, password_hash, department, state)
        VALUES (?, ?, ?, ?, ?)
    `);

    const defaultOfficers = [
        {
            name: 'National Nodal Officer',
            email: 'official@gov.in',
            password: 'admin123',
            department: 'PWD / Multi-Department',
            state: 'ALL'
        },
        {
            name: 'National PWD Officer',
            email: 'pwd@gov.in',
            password: 'pwd123',
            department: 'PWD',
            state: 'Karnataka'
        },
        {
            name: 'DISCOM Power Cell',
            email: 'electricity@gov.in',
            password: 'discom123',
            department: 'Electricity',
            state: 'Maharashtra'
        },
        {
            name: 'Urban Water Board Officer',
            email: 'water@gov.in',
            password: 'water123',
            department: 'Water Supply',
            state: 'Tamil Nadu'
        }
    ];

    for (const officer of defaultOfficers) {
        const hash = bcrypt.hashSync(officer.password, 10);
        insertOfficer.run(officer.name, officer.email.toLowerCase(), hash, officer.department, officer.state);
    }
}

function seedTickets() {
    const countRow = db.prepare('SELECT COUNT(*) AS count FROM tickets').get();
    if (countRow.count > 0) return;

    const insertTicket = db.prepare(`
        INSERT INTO tickets (
            id, category, state, district, taluka, hobli, village, pincode,
            priority, phone, lat, lng, address, desc, photo_url, status, dept, notes, date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertHistory = db.prepare(`
        INSERT INTO ticket_history (ticket_id, status, note, updated_by)
        VALUES (?, ?, ?, ?)
    `);

    const defaultTickets = [
        {
            id: 'IND-2026-89412',
            category: 'Roads & Bridges (PWD)',
            state: 'Karnataka',
            district: 'Belagavi',
            taluka: 'Belagavi Taluka',
            hobli: 'Tilakwadi Hobli',
            village: 'Ward 2 (Tilakwadi Circle)',
            pincode: '590006',
            priority: 'Urgent',
            phone: '9880112233',
            lat: 15.8497,
            lng: 74.4977,
            address: 'RP Road, Near Tilakwadi Circle',
            desc: 'Severe pothole causing heavy traffic slowdown during rain.',
            photo_url: null,
            status: 'Pending',
            dept: 'State PWD Assistant Executive Engineer',
            notes: '',
            date: '2026-10-06',
            history: [
                { status: 'Pending', note: 'Grievance registered via IP-AMS citizen portal.', updated_by: 'Citizen Submission' }
            ]
        },
        {
            id: 'IND-2026-72104',
            category: 'Electricity & Streetlights',
            state: 'Maharashtra',
            district: 'Pune',
            taluka: 'Haveli Taluka',
            hobli: 'Kothrud Circle',
            village: 'Kothrud Ward 15',
            pincode: '411038',
            priority: 'Medium',
            phone: '9822114455',
            lat: 18.5074,
            lng: 73.8077,
            address: 'Karve Road Metro Pillar 42',
            desc: 'Flickering transformer fuse causing localized street outages.',
            photo_url: null,
            status: 'Work Assigned',
            dept: 'MSEDCL Power Distribution Cell',
            notes: 'Line inspector assigned for repairs.',
            date: '2026-10-05',
            history: [
                { status: 'Pending', note: 'Grievance registered via IP-AMS citizen portal.', updated_by: 'Citizen Submission' },
                { status: 'Under Review', note: 'Forwarded to Kothrud sub-station office.', updated_by: 'DISCOM Power Cell' },
                { status: 'Work Assigned', note: 'Line inspector assigned for repairs.', updated_by: 'DISCOM Power Cell' }
            ]
        },
        {
            id: 'IND-2026-54129',
            category: 'Water Supply & Pipeline',
            state: 'Tamil Nadu',
            district: 'Chennai',
            taluka: 'Egmore Taluka',
            hobli: 'Egmore Circle',
            village: 'Ward 102 Egmore',
            pincode: '600008',
            priority: 'Low',
            phone: '9840112233',
            lat: 13.0732,
            lng: 80.2609,
            address: 'Pudupet High Road',
            desc: 'Water leakage at municipal junction box.',
            photo_url: null,
            status: 'Resolved',
            dept: 'Chennai Metro Water Board',
            notes: 'Valve replaced and road re-sealed.',
            date: '2026-10-04',
            history: [
                { status: 'Pending', note: 'Grievance registered via IP-AMS citizen portal.', updated_by: 'Citizen Submission' },
                { status: 'Work Assigned', note: 'Leakage repair team dispatched to Pudupet.', updated_by: 'Urban Water Board Officer' },
                { status: 'Resolved', note: 'Valve replaced and road re-sealed.', updated_by: 'Urban Water Board Officer' }
            ]
        }
    ];

    for (const t of defaultTickets) {
        insertTicket.run(
            t.id, t.category, t.state, t.district, t.taluka, t.hobli, t.village, t.pincode,
            t.priority, t.phone, t.lat, t.lng, t.address, t.desc, t.photo_url, t.status, t.dept, t.notes, t.date
        );
        for (const h of t.history) {
            insertHistory.run(t.id, h.status, h.note, h.updated_by);
        }
    }
}

initSchema();
seedOfficers();
seedTickets();

module.exports = { db, dbPath };

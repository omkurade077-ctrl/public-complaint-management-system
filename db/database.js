
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const fs = require('node:fs');
const path = require('node:path');

if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is missing. Configure it in your environment.');
}

const caCertificatePath = path.join(__dirname, '..', 'supbase-ca.crt');

if (!fs.existsSync(caCertificatePath)) {
    throw new Error('Supabase CA certificate not found: ' + caCertificatePath);
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
        rejectUnauthorized: true,
        ca: fs.readFileSync(caCertificatePath, 'utf8')
    },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

async function initDatabase() {
    const client = await pool.connect();

    try {
        await client.query('SELECT 1');
        console.log('Connected to Supabase PostgreSQL.');

        const {
            INITIAL_OFFICER_NAME,
            INITIAL_OFFICER_EMAIL,
            INITIAL_OFFICER_PASSWORD,
            INITIAL_OFFICER_DEPARTMENT,
            INITIAL_OFFICER_STATE
        } = process.env;

        if (
            INITIAL_OFFICER_NAME &&
            INITIAL_OFFICER_EMAIL &&
            INITIAL_OFFICER_PASSWORD &&
            INITIAL_OFFICER_DEPARTMENT &&
            INITIAL_OFFICER_STATE
        ) {
            const email = INITIAL_OFFICER_EMAIL.trim().toLowerCase();

            const existing = await client.query(
                'SELECT id FROM officers WHERE email = $1',
                [email]
            );

            if (existing.rowCount === 0) {
                const passwordHash = await bcrypt.hash(
                    INITIAL_OFFICER_PASSWORD,
                    12
                );

                await client.query(
                    `INSERT INTO officers
                    (name, email, password_hash, department, state)
                    VALUES ($1, $2, $3, $4, $5)`,
                    [
                        INITIAL_OFFICER_NAME,
                        email,
                        passwordHash,
                        INITIAL_OFFICER_DEPARTMENT,
                        INITIAL_OFFICER_STATE
                    ]
                );

                console.log('Initial officer account created.');
            }
        }

        const count = await client.query(
            'SELECT COUNT(*)::int AS count FROM tickets'
        );

        if (count.rows[0].count === 0) {
            await client.query('BEGIN');

            try {
                const tickets = [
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
                        status: 'Pending',
                        dept: 'State PWD Assistant Executive Engineer',
                        notes: '',
                        date: '2026-10-06',
                        history: [
                            ['Pending', 'Grievance registered via IP-AMS citizen portal.', 'Citizen Submission']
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
                        status: 'Work Assigned',
                        dept: 'MSEDCL Power Distribution Cell',
                        notes: 'Line inspector assigned for repairs.',
                        date: '2026-10-05',
                        history: [
                            ['Pending', 'Grievance registered via IP-AMS citizen portal.', 'Citizen Submission'],
                            ['Under Review', 'Forwarded to Kothrud sub-station office.', 'DISCOM Power Cell'],
                            ['Work Assigned', 'Line inspector assigned for repairs.', 'DISCOM Power Cell']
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
                        status: 'Resolved',
                        dept: 'Chennai Metro Water Board',
                        notes: 'Valve replaced and road re-sealed.',
                        date: '2026-10-04',
                        history: [
                            ['Pending', 'Grievance registered via IP-AMS citizen portal.', 'Citizen Submission'],
                            ['Work Assigned', 'Leakage repair team dispatched to Pudupet.', 'Urban Water Board Officer'],
                            ['Resolved', 'Valve replaced and road re-sealed.', 'Urban Water Board Officer']
                        ]
                    }
                ];

                for (const t of tickets) {
                    await client.query(
                        `INSERT INTO tickets (
                            id, category, state, district, taluka, hobli,
                            village, pincode, priority, phone, lat, lng,
                            address, "desc", photo_url, status, dept, notes, date
                        ) VALUES (
                            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
                            $11,$12,$13,$14,NULL,$15,$16,$17,$18
                        )`,
                        [
                            t.id, t.category, t.state, t.district,
                            t.taluka, t.hobli, t.village, t.pincode,
                            t.priority, t.phone, t.lat, t.lng,
                            t.address, t.desc, t.status, t.dept,
                            t.notes, t.date
                        ]
                    );

                    for (const h of t.history) {
                        await client.query(
                            `INSERT INTO ticket_history
                            (ticket_id, status, note, updated_by)
                            VALUES ($1, $2, $3, $4)`,
                            [t.id, h[0], h[1], h[2]]
                        );
                    }
                }

                await client.query('COMMIT');
                console.log('Three demonstration complaints created.');
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            }
        }

        console.log('Database initialization completed.');
    } finally {
        client.release();
    }
}

module.exports = { pool, initDatabase };

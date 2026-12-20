# IP-AMS — All-India Public Infrastructure Assist & Monitoring System

Full-stack **Project-Based Learning (PBL)** web application connecting your IP-AMS frontend portal to a **Node.js + Express** REST API backend with a zero-setup **SQLite** database (`node:sqlite`), real **JWT + bcrypt** government official authentication, **Multer** evidence photo uploads, and an audit trail (`ticket_history`).

## Project Structure

```text
nasa/
├── server.js            # Express REST API server & static file host
├── db/
│   └── database.js      # SQLite schema initialization & demo seed data
├── middleware/
│   └── auth.js          # JWT generation & route protection middleware
├── public/
│   └── index.html       # Frontend portal wired to /api/* endpoints
├── uploads/             # Uploaded geo-tagged evidence photos
├── data/
│   └── ipams.db         # Auto-created SQLite database file
├── .env.example         # Optional environment configuration template
└── package.json
```

## Quick Start

1. Install dependencies (use `npm.cmd` if PowerShell blocks `npm.ps1`):
   ```bash
   npm.cmd install
   ```
2. Start the server:
   ```bash
   npm.cmd start
   ```
   (For auto-reload during development, run `npm.cmd run dev`.)
3. Open **http://localhost:3000** in your browser.

> **Important:** Always open the portal via `http://localhost:3000` (not by double-clicking `index.html`) so API calls and uploaded images work seamlessly.

## Demo Government Officer Credentials

| Role | Email | Password | Jurisdiction |
|---|---|---|---|
| All-India Nodal Officer | `official@gov.in` | `admin123` | `ALL` (choose state at login) |
| PWD Karnataka Engineer | `pwd@gov.in` | `pwd123` | `Karnataka` |
| DISCOM Power Officer | `electricity@gov.in` | `discom123` | `Maharashtra` |
| Urban Water Board Officer | `water@gov.in` | `water123` | `Tamil Nadu` |

## REST API Endpoints

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Server & SQLite status check |
| `POST` | `/api/auth/citizen` | Public | Record citizen 10-digit mobile session |
| `POST` | `/api/auth/login` | Public | Officer login (returns JWT token) |
| `GET` | `/api/auth/me` | Bearer JWT | Verify logged-in officer session |
| `GET` | `/api/tickets` | Public | List tickets (`?state=&status=&category=`) |
| `GET` | `/api/tickets/track?q=` | Public | Search ticket(s) by ID or phone + audit trail |
| `GET` | `/api/tickets/:id` | Public | Get single ticket + audit trail |
| `POST` | `/api/tickets` | Public | Create ticket (`multipart/form-data`, optional `photo` ≤ 5 MB) |
| `PATCH` | `/api/tickets/:id/status` | Bearer JWT | Update status/remarks & append to `ticket_history` |
| `DELETE` | `/api/tickets/:id` | Bearer JWT | Delete ticket and its uploaded image |
| `GET` | `/api/analytics` | Bearer JWT | Real SQL KPI counts & chart aggregations |

## SQLite Tables (`data/ipams.db`)

- **`officers`** — Government officer accounts with `bcryptjs` hashed passwords
- **`citizens`** — Mobile numbers recorded from citizen portal access
- **`tickets`** — Complaints with administrative hierarchy, GIS coordinates, department routing, SLA priority, status, and `photo_url`
- **`ticket_history`** — Full chronological audit trail of status transitions and officer notes

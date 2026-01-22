const db = require('./db');

const auth = require('./auth');

async function initDb() {
  console.log('Initializing SQLite database...');

  const createUsersTable = `
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT,
      phone TEXT,
      role TEXT DEFAULT 'user',
      is_approved BOOLEAN DEFAULT 0,
      credits INTEGER DEFAULT 100,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `;

  const createAuditTable = `
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      url TEXT NOT NULL,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      overall_score INTEGER,
      verdict TEXT,
      analysis_results TEXT,
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
  `;

  try {
    await new Promise((resolve, reject) => {
      db.db.serialize(() => {
        db.db.run(createUsersTable, (err) => {
          if (err) reject(err);
          else {
             // Migration: Add name/phone if missing
             db.db.run("ALTER TABLE users ADD COLUMN name TEXT", (err) => { /* ignore error if exists */ });
             db.db.run("ALTER TABLE users ADD COLUMN phone TEXT", (err) => { /* ignore error if exists */ });
             console.log('Users table ready.');
          }
        });
        db.db.run(createAuditTable, (err) => {
          if (err) reject(err);
          else {
             // Migration: Add user_id if missing
             db.db.run("ALTER TABLE audit_logs ADD COLUMN user_id INTEGER", (err) => { /* ignore error if exists */ });
             console.log('Audit logs table ready.');
          }
        });
        resolve();
      });
    });
    
    // Create Default Admin
    const adminEmail = 'admin@example.com';
    const adminPass = 'admin';
    const existingAdmin = await db.getUserByEmail(adminEmail);
    if (!existingAdmin) {
        console.log('Creating default admin user...');
        const hash = await auth.hashPassword(adminPass);
        const sql = `
            INSERT INTO users (email, password_hash, role, is_approved, credits)
            VALUES (?, ?, 'admin', 1, 100)
        `;
        await new Promise((resolve, reject) => {
            db.db.run(sql, [adminEmail, hash], (err) => {
                if (err) reject(err);
                else {
                    console.log(`Default admin created: ${adminEmail} / ${adminPass}`);
                    resolve();
                }
            });
        });
    } else {
        console.log('Default admin already exists.');
    }

    console.log('Database initialized successfully.');
  } catch (err) {
    console.error('Error initializing database:', err);
  }
}

initDb();

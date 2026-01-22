const db = require('./db');

const createTableQuery = `
  CREATE TABLE IF NOT EXISTS audit_logs (
    id SERIAL PRIMARY KEY,
    url TEXT NOT NULL,
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    overall_score INTEGER,
    verdict TEXT,
    analysis_results JSONB
  );
`;

async function initDb() {
  try {
    console.log('Initializing database...');
    await db.query(createTableQuery);
    console.log('Table "audit_logs" created or already exists.');
  } catch (err) {
    console.error('Error initializing database:', err);
  } finally {
    await db.pool.end();
  }
}

initDb();

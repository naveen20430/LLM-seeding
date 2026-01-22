require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

// Test connection
pool.on('connect', () => {
  console.log('Connected to the database');
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle client', err);
  // Don't exit process, just log error
});

async function createAudit(url, overallScore, verdict, analysisResults) {
  const query = `
    INSERT INTO audit_logs (url, overall_score, verdict, analysis_results)
    VALUES ($1, $2, $3, $4)
    RETURNING id;
  `;
  try {
    const res = await pool.query(query, [url, overallScore, verdict, analysisResults]);
    console.log(`Audit saved to DB with ID: ${res.rows[0].id}`);
    return res.rows[0];
  } catch (err) {
    console.error('Error saving audit to DB:', err.message);
    return null;
  }
}

module.exports = {
  query: (text, params) => pool.query(text, params),
  pool,
  createAudit
};

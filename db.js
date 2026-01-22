const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const dbPath = path.resolve(__dirname, 'database.sqlite');

const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Could not connect to database', err);
  } else {
    console.log('Connected to SQLite database');
  }
});

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

// User Functions
async function createUser(email, passwordHash, role = 'user', name = null, phone = null) {
  const sql = `
    INSERT INTO users (email, password_hash, role, is_approved, credits, name, phone)
    VALUES (?, ?, ?, 0, 100, ?, ?)
  `;
  try {
    const result = await run(sql, [email, passwordHash, role, name, phone]);
    return { id: result.lastID, email, role, is_approved: 0, credits: 100, name, phone };
  } catch (err) {
    console.error('Error creating user:', err.message);
    throw err;
  }
}

async function getUserByEmail(email) {
  return await get('SELECT * FROM users WHERE email = ?', [email]);
}

async function getUserById(id) {
  return await get('SELECT id, email, role, is_approved, credits, name, phone FROM users WHERE id = ?', [id]);
}

async function updateUserProfile(userId, name, phone) {
  await run('UPDATE users SET name = ?, phone = ? WHERE id = ?', [name, phone, userId]);
  return await getUserById(userId);
}

async function deductCredit(userId) {
  // SQLite doesn't support RETURNING in UPDATE in all versions, so we do two steps
  await run('UPDATE users SET credits = credits - 1 WHERE id = ? AND credits > 0', [userId]);
  return await get('SELECT credits FROM users WHERE id = ?', [userId]);
}

async function getAllUsers() {
  return await all('SELECT id, email, role, is_approved, credits, created_at FROM users ORDER BY created_at DESC');
}

async function approveUser(userId) {
  await run('UPDATE users SET is_approved = 1 WHERE id = ?', [userId]);
  return await get('SELECT * FROM users WHERE id = ?', [userId]);
}

// Audit Functions
async function createAudit(url, overallScore, verdict, analysisResults, userId = null) {
  const sql = `
    INSERT INTO audit_logs (url, overall_score, verdict, analysis_results, user_id)
    VALUES (?, ?, ?, ?, ?)
  `;
  try {
    const result = await run(sql, [url, overallScore, verdict, JSON.stringify(analysisResults), userId]);
    return { id: result.lastID };
  } catch (err) {
    console.error('Error saving audit to DB:', err.message);
    return null;
  }
}

async function getUserAudits(userId) {
  return await all('SELECT * FROM audit_logs WHERE user_id = ? ORDER BY timestamp DESC', [userId]);
}

async function updateUserCredits(userId, credits) {
  await run('UPDATE users SET credits = ? WHERE id = ?', [credits, userId]);
  return await get('SELECT * FROM users WHERE id = ?', [userId]);
}

async function createUserAdmin(email, passwordHash, role, credits) {
  const sql = `
    INSERT INTO users (email, password_hash, role, is_approved, credits)
    VALUES (?, ?, ?, 1, ?)
  `;
  try {
    const result = await run(sql, [email, passwordHash, role, credits]);
    return { id: result.lastID, email, role, is_approved: 1, credits };
  } catch (err) {
    console.error('Error creating user (admin):', err.message);
    throw err;
  }
}

module.exports = {
  db,
  createUser,
  getUserByEmail,
  getUserById,
  deductCredit,
  getAllUsers,
  approveUser,
  updateUserCredits,
  createUserAdmin,
  createAudit,
  getUserAudits,
  updateUserProfile
};

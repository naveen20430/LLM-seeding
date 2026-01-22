const express = require('express');
const cheerio = require('cheerio');
const geoAudit = require('./geoAudit');
const db = require('./db');
const auth = require('./auth');
const path = require('path');
const cookieParser = require('cookie-parser');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static('public'));
app.use(express.json());
app.use(cookieParser());

// Middleware to check auth
const requireAuth = (req, res, next) => {
    const token = req.cookies.token || req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });

    const decoded = auth.verifyToken(token);
    if (!decoded) return res.status(401).json({ error: 'Invalid token' });

    req.user = decoded;
    next();
};

const requireAdmin = (req, res, next) => {
    if (!req.user || req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Forbidden: Admins only' });
    }
    next();
};

// Auth Routes
app.post('/api/auth/register', async (req, res) => {
    const { email, password, name, phone } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    try {
        const existingUser = await db.getUserByEmail(email);
        if (existingUser) return res.status(400).json({ error: 'User already exists' });

        const hash = await auth.hashPassword(password);
        // If it's the first user, maybe make them admin? For now, standard user.
        const newUser = await db.createUser(email, hash, 'user', name, phone);
        
        // Generate token immediately or require login? Let's log them in.
        const token = auth.generateToken(newUser);
        res.cookie('token', token, { httpOnly: true, maxAge: 24 * 60 * 60 * 1000 });
        res.json({ user: newUser, message: 'Registration successful. Account pending approval.' });
    } catch (err) {
        res.status(500).json({ error: 'Registration failed' });
    }
});

app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        const user = await db.getUserByEmail(email);
        if (!user || !(await auth.comparePassword(password, user.password_hash))) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        if (!user.is_approved) {
            return res.status(403).json({ error: 'Account not approved yet. Please contact admin.' });
        }

        const token = auth.generateToken(user);
        res.cookie('token', token, { httpOnly: true, maxAge: 24 * 60 * 60 * 1000 });
        res.json({ user, message: 'Login successful' });
    } catch (err) {
        res.status(500).json({ error: 'Login failed' });
    }
});

app.post('/api/auth/logout', (req, res) => {
    res.clearCookie('token');
    res.json({ message: 'Logged out' });
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
    const user = await db.getUserById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user });
});

app.post('/api/user/profile', requireAuth, async (req, res) => {
    const { name, phone } = req.body;
    try {
        const user = await db.updateUserProfile(req.user.id, name, phone);
        res.json({ user, message: 'Profile updated' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to update profile' });
    }
});

app.get('/api/user/history', requireAuth, async (req, res) => {
    try {
        const audits = await db.getUserAudits(req.user.id);
        res.json({ audits });
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch history' });
    }
});

// Admin Routes
app.get('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
    try {
        const users = await db.getAllUsers();
        res.json({ users });
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch users' });
    }
});

app.post('/api/admin/approve', requireAuth, requireAdmin, async (req, res) => {
    const { userId } = req.body;
    try {
        const updatedUser = await db.approveUser(userId);
        res.json({ user: updatedUser, message: 'User approved' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to approve user' });
    }
});

app.post('/api/admin/credits', requireAuth, requireAdmin, async (req, res) => {
    const { userId, credits } = req.body;
    if (userId === undefined || credits === undefined) return res.status(400).json({ error: 'User ID and credits required' });

    try {
        const user = await db.updateUserCredits(userId, credits);
        res.json({ user, message: 'Credits updated' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to update credits' });
    }
});

app.post('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
    const { email, password, role, credits } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    try {
        const existingUser = await db.getUserByEmail(email);
        if (existingUser) return res.status(400).json({ error: 'User already exists' });

        const hash = await auth.hashPassword(password);
        const newUser = await db.createUserAdmin(email, hash, role || 'user', credits || 100);
        
        res.json({ user: newUser, message: 'User created successfully' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to create user' });
    }
});



app.post('/api/audit', requireAuth, async (req, res) => {
    const { url, apiKey, geminiApiKey, perplexityApiKey } = req.body;
    
    // Use provided key or fallback to env
    const finalGeminiKey = geminiApiKey || process.env.GEMINI_API_KEY;
    const finalOpenAIKey = apiKey || process.env.OPENAI_API_KEY;
    const finalPerplexityKey = perplexityApiKey || process.env.PERPLEXITY_API_KEY;
    
    if (!url) {
        return res.status(400).json({ error: 'URL is required' });
    }

    try {
        // 1. Check Robots.txt
        const robotsStatus = await geoAudit.checkRobotsTxt(url);
        
        // 2. Fetch Content
        const { html, error } = await geoAudit.fetchContent(url);
        if (error) {
            return res.status(500).json({ error: `Failed to fetch URL: ${error}`, robots: robotsStatus });
        }

        const $ = cheerio.load(html);
        const text = geoAudit.extractText($);

        // 3. Run Analysis
        const authority = geoAudit.analyzeAuthorityTrust($, text, url);
        const entity = geoAudit.analyzeEntityClarity($, text);
        const aiReadiness = geoAudit.analyzeAIReadiness($, text);
        const structuredData = geoAudit.analyzeStructuredData($);
        const seeding = geoAudit.analyzeLLMSeeding($, text);

        const overallScore = Math.round(
            (authority.score + entity.score + aiReadiness.score + structuredData.score + seeding.score) / 5
        );

        const projectedScore = Math.min(overallScore + 20, 100);

        // 4. AI Analysis (Run All Available Models)
        const aiVerdicts = [];
        const summary = {
            authority: authority.score,
            entity: entity.score,
            aiReadiness: aiReadiness.score,
            structuredData: structuredData.score,
            seeding: seeding.score,
            overall: overallScore
        };

        const providers = [
            { name: 'Gemini', modelName: 'gemini-2.0-flash', key: finalGeminiKey, fn: geoAudit.getGeminiAnalysis },
            { name: 'OpenAI', modelName: 'gpt-3.5-turbo', key: finalOpenAIKey, fn: geoAudit.getOpenAIAnalysis },
            { name: 'Perplexity', modelName: 'sonar-pro', key: finalPerplexityKey, fn: geoAudit.getPerplexityAnalysis }
        ];

        // Run all providers in parallel with a timeout
        const TIMEOUT_MS = 55000; // 55 seconds (slightly less than typical 60s gateway timeouts)
        
        const results = await Promise.all(providers.map(async (p) => {
            if (p.key) {
                console.log(`Attempting ${p.name} (${p.modelName}) Analysis...`);
                
                try {
                    const analysisPromise = p.fn(p.key, text, summary);
                    const timeoutPromise = new Promise((_, reject) => 
                        setTimeout(() => reject(new Error('Timeout')), TIMEOUT_MS)
                    );

                    const result = await Promise.race([analysisPromise, timeoutPromise]);
                    
                    if (result && !result.startsWith(`Error calling`)) {
                        console.log(`${p.name} Analysis Successful.`);
                        return { provider: p.name, model: p.modelName, verdict: result };
                    } else {
                        console.error(`${p.name} failed:`, result.substring(0, 200) + '...');
                        return null;
                    }
                } catch (err) {
                    console.error(`${p.name} timed out or failed: ${err.message}`);
                    return { provider: p.name, model: p.modelName, verdict: `⚠️ Analysis timed out or failed: ${err.message}` };
                }
            }
            return null;
        }));

        // Filter out nulls
        aiVerdicts.push(...results.filter(r => r !== null));

        const responseData = {
            url,
            scores: {
                authority,
                entity,
                aiReadiness,
                structuredData,
                seeding,
                overall: overallScore,
                projected: projectedScore
            },
            verdicts: aiVerdicts, // Return all verdicts
            robots: robotsStatus
        };

        // Save to Database (Fire and forget or await)
        // Pick the first verdict text for the 'verdict' column, or join them
        const mainVerdict = aiVerdicts.length > 0 ? aiVerdicts[0].verdict : 'No AI verdict available';
        
        // We await here to ensure it's saved, but catch errors so response isn't blocked
        try {
            await db.createAudit(url, overallScore, mainVerdict, responseData, req.user.id);
        } catch (dbErr) {
            console.error('Failed to save audit to DB:', dbErr);
        }

        res.json(responseData);

    } catch (e) {
        res.status(500).json({ error: `Internal Server Error: ${e.message}` });
    }
});

app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});

const express = require('express');
const cheerio = require('cheerio');
const geoAudit = require('./geoAudit');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static('public'));
app.use(express.json());

app.post('/api/audit', async (req, res) => {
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
            await db.createAudit(url, overallScore, mainVerdict, responseData);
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

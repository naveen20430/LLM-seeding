const geoAudit = require('./geoAudit');
const cheerio = require('cheerio');
const fs = require('fs');
require('dotenv').config();

async function runCli() {
    const args = process.argv.slice(2);
    const url = args[0];
    const apiKey = args[1] || process.env.OPENAI_API_KEY; // OpenAI Key
    const geminiApiKey = args[2] || process.env.GEMINI_API_KEY; // Gemini Key
    const perplexityApiKey = args[3] || process.env.PERPLEXITY_API_KEY; // Perplexity Key

    if (!url) {
        console.log("Usage: node cli.js <URL> [OPENAI_API_KEY] [GEMINI_API_KEY] [PERPLEXITY_API_KEY]");
        process.exit(1);
    }

    console.log(`\n🤖 Starting GEO Audit for: ${url}`);
    console.log("=========================================");

    // 1. Robots.txt
    const robots = await geoAudit.checkRobotsTxt(url);
    console.log(`\n🔍 Robots.txt Status: ${robots.status}`);
    if (robots.sitemaps && robots.sitemaps.length > 0) {
        console.log(`   🗺️  Sitemaps Found: ${robots.sitemaps.length}`);
        robots.sitemaps.forEach(s => console.log(`      - ${s}`));
    }
    if (robots.contentPreview) {
        console.log(`   📄 Preview:\n${robots.contentPreview.split('\n').slice(0, 5).map(l => `      > ${l}`).join('\n')}...`);
    }

    // 2. Fetch
    process.stdout.write("\n📥 Fetching content... ");
    const { html, error } = await geoAudit.fetchContent(url);
    
    if (error) {
        console.log(`❌ Failed: ${error}`);
        process.exit(1);
    }
    console.log("Done.");

    const $ = cheerio.load(html);
    const text = geoAudit.extractText($);

    // 3. Analyze
    console.log("\n🧠 Running Heuristic Analysis...");
    const authority = geoAudit.analyzeAuthorityTrust($, text, url);
    const entity = geoAudit.analyzeEntityClarity($, text);
    const aiReadiness = geoAudit.analyzeAIReadiness($, text);
    const structuredData = geoAudit.analyzeStructuredData($);
    const seeding = geoAudit.analyzeLLMSeeding($, text);

    const overallScore = Math.round(
        (authority.score + entity.score + aiReadiness.score + structuredData.score + seeding.score) / 5
    );
    const projectedScore = Math.min(overallScore + 20, 100);

    // 4. AI Analysis
    const aiVerdicts = [];
    if (geminiApiKey || apiKey || perplexityApiKey) {
        process.stdout.write("\n🤖 Generating AI Verdicts... ");
        const summary = {
            authority: authority.score,
            entity: entity.score,
            aiReadiness: aiReadiness.score,
            structuredData: structuredData.score,
            seeding: seeding.score,
            overall: overallScore
        };
        
        const providers = [
            { name: 'Gemini', modelName: 'gemini-2.0-flash', key: geminiApiKey, fn: geoAudit.getGeminiAnalysis },
            { name: 'OpenAI', modelName: 'gpt-3.5-turbo', key: apiKey, fn: geoAudit.getOpenAIAnalysis },
            { name: 'Perplexity', modelName: 'sonar-pro', key: perplexityApiKey, fn: geoAudit.getPerplexityAnalysis }
        ];

        const results = await Promise.all(providers.map(async (p) => {
            if (p.key) {
                const result = await p.fn(p.key, text, summary);
                if (result && !result.startsWith(`Error calling`)) {
                    return { provider: p.name, model: p.modelName, verdict: result };
                }
            }
            return null;
        }));

        aiVerdicts.push(...results.filter(r => r !== null));
        console.log(`Done. (${aiVerdicts.length} verdicts generated)`);
    }

    // Output Report
    console.log("\n=========================================");
    console.log(`   OVERALL GEO SCORE: ${overallScore}/100`);
    console.log(`   PROJECTED SCORE:   ${projectedScore}/100`);
    console.log("=========================================");
    console.log(`1. Authority & Trust: ${authority.score}/100`);
    console.log(`2. Entity Clarity:    ${entity.score}/100`);
    console.log(`3. AI Readiness:      ${aiReadiness.score}/100`);
    console.log(`4. Structured Data:   ${structuredData.score}/100`);
    console.log(`5. LLM Seeding:       ${seeding.score}/100`);
    console.log("=========================================");

    if (aiVerdicts.length > 0) {
        console.log("\n🤖 AI VERDICTS:");
        aiVerdicts.forEach(v => {
            console.log(`\n--- ${v.provider} (${v.model}) Verdict ---`);
            console.log(v.verdict);
        });
    }

    // Save Report
    const filename = `geo_audit_${new URL(url).hostname}.md`;
    let report = `# 🤖 GEO Audit Report for ${url}\n\n**Date:** ${new Date().toLocaleDateString()}\n**Overall GEO Score:** ${overallScore}/100\n**Projected Score:** ${projectedScore}/100\n\n`;

    // Robots Section
    report += `## 🤖 Robots.txt & Crawlability\n- **Status:** ${robots.status}\n`;
    if (robots.sitemaps && robots.sitemaps.length > 0) {
        report += `- **Sitemaps Found:** ${robots.sitemaps.length}\n`;
        robots.sitemaps.forEach(s => report += `  - ${s}\n`);
    }
    if (robots.contentPreview) {
        report += `\n**Preview (First 5 lines):**\n\`\`\`text\n${robots.contentPreview.split('\n').slice(0, 5).join('\n')}...\n\`\`\`\n`;
    }

    report += `\n## 1. Authority & Trust (Score: ${authority.score})\n${authority.findings.map(f => `- ${f}`).join('\n')}\n\n## 2. Entity Clarity (Score: ${entity.score})\n${entity.findings.map(f => `- ${f}`).join('\n')}\n\n## 3. AI Readiness (Score: ${aiReadiness.score})\n${aiReadiness.findings.map(f => `- ${f}`).join('\n')}\n\n## 4. Structured Data (Score: ${structuredData.score})\n${structuredData.findings.map(f => `- ${f}`).join('\n')}\n\n## 5. LLM Seeding (Score: ${seeding.score})\n${seeding.findings.map(f => `- ${f}`).join('\n')}`;
    
    if (aiVerdicts.length > 0) {
        aiVerdicts.forEach(v => {
            report += `\n\n## 🧠 AI Verdict (via ${v.provider} - ${v.model})\n${v.verdict}`;
        });
    }

    fs.writeFileSync(filename, report);
    console.log(`\n📄 Report saved to: ${filename}`);
}

runCli();

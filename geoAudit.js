const axios = require('axios');
const cheerio = require('cheerio');
const robotsParser = require('robots-parser');
const OpenAI = require('openai');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { URL } = require('url');

const USER_AGENT = 'GEO-Audit-Tool/1.0 (Educational Purpose; +http://example.com)';

async function fetchContent(url) {
    try {
        const response = await axios.get(url, {
            headers: { 'User-Agent': USER_AGENT },
            timeout: 10000
        });
        return { html: response.data, error: null };
    } catch (error) {
        return { html: null, error: error.message };
    }
}

async function checkRobotsTxt(url) {
    try {
        const parsedUrl = new URL(url);
        const robotsUrl = `${parsedUrl.protocol}//${parsedUrl.host}/robots.txt`;
        const robots = robotsParser(robotsUrl, USER_AGENT);
        
        // We need to fetch the robots.txt content first
        try {
            const response = await axios.get(robotsUrl, { timeout: 5000 });
            // Re-initialize with content because robots-parser usually fetches if passed a URL, 
            // but the library signature is `robotsParser(url, userAgent)` for checking? 
            // Actually `robots-parser` takes URL and content in constructor, OR checks later.
            // Let's check documentation pattern: 
            // const robots = robotsParser(url, content);
            // robots.isAllowed(url, ua);
            
            const robotsTxt = robotsParser(robotsUrl, response.data);
            const isAllowed = robotsTxt.isAllowed(url, USER_AGENT);
            const sitemaps = robotsTxt.getSitemaps();
            
            return { 
                allowed: isAllowed, 
                status: isAllowed ? "Allowed" : "Disallowed by robots.txt",
                sitemaps: sitemaps,
                contentPreview: response.data.substring(0, 500) // First 500 chars
            };
        } catch (e) {
            // robots.txt might not exist
            return { allowed: true, status: "Could not check robots.txt (404/Error), assuming allowed.", sitemaps: [], contentPreview: null };
        }
    } catch (e) {
        return { allowed: true, status: "Invalid URL for robots check.", sitemaps: [], contentPreview: null };
    }
}

function extractText($) {
    // Clone to not modify original
    const $clone = $.root().clone();
    $clone.find('script, style, noscript, iframe, header, footer, nav').remove();
    return $clone.text().replace(/\s+/g, ' ').trim();
}

function analyzeAuthorityTrust($, text, url) {
    let score = 0;
    const findings = [];
    const lowerText = text.toLowerCase();

    // 1. External Links & Social Signals
    const links = [];
    $('a').each((i, el) => {
        const href = $(el).attr('href');
        if (href) links.push(href);
    });
    
    const socialDomains = ['twitter.com', 'x.com', 'linkedin.com', 'facebook.com', 'instagram.com', 'youtube.com'];
    const foundSocials = socialDomains.filter(d => links.some(l => l.includes(d)));
    
    if (foundSocials.length > 0) {
        score += 20;
        findings.push(`✅ Found social media links: ${foundSocials.join(', ')}`);
    } else {
        findings.push("⚠️ No major social media links found.");
    }

    // 2. Institutional Pages
    const importantPages = ['about', 'contact', 'team', 'privacy', 'terms'];
    const foundPages = importantPages.filter(p => links.some(l => l.toLowerCase().includes(p)));

    if (foundPages.length >= 3) {
        score += 30;
        findings.push(`✅ Strong institutional pages found: ${foundPages.join(', ')}`);
    } else if (foundPages.length > 0) {
        score += 15;
        findings.push(`⚠️ Some institutional pages found: ${foundPages.join(', ')}`);
    } else {
        findings.push("❌ Missing key pages (About, Contact, Privacy).");
    }

    // 3. Author Signals
    const authorKeywords = ['written by', 'author', 'published by', 'editorial', 'reviewer'];
    if (authorKeywords.some(kw => lowerText.includes(kw))) {
        score += 20;
        findings.push("✅ Author/Editorial signals detected.");
    } else {
        findings.push("⚠️ No clear author or editorial bylines detected.");
    }

    // 4. HTTPS
    if (url.startsWith('https')) {
        score += 10;
        findings.push("✅ Site uses HTTPS.");
    } else {
        findings.push("❌ Site is not using HTTPS.");
    }

    // 5. Copyright
    const currentYear = new Date().getFullYear().toString();
    if (lowerText.includes('copyright') || text.includes('©')) {
        if (text.includes(currentYear)) {
            score += 20;
            findings.push(`✅ Copyright indicates active maintenance (${currentYear}).`);
        } else {
            score += 10;
            findings.push("⚠️ Copyright found but might be outdated.");
        }
    } else {
        findings.push("⚠️ No copyright notice found.");
    }

    return { score: Math.min(score, 100), findings };
}

function analyzeEntityClarity($, text) {
    let score = 0;
    const findings = [];

    // 1. Title & Meta
    const title = $('title').text();
    const metaDesc = $('meta[name="description"]').attr('content');

    if (title && title.length > 10) {
        score += 20;
        findings.push("✅ Page title is present and descriptive.");
    } else {
        findings.push("❌ Page title is missing or too short.");
    }

    if (metaDesc && metaDesc.length > 50) {
        score += 20;
        findings.push("✅ Meta description is present and detailed.");
    } else {
        findings.push("⚠️ Meta description missing or thin.");
    }

    // 2. Headings
    const h1Count = $('h1').length;
    if (h1Count === 1) {
        score += 20;
        findings.push("✅ Single, clear H1 tag found.");
    } else if (h1Count > 1) {
        score += 10;
        findings.push("⚠️ Multiple H1 tags found.");
    } else {
        findings.push("❌ No H1 tag found.");
    }

    const h2Count = $('h2').length;
    if (h2Count > 0) {
        score += 20;
        findings.push(`✅ Good structure: ${h2Count} H2 subheadings found.`);
    } else {
        findings.push("⚠️ Lack of H2 subheadings.");
    }

    // 3. Content Length
    const wordCount = text.split(/\s+/).length;
    if (wordCount > 300) {
        score += 20;
        findings.push(`✅ Content length (${wordCount} words) sufficient.`);
    } else {
        findings.push("⚠️ Content is thin (<300 words).");
    }

    // 4. Explicit Entity Definition Heuristic (X is a Y)
    // Looking for patterns like "is a leading", "is a type of", "refers to"
    // This is a simple regex heuristic for "Entity Definition"
    const definitionPatterns = [
        /\bis (a|an|the) \w+ (company|platform|tool|service|solution|provider)/i,
        /refers to/i,
        /defined as/i,
        /known as/i
    ];
    
    // Check in first 1000 characters (introductions usually define entities)
    const introText = text.substring(0, 1000); 
    const foundDefinition = definitionPatterns.some(p => p.test(introText));
    
    if (foundDefinition) {
        score += 20; // Bonus points
        findings.push("✅ Detected explicit entity definition (e.g., 'X is a Y').");
    } else {
        findings.push("⚠️ No clear explicit entity definition detected near top.");
    }

    return { score: Math.min(score, 100), findings };
}

function analyzeAIReadiness($, text) {
    let score = 0;
    const findings = [];

    // 1. Lists
    const listCount = $('ul, ol').length;
    if (listCount > 0) {
        score += 25;
        findings.push(`✅ Found ${listCount} lists (good for extraction).`);
    } else {
        findings.push("⚠️ No lists found.");
    }

    // 2. Tables
    if ($('table').length > 0) {
        score += 25;
        findings.push("✅ Found data tables.");
    } else {
        findings.push("⚠️ No tables found.");
    }

    // 3. FAQ
    const headers = $('h1, h2, h3, h4, h5, h6').text().toLowerCase();
    if (headers.includes('faq') || headers.includes('frequently asked')) {
        score += 25;
        findings.push("✅ Explicit FAQ section detected.");
    } else if ((headers.match(/\?/g) || []).length >= 2) {
        score += 15;
        findings.push("✅ Headers phrased as questions.");
    } else {
        findings.push("⚠️ No explicit FAQ or question-based headers.");
    }

    // 4. Short Paragraphs
    let shortParaCount = 0;
    let totalPara = 0;
    $('p').each((i, el) => {
        const txt = $(el).text().trim();
        const words = txt.split(/\s+/).length;
        if (words > 5) {
            totalPara++;
            if (words < 40) shortParaCount++;
        }
    });

    if (totalPara > 0 && (shortParaCount / totalPara) > 0.3) {
        score += 25;
        findings.push("✅ Good use of short, concise paragraphs.");
    } else {
        findings.push("⚠️ Paragraphs may be too dense.");
    }

    return { score: Math.min(score, 100), findings };
}

function analyzeStructuredData($) {
    let score = 0;
    const findings = [];
    const detectedTypes = new Set();

    $('script[type="application/ld+json"]').each((i, el) => {
        try {
            const data = JSON.parse($(el).html());
            const processItem = (item) => {
                if (item['@type']) {
                    // @type can be a string or array
                    if (Array.isArray(item['@type'])) {
                         item['@type'].forEach(t => detectedTypes.add(t));
                    } else {
                         detectedTypes.add(item['@type']);
                    }
                }
                if (item['@graph']) {
                    item['@graph'].forEach(g => processItem(g));
                }
            };
            
            if (Array.isArray(data)) {
                data.forEach(d => processItem(d));
            } else {
                processItem(data);
            }
        } catch (e) {
            // ignore parse errors
        }
    });

    if (detectedTypes.size > 0) {
        score += 40;
        findings.push(`✅ Found JSON-LD types: ${Array.from(detectedTypes).join(', ')}`);
        
        const highValue = ['Organization', 'FAQPage', 'Article', 'Product', 'BreadcrumbList'];
        const foundHighValue = Array.from(detectedTypes).filter(t => highValue.includes(t));
        
        if (foundHighValue.length > 0) {
            score += 40;
            findings.push(`✅ High-value schemas present: ${foundHighValue.join(', ')}`);
        } else {
            score += 10;
            findings.push("⚠️ Basic schemas found, but missing high-value types.");
        }
        
        if (detectedTypes.size > 1) {
            score += 20;
            findings.push("✅ Multiple entity types defined.");
        }
    } else {
        findings.push("❌ No JSON-LD Structured Data found.");
    }

    return { score: Math.min(score, 100), findings };
}

function analyzeLLMSeeding($, text) {
    let score = 0;
    const findings = [];
    const lowerText = text.toLowerCase();

    // 1. Ethics
    const ethicsKeywords = ['privacy policy', 'terms of service', 'data usage', 'cookie policy'];
    const foundEthics = ethicsKeywords.filter(kw => lowerText.includes(kw));
    
    if (foundEthics.length >= 2) {
        score += 40;
        findings.push(`✅ Ethical signals found: ${foundEthics.slice(0, 3).join(', ')}...`);
    } else {
        findings.push("⚠️ Limited ethical/data usage statements.");
    }

    // 2. AI Terms
    const aiKeywords = ['artificial intelligence', ' llm ', 'machine learning', 'generative ai', 'open data'];
    const foundAI = aiKeywords.filter(kw => lowerText.includes(kw));
    
    if (foundAI.length > 0) {
        score += 20;
        findings.push(`✅ Content mentions AI/LLM terms: ${foundAI.slice(0, 3).join(', ')}...`);
    } else {
        findings.push("ℹ️ No specific AI/LLM terminology found.");
    }

    // 3. Robots Meta
    const robotsMeta = $('meta[name="robots"]').attr('content');
    if (robotsMeta && robotsMeta.toLowerCase().includes('noindex')) {
        return { score: 0, findings: ["❌ Meta robots set to 'noindex'."] };
    } else {
        score += 20;
        findings.push("✅ No restrictive meta robots tag found.");
    }

    // 4. Alt Text
    const imgs = $('img');
    let withAlt = 0;
    imgs.each((i, el) => {
        if ($(el).attr('alt')) withAlt++;
    });
    
    if (imgs.length === 0) {
        score += 20;
        findings.push("ℹ️ No images found.");
    } else {
        const ratio = withAlt / imgs.length;
        if (ratio > 0.8) {
            score += 20;
            findings.push("✅ High accessibility (Alt text).");
        } else if (ratio > 0.4) {
            score += 10;
            findings.push("⚠️ Some images missing alt text.");
        } else {
            findings.push("❌ Poor accessibility (Missing alt text).");
        }
    }

    return { score: Math.min(score, 100), findings };
}

async function getOpenAIAnalysis(apiKey, text, summary) {
    if (!apiKey) return null;
    
    const openai = new OpenAI({ apiKey });
    
    const prompt = `
    You are a GEO (Generative Engine Optimization) expert. I have analyzed a website page and calculated the following heuristic scores:
    ${JSON.stringify(summary, null, 2)}
    
    Here is a snippet of the website content (first 2000 chars):
    "${text.substring(0, 2000)}..."
    
    Based on this, provide:
    1. A "Verdict" on how well this page is optimized for AI Search (GEO).
    2. 3 High-Impact "Next Steps" to improve visibility in LLM answers.
    3. A brief "Strengths" and "Weaknesses" summary.
    
    Format the output as Markdown.
    `;
    
    try {
        const completion = await openai.chat.completions.create({
            messages: [
                { role: "system", content: "You are a helpful SEO and GEO auditor." },
                { role: "user", content: prompt }
            ],
            model: "gpt-3.5-turbo",
            max_tokens: 500
        });
        return completion.choices[0].message.content;
    } catch (e) {
        return `Error calling OpenAI: ${e.message}`;
    }
}

async function getGeminiAnalysis(apiKey, text, summary) {
    if (!apiKey) return null;

    try {
        const genAI = new GoogleGenerativeAI(apiKey);
        const model = genAI.getGenerativeModel({ model: "gemini-2.0-flash" });

        const prompt = `
        You are a GEO (Generative Engine Optimization) expert. I have analyzed a website page and calculated the following heuristic scores:
        ${JSON.stringify(summary, null, 2)}
        
        Here is a snippet of the website content (first 2000 chars):
        "${text.substring(0, 2000)}..."
        
        Based on this, provide:
        1. A "Verdict" on how well this page is optimized for AI Search (GEO).
        2. 3 High-Impact "Next Steps" to improve visibility in LLM answers.
        3. A brief "Strengths" and "Weaknesses" summary.
        
        Format the output as Markdown.
        `;

        const result = await model.generateContent(prompt);
        const response = await result.response;
        return response.text();
    } catch (e) {
        return `Error calling Gemini: ${e.message}`;
    }
}

async function getPerplexityAnalysis(apiKey, text, summary) {
    if (!apiKey) return null;
    
    const perplexity = new OpenAI({ 
        apiKey: apiKey,
        baseURL: 'https://api.perplexity.ai'
    });
    
    const prompt = `
    You are a GEO (Generative Engine Optimization) expert. I have analyzed a website page and calculated the following heuristic scores:
    ${JSON.stringify(summary, null, 2)}
    
    Here is a snippet of the website content (first 2000 chars):
    "${text.substring(0, 2000)}..."
    
    Based on this, provide:
    1. A "Verdict" on how well this page is optimized for AI Search (GEO).
    2. 3 High-Impact "Next Steps" to improve visibility in LLM answers.
    3. A brief "Strengths" and "Weaknesses" summary.
    
    Format the output as Markdown.
    `;
    
    try {
        const completion = await perplexity.chat.completions.create({
            messages: [
                { role: "system", content: "You are a helpful SEO and GEO auditor." },
                { role: "user", content: prompt }
            ],
            model: "sonar-pro",
            max_tokens: 500
        });
        return completion.choices[0].message.content;
    } catch (e) {
        return `Error calling Perplexity: ${e.message}`;
    }
}

module.exports = {
    fetchContent,
    checkRobotsTxt,
    extractText,
    analyzeAuthorityTrust,
    analyzeEntityClarity,
    analyzeAIReadiness,
    analyzeStructuredData,
    analyzeLLMSeeding,
    getOpenAIAnalysis,
    getGeminiAnalysis,
    getPerplexityAnalysis
};

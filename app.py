import streamlit as st
import requests
from bs4 import BeautifulSoup
import validators
import json
import re
from urllib.parse import urlparse, urljoin
import urllib.robotparser
import time
import os

# Optional: NLTK for more advanced text processing
# We will use basic NLTK features if available, otherwise fallback to string methods
try:
    import nltk
    from nltk.tokenize import sent_tokenize, word_tokenize
    from nltk.corpus import stopwords
    
    # Download necessary NLTK data
    try:
        nltk.data.find('tokenizers/punkt')
    except LookupError:
        nltk.download('punkt', quiet=True)
    try:
        nltk.data.find('corpora/stopwords')
    except LookupError:
        nltk.download('stopwords', quiet=True)
        
    NLTK_AVAILABLE = True
except ImportError:
    NLTK_AVAILABLE = False

# --- Configuration & Constants ---
USER_AGENT = 'GEO-Audit-Tool/1.0 (Educational Purpose; +http://example.com)'
TIMEOUT = 10

# --- Helper Functions ---

def get_domain(url):
    parsed = urlparse(url)
    return parsed.netloc

def check_robots_txt(url):
    """
    Checks if the URL is allowed by robots.txt.
    Returns (is_allowed, reason/status)
    """
    parsed = urlparse(url)
    base_url = f"{parsed.scheme}://{parsed.netloc}"
    robots_url = urljoin(base_url, '/robots.txt')
    
    rp = urllib.robotparser.RobotFileParser()
    rp.set_url(robots_url)
    
    try:
        rp.read()
        can_fetch = rp.can_fetch(USER_AGENT, url)
        return can_fetch, "Allowed" if can_fetch else "Disallowed by robots.txt"
    except Exception as e:
        # If robots.txt is missing or unreachable, we usually assume allowed, 
        # but it's good to note the error.
        return True, f"Could not check robots.txt ({str(e)}), assuming allowed."

def fetch_content(url):
    """
    Fetches the HTML content of the URL.
    """
    headers = {'User-Agent': USER_AGENT}
    try:
        response = requests.get(url, headers=headers, timeout=TIMEOUT)
        response.raise_for_status()
        return response.text, None
    except requests.exceptions.RequestException as e:
        return None, str(e)

def extract_text_from_html(soup):
    """
    Extracts visible text from the HTML soup without modifying the soup object.
    """
    blacklist = ['script', 'style', 'noscript', 'iframe']
    
    texts = []
    for t in soup.find_all(string=True):
        if t.parent.name not in blacklist:
            texts.append(t.strip())
            
    text = ' '.join(t for t in texts if t)
    return text

# --- Analysis Functions ---

def analyze_authority_trust(soup, text, url):
    """
    Analyzes E-E-A-T signals.
    """
    score = 0
    findings = []
    
    # 1. External Links & Social Signals
    links = [a.get('href', '') for a in soup.find_all('a', href=True)]
    social_domains = ['twitter.com', 'x.com', 'linkedin.com', 'facebook.com', 'instagram.com', 'youtube.com']
    found_socials = [d for d in social_domains if any(d in l for l in links)]
    
    if found_socials:
        score += 20
        findings.append(f"✅ Found social media links: {', '.join(found_socials)}")
    else:
        findings.append("⚠️ No major social media links found (affects trust).")

    # 2. Institutional Pages (About, Contact, Privacy)
    important_pages = ['about', 'contact', 'team', 'privacy', 'terms']
    found_pages = []
    for page in important_pages:
        if any(page in l.lower() for l in links):
            found_pages.append(page)
            
    if len(found_pages) >= 3:
        score += 30
        findings.append(f"✅ Strong institutional pages found: {', '.join(found_pages)}")
    elif len(found_pages) > 0:
        score += 15
        findings.append(f"⚠️ Some institutional pages found: {', '.join(found_pages)}")
    else:
        findings.append("❌ Missing key pages (About, Contact, Privacy).")

    # 3. Author Signals
    author_keywords = ['written by', 'author', 'published by', 'editorial', 'reviewer']
    found_authors = [kw for kw in author_keywords if kw in text.lower()]
    if found_authors:
        score += 20
        findings.append(f"✅ Author/Editorial signals detected.")
    else:
        findings.append("⚠️ No clear author or editorial bylines detected in text.")

    # 4. HTTPS check
    if url.startswith('https'):
        score += 10
        findings.append("✅ Site uses HTTPS.")
    else:
        findings.append("❌ Site is not using HTTPS.")
        
    # 5. Domain Age / Copyright (Heuristic)
    if "©" in text or "copyright" in text.lower():
        # check for current year
        import datetime
        current_year = str(datetime.datetime.now().year)
        if current_year in text:
             score += 20
             findings.append(f"✅ Copyright indicates active maintenance ({current_year}).")
        else:
             score += 10
             findings.append("⚠️ Copyright found but might be outdated.")
    else:
        findings.append("⚠️ No copyright notice found.")

    return min(score, 100), findings

def analyze_entity_clarity(soup, text):
    """
    Analyzes how clearly entities are defined.
    """
    score = 0
    findings = []
    
    # 1. Title and Meta Description
    title = soup.title.string if soup.title else ""
    meta_desc = soup.find('meta', attrs={'name': 'description'})
    meta_desc_content = meta_desc['content'] if meta_desc else ""
    
    if title and len(title) > 10:
        score += 20
        findings.append("✅ Page title is present and descriptive.")
    else:
        findings.append("❌ Page title is missing or too short.")
        
    if meta_desc_content and len(meta_desc_content) > 50:
        score += 20
        findings.append("✅ Meta description is present and detailed.")
    else:
        findings.append("⚠️ Meta description missing or thin.")

    # 2. Heading Hierarchy
    h1s = soup.find_all('h1')
    if len(h1s) == 1:
        score += 20
        findings.append("✅ Single, clear H1 tag found.")
    elif len(h1s) > 1:
        score += 10
        findings.append("⚠️ Multiple H1 tags found (can confuse topic).")
    else:
        findings.append("❌ No H1 tag found.")
        
    h2s = soup.find_all('h2')
    if h2s:
        score += 20
        findings.append(f"✅ Good structure: {len(h2s)} H2 subheadings found.")
    else:
        findings.append("⚠️ Lack of H2 subheadings reduces content structure.")

    # 3. Content Length & Entity Density (Simple heuristic)
    word_count = len(text.split())
    if word_count > 300:
        score += 20
        findings.append(f"✅ Content length ({word_count} words) sufficient for entity context.")
    else:
        findings.append("⚠️ Content is thin (<300 words), making entity grounding hard.")

    return min(score, 100), findings

def analyze_ai_readiness(soup, text):
    """
    Analyzes formatting for LLM parsing (FAQs, lists, concise answers).
    """
    score = 0
    findings = []
    
    # 1. Lists (ul/ol)
    lists = soup.find_all(['ul', 'ol'])
    if len(lists) > 0:
        score += 25
        findings.append(f"✅ Found {len(lists)} lists (good for extraction).")
    else:
        findings.append("⚠️ No lists found. LLMs love structured lists.")
        
    # 2. Table Usage
    tables = soup.find_all('table')
    if tables:
        score += 25
        findings.append("✅ Found data tables (excellent for structured data).")
    else:
        findings.append("⚠️ No tables found.")

    # 3. FAQ Detection
    # Look for "FAQ" in headers or patterns of Question ? -> Answer
    headers = soup.find_all(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
    faq_headers = [h for h in headers if 'faq' in h.get_text().lower() or 'frequently asked' in h.get_text().lower()]
    
    if faq_headers:
        score += 25
        findings.append("✅ Explicit FAQ section detected.")
    else:
        # Check for question marks in headers
        question_headers = [h for h in headers if '?' in h.get_text()]
        if len(question_headers) >= 2:
            score += 15
            findings.append("✅ Headers phrased as questions (good for voice/AI search).")
        else:
            findings.append("⚠️ No explicit FAQ or question-based headers found.")

    # 4. Short Paragraphs
    paragraphs = soup.find_all('p')
    short_paragraphs = [p for p in paragraphs if len(p.get_text().split()) < 40 and len(p.get_text().split()) > 5]
    if len(short_paragraphs) / (len(paragraphs) + 1) > 0.3:
        score += 25
        findings.append("✅ Good use of short, concise paragraphs.")
    else:
        findings.append("⚠️ Paragraphs may be too dense. Break them up for better parsing.")

    return min(score, 100), findings

def analyze_structured_data(soup):
    """
    Checks for Schema.org JSON-LD.
    """
    score = 0
    findings = []
    
    schemas = soup.find_all('script', type='application/ld+json')
    if not schemas:
        return 0, ["❌ No JSON-LD Structured Data found."]
    
    score += 40
    findings.append(f"✅ Found {len(schemas)} JSON-LD script block(s).")
    
    detected_types = []
    for schema in schemas:
        try:
            data = json.loads(schema.string)
            # data can be a list or dict
            if isinstance(data, dict):
                if '@type' in data:
                    detected_types.append(data['@type'])
                if '@graph' in data: # Yoast style
                    for item in data['@graph']:
                         if '@type' in item:
                             detected_types.append(item['@type'])
            elif isinstance(data, list):
                for item in data:
                    if '@type' in item:
                        detected_types.append(item['@type'])
        except:
            continue
            
    if detected_types:
        findings.append(f"✅ Detected Schema Types: {', '.join(set(detected_types))}")
        
        high_value_schemas = ['Organization', 'FAQPage', 'Article', 'Product', 'BreadcrumbList']
        found_high_value = [t for t in detected_types if t in high_value_schemas]
        
        if found_high_value:
            score += 40
            findings.append(f"✅ High-value schemas present: {', '.join(found_high_value)}")
        else:
            score += 10
            findings.append("⚠️ Basic schemas found, but missing high-value types (Organization, FAQPage).")
            
        # Check for Graph nesting
        if len(detected_types) > 1:
             score += 20
             findings.append("✅ Multiple entity types defined (Entity Graph potential).")
    else:
        findings.append("⚠️ JSON-LD found but could not parse types.")

    return min(score, 100), findings

def analyze_llm_seeding(soup, text):
    """
    Checks for ethical signals and LLM-friendly terms.
    """
    score = 0
    findings = []
    
    text_lower = text.lower()
    
    # 1. Ethics & Data Usage
    ethics_keywords = ['privacy policy', 'terms of service', 'data usage', 'cookie policy', 'transparency']
    found_ethics = [kw for kw in ethics_keywords if kw in text_lower]
    
    if len(found_ethics) >= 2:
        score += 40
        findings.append(f"✅ Ethical signals found: {', '.join(found_ethics[:3])}...")
    else:
        findings.append("⚠️ Limited ethical/data usage statements.")
        
    # 2. AI/LLM specific mentions (Seeding)
    # Does the site talk about AI? Or explicitly mention how its data can be used?
    ai_keywords = ['artificial intelligence', ' llm ', 'machine learning', 'generative ai', 'open data']
    found_ai = [kw for kw in ai_keywords if kw in text_lower]
    
    if found_ai:
        score += 20
        findings.append(f"✅ Content mentions AI/LLM terms: {', '.join(found_ai[:3])}...")
    else:
        findings.append("ℹ️ No specific AI/LLM terminology found (neutral).")

    # 3. Robot/Crawler Meta Tags
    meta_robots = soup.find('meta', attrs={'name': 'robots'})
    if meta_robots:
        content = meta_robots.get('content', '').lower()
        if 'noindex' in content:
            score = 0 # Kill score if noindex
            findings.append("❌ Meta robots set to 'noindex'. AI cannot see this page.")
            return score, findings
        else:
            score += 20
            findings.append("✅ Meta robots allows indexing.")
    else:
        score += 20
        findings.append("✅ No restrictive meta robots tag found.")
        
    # 4. Accessibility (Proxy for Machine Readability)
    # Check if images have alt tags
    images = soup.find_all('img')
    if images:
        images_with_alt = [img for img in images if img.get('alt')]
        ratio = len(images_with_alt) / len(images)
        if ratio > 0.8:
             score += 20
             findings.append("✅ High accessibility: Most images have alt text.")
        elif ratio > 0.4:
             score += 10
             findings.append("⚠️ Some images missing alt text.")
        else:
             findings.append("❌ Poor accessibility: Most images lack alt text.")
    else:
        score += 20 # Text only is readable
        findings.append("ℹ️ No images found.")

    return min(score, 100), findings

def get_openai_analysis(api_key, text, scores_summary):
    """
    Uses OpenAI to generate a sophisticated summary and verdict.
    """
    if not api_key:
        return None
    
    client = openai.OpenAI(api_key=api_key)
    
    prompt = f"""
    You are a GEO (Generative Engine Optimization) expert. I have analyzed a website page and calculated the following heuristic scores:
    {json.dumps(scores_summary, indent=2)}
    
    Here is a snippet of the website content (first 2000 chars):
    "{text[:2000]}..."
    
    Based on this, provide:
    1. A "Verdict" on how well this page is optimized for AI Search (GEO).
    2. 3 High-Impact "Next Steps" to improve visibility in LLM answers.
    3. A brief "Strengths" and "Weaknesses" summary.
    
    Format the output as Markdown.
    """
    
    try:
        response = client.chat.completions.create(
            model="gpt-3.5-turbo",
            messages=[
                {"role": "system", "content": "You are a helpful SEO and GEO auditor."},
                {"role": "user", "content": prompt}
            ],
            max_tokens=500
        )
        return response.choices[0].message.content
    except Exception as e:
        return f"Error calling OpenAI: {str(e)}"

# --- Main App Logic ---

def main():
    st.set_page_config(page_title="GEO Audit Tool", page_icon="🤖", layout="wide")
    
    st.title("🤖 Generative Engine Optimization (GEO) Audit Tool")
    st.markdown("""
    This tool analyzes websites for **Generative Engine Optimization (GEO)**. 
    Unlike traditional SEO, GEO focuses on optimizing content for **AI models (LLMs)**, 
    ensuring your entity is understood, trusted, and cited by AI.
    """)
    
    # Sidebar
    st.sidebar.header("Configuration")
    api_key = st.sidebar.text_input("OpenAI API Key (Optional)", type="password", help="For advanced AI-powered summary")
    
    # Input
    url = st.text_input("Enter Website URL to Audit:", placeholder="https://example.com")
    
    if st.button("Run GEO Audit"):
        if not url:
            st.error("Please enter a valid URL.")
            return
            
        if not validators.url(url):
            st.error("Invalid URL format. Please include http:// or https://")
            return

        with st.status("Auditing website...", expanded=True) as status:
            # 1. Robots.txt check
            st.write("🔍 Checking robots.txt...")
            allowed, robots_msg = check_robots_txt(url)
            if not allowed:
                st.warning(robots_msg)
                st.write("Proceeding for educational purposes...")
            else:
                st.success(robots_msg)
                
            # 2. Fetch Content
            st.write("🌐 Fetching website content...")
            html_content, error = fetch_content(url)
            
            if error:
                status.update(label="Audit Failed", state="error")
                st.error(f"Failed to fetch URL: {error}")
                return
            
            soup = BeautifulSoup(html_content, 'html.parser')
            text_content = extract_text_from_html(soup)
            st.write(f"✅ Content fetched ({len(text_content)} characters text).")
            
            # 3. Analyze
            st.write("🧠 Analyzing GEO Signals...")
            
            # Authority
            auth_score, auth_findings = analyze_authority_trust(soup, text_content, url)
            
            # Entity Clarity
            entity_score, entity_findings = analyze_entity_clarity(soup, text_content)
            
            # AI Readiness
            ai_score, ai_findings = analyze_ai_readiness(soup, text_content)
            
            # Structured Data
            struct_score, struct_findings = analyze_structured_data(soup)
            
            # LLM Seeding
            seed_score, seed_findings = analyze_llm_seeding(soup, text_content)
            
            # Overall Calculation
            overall_score = int((auth_score + entity_score + ai_score + struct_score + seed_score) / 5)
            
            status.update(label="Audit Complete!", state="complete", expanded=False)
            
        # --- Display Results ---
        
        st.divider()
        
        # Top Level Metrics
        c1, c2, c3 = st.columns(3)
        with c1:
            st.metric("Overall GEO Score", f"{overall_score}/100")
        with c2:
            st.metric("Authority Score", f"{auth_score}/100")
        with c3:
            st.metric("Structured Data", f"{struct_score}/100")
            
        # Projected Score Calculation (Simple logic: assume 20% boost from fixes)
        projected_score = min(overall_score + 20, 100)
        st.caption(f"🚀 Projected Score after fixes: **{projected_score}/100**")

        st.divider()

        # Detailed Report
        st.header("📋 Detailed GEO Audit Report")
        
        # Tabs for categories
        tab1, tab2, tab3, tab4, tab5 = st.tabs([
            "Authority (E-E-A-T)", 
            "Entity Clarity", 
            "AI Readiness", 
            "Structured Data", 
            "Ethical Signals"
        ])
        
        with tab1:
            st.subheader(f"Score: {auth_score}/100")
            for f in auth_findings:
                st.markdown(f"- {f}")
                
        with tab2:
            st.subheader(f"Score: {entity_score}/100")
            for f in entity_findings:
                st.markdown(f"- {f}")

        with tab3:
            st.subheader(f"Score: {ai_score}/100")
            for f in ai_findings:
                st.markdown(f"- {f}")
                
        with tab4:
            st.subheader(f"Score: {struct_score}/100")
            for f in struct_findings:
                st.markdown(f"- {f}")
                
        with tab5:
            st.subheader(f"Score: {seed_score}/100")
            for f in seed_findings:
                st.markdown(f"- {f}")

        st.divider()

        # LLM Verdict (or Heuristic Summary)
        st.header("🤖 AI Verdict & Next Steps")
        
        if api_key:
            import openai # Re-import to ensure it's available
            with st.spinner("Generating AI Analysis from OpenAI..."):
                scores_summary = {
                    "authority": auth_score,
                    "entity": entity_score,
                    "ai_readiness": ai_score,
                    "structured_data": struct_score,
                    "ethics": seed_score,
                    "overall": overall_score
                }
                ai_analysis = get_openai_analysis(api_key, text_content, scores_summary)
                if ai_analysis:
                    st.markdown(ai_analysis)
                else:
                    st.error("Failed to generate AI analysis.")
        else:
            st.info("💡 Tip: Add an OpenAI API Key in the sidebar for a dynamic, AI-generated summary.")
            
            # Fallback Heuristic Verdict
            st.subheader("Verdict")
            if overall_score > 80:
                st.success("Your site is **Excellent** for GEO! It is highly structured, authoritative, and machine-readable.")
            elif overall_score > 50:
                st.warning("Your site is **Average**. It has some basics but lacks deep structured data and clear entity definitions.")
            else:
                st.error("Your site is **Poor** for GEO. It is likely hard for LLMs to parse and trust.")
                
            st.subheader("High-Impact Next Steps")
            st.markdown("""
            1. **Add JSON-LD Schema**: Ensure `Organization` and `FAQPage` schemas are present.
            2. **Improve FAQ Section**: Add a dedicated FAQ section with clear questions and concise answers.
            3. **Boost E-E-A-T**: Make sure Author bios and 'About Us' pages are prominent and linked.
            """)

        # --- Generate Downloadable Report ---
        report_md = f"""
# GEO Audit Report for {url}

**Date:** {time.strftime("%Y-%m-%d")}
**Overall GEO Score:** {overall_score}/100
**Projected Score:** {projected_score}/100

## 1. Authority & Trust (Score: {auth_score})
{chr(10).join(['- ' + f for f in auth_findings])}

## 2. Entity Clarity (Score: {entity_score})
{chr(10).join(['- ' + f for f in entity_findings])}

## 3. AI Readiness (Score: {ai_score})
{chr(10).join(['- ' + f for f in ai_findings])}

## 4. Structured Data (Score: {struct_score})
{chr(10).join(['- ' + f for f in struct_findings])}

## 5. LLM Seeding & Ethics (Score: {seed_score})
{chr(10).join(['- ' + f for f in seed_findings])}

---
*Generated by GEO Audit Tool*
"""
        st.download_button(
            label="Download Report as Markdown",
            data=report_md,
            file_name="geo_audit_report.md",
            mime="text/markdown"
        )

if __name__ == "__main__":
    main()

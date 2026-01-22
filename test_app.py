from app import fetch_content, analyze_authority_trust, analyze_entity_clarity, analyze_ai_readiness, analyze_structured_data, analyze_llm_seeding, extract_text_from_html
from bs4 import BeautifulSoup
import unittest

class TestGEOAudit(unittest.TestCase):
    def setUp(self):
        self.html = """
        <html>
            <head>
                <title>Test Page for GEO Audit</title>
                <meta name="description" content="This is a test page to verify the Generative Engine Optimization tool. It contains various signals.">
                <script type="application/ld+json">
                {
                  "@context": "https://schema.org",
                  "@type": "Organization",
                  "name": "Test Org",
                  "url": "http://www.test.com"
                }
                </script>
            </head>
            <body>
                <h1>Main Topic: AI Optimization</h1>
                <h2>Subtopic: How it works</h2>
                <p>This article is written by an Expert Author.</p>
                <p>Generative AI and LLMs are changing search.</p>
                <p>Please read our <a href="/terms">Terms of Service</a> and Data Usage Policy.</p>
                <ul>
                    <li>Point 1</li>
                    <li>Point 2</li>
                </ul>
                <a href="https://twitter.com/test">Twitter</a>
                <a href="/about">About Us</a>
                <img src="test.jpg" alt="Test Image">
                <footer>
                    <p>&copy; 2024 Test Org. <a href="/privacy">Privacy Policy</a></p>
                </footer>
            </body>
        </html>
        """
        self.soup = BeautifulSoup(self.html, 'html.parser')
        self.text = extract_text_from_html(self.soup)
        self.url = "https://www.test.com"

    def test_authority(self):
        score, findings = analyze_authority_trust(self.soup, self.text, self.url)
        print(f"\nAuthority Score: {score}")
        for f in findings: print(f)
        self.assertGreater(score, 0)
        self.assertTrue(any("HTTPS" in f for f in findings))
        self.assertTrue(any("social media" in f for f in findings))

    def test_entity_clarity(self):
        score, findings = analyze_entity_clarity(self.soup, self.text)
        print(f"\nEntity Score: {score}")
        for f in findings: print(f)
        self.assertGreater(score, 0)
        self.assertTrue(any("H1" in f for f in findings))

    def test_ai_readiness(self):
        score, findings = analyze_ai_readiness(self.soup, self.text)
        print(f"\nAI Readiness Score: {score}")
        for f in findings: print(f)
        self.assertGreater(score, 0)
        self.assertTrue(any("lists" in f for f in findings))

    def test_structured_data(self):
        score, findings = analyze_structured_data(self.soup)
        print(f"\nStructured Data Score: {score}")
        for f in findings: print(f)
        self.assertGreater(score, 0)
        self.assertTrue(any("Organization" in f for f in findings))

    def test_llm_seeding(self):
        score, findings = analyze_llm_seeding(self.soup, self.text)
        print(f"\nLLM Seeding Score: {score}")
        for f in findings: print(f)
        self.assertGreater(score, 0)
        self.assertTrue(any("Ethical" in f for f in findings))

if __name__ == '__main__':
    unittest.main()

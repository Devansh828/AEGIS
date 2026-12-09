import { useState, useId } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  Globe,
  Lock,
  Menu,
  Shield,
  X,
  Terminal,
  Activity,
  AlertTriangle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { createScan, getErrorMessage } from '../services/api';
import BrandLogo from '../components/BrandLogo';
import WorkplaceTargetSelector from '../components/WorkplaceTargetSelector';
import { SkipLink } from '../components/ui';
import { ThemeToggle } from '../components/ui/ThemeToggle';
import { Badge } from '../components/ui';
import AegisSentinelMascot, { type MascotPrompt } from '../components/AegisSentinelMascot';
import ConnectedNeuronsCanvas from '../components/ConnectedNeuronsCanvas';
import { useReducedMotion } from '../hooks/useReducedMotion';

const SAMPLE_PRESETS = [
  { label: 'GitHub', url: 'https://api.github.com' },
  { label: 'Stripe', url: 'https://api.stripe.com/v1/charges' },
  { label: 'JSONPlaceholder', url: 'https://jsonplaceholder.typicode.com/posts' },
  { label: 'HTTPBin', url: 'https://httpbin.org/get' },
];

const CURRENT_YEAR = new Date().getFullYear();

const ESTIMATOR_OPTIONS = [
  { id: 'tls', label: 'TLS 1.3 + forward secrecy', points: 25, hint: 'Certificate chain, AEAD ciphers' },
  { id: 'headers', label: 'HSTS, CSP, framing controls', points: 35, hint: 'Browser-enforced policy surface' },
  { id: 'leakage', label: 'Zero information leakage', points: 20, hint: 'No server banners or stack traces' },
  { id: 'reputation', label: 'Clean threat-intel signal', points: 20, hint: 'VirusTotal & Safe Browsing clear' },
];

const FAQ_ITEMS = [
  {
    q: 'Is this safe on production APIs?',
    a: 'Yes. AEGIS only runs observable, non-destructive probes. It does not fuzz, brute-force, or mutate data.',
  },
  {
    q: 'How do you prevent SSRF?',
    a: 'Every URL is resolved and checked against private and reserved ranges, including RFC 1918, loopback, and cloud metadata addresses.',
  },
  {
    q: 'How is the score calculated?',
    a: 'A weighted model across four pillars: TLS (25), headers (35), leakage (20), and reputation (20). Unassessed checks reduce coverage, not mystery.',
  },
  {
    q: 'Can I import OpenAPI specs?',
    a: 'Paste a spec URL or upload JSON/YAML, then scan individual operations with optional auth headers.',
  },
  {
    q: 'Can I export a report?',
    a: 'Every completed scan generates an audit-ready PDF with findings, evidence, and remediation guidance.',
  },
];

const PILLARS = [
  {
    n: '01',
    title: 'Transport',
    body: 'Protocol version, AEAD ciphers, certificate window, and hostname match.',
    evidence: 'TLS handshake · certificate chain',
    icon: Lock,
  },
  {
    n: '02',
    title: 'Headers',
    body: 'HSTS, CSP, nosniff, framing, and dangerous CORS on authenticated routes.',
    evidence: 'Response policy · CORS surface',
    icon: Shield,
  },
  {
    n: '03',
    title: 'Leakage',
    body: 'Server banners, X-Powered-By, stack traces, and credential redaction in evidence.',
    evidence: 'Body fingerprints · sanitised excerpts',
    icon: Terminal,
  },
  {
    n: '04',
    title: 'Reputation',
    body: 'VirusTotal and Safe Browsing, with a calm fallback when keys are absent.',
    evidence: 'Domain reputation · redirects',
    icon: Activity,
  },
];

const REPORT_ITEMS = [
  { label: 'Assessment score', detail: '0–100, weighted, with explicit coverage.' },
  { label: 'Findings ledger', detail: 'Severity, evidence, and remediation per failing check.' },
  { label: 'Request inspector', detail: 'Sanitised headers, body, redirects, and timing.' },
  { label: 'Lifecycle diagram', detail: 'Resolve → connect → exchange → verdict, node by node.' },
  { label: 'Latency samples', detail: 'Multi-probe timings with average and failure marks.' },
  { label: 'PDF audit export', detail: 'A portable record for review and sign-off.' },
];

export default function LandingPage() {
  const prefersReducedMotion = useReducedMotion();
  const navigate = useNavigate();
  const { session, user } = useAuth();
  const { currentWorkspace } = useWorkspace();
  const scanInputId = useId();
  const [targetUrl, setTargetUrl] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [mousePos, setMousePos] = useState({ x: 50, y: 50 });
  const [selectedChecks, setSelectedChecks] = useState<Record<string, boolean>>({
    tls: true,
    headers: true,
    leakage: false,
    reputation: true,
  });
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const estimatedScore = ESTIMATOR_OPTIONS.reduce(
    (acc, opt) => acc + (selectedChecks[opt.id] ? opt.points : 0),
    0,
  );
  const enabledCount = ESTIMATOR_OPTIONS.filter((opt) => selectedChecks[opt.id]).length;
  const grade = estimatedScore >= 90 ? 'A+' : estimatedScore >= 75 ? 'B' : estimatedScore >= 55 ? 'C' : 'F';

  const handleMouseMove = (e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    setMousePos({ x, y });
  };

  const handleScanSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const url = targetUrl.trim();
    if (!url) return toast.error('Enter an API URL to scan.');
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      return toast.error('URL must begin with http:// or https://');
    }
    try {
      setIsScanning(true);
      toast.loading('Initiating scan…', { id: 'scan-toast' });
      const targetWorkspaceId = user && currentWorkspace ? currentWorkspace.id : null;
      const scan = await createScan(url, 'Triggered from AEGIS landing page', targetWorkspaceId);
      toast.success('Scan initiated', { id: 'scan-toast' });
      navigate(`/scan/${scan.id}`);
    } catch (err) {
      toast.error(getErrorMessage(err), { id: 'scan-toast', duration: 5000 });
      setIsScanning(false);
    }
  };

  const handleSelectPrompt = (prompt: MascotPrompt) => {
    setTargetUrl(prompt.sampleUrl);
    const scanSection = document.getElementById('scan');
    if (scanSection) {
      scanSection.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    }
    const scanInput = document.getElementById(scanInputId);
    if (scanInput) {
      scanInput.focus();
    }
  };

  const navLinks = [
    { href: '#scan', label: 'Run a scan' },
    { href: '#report', label: 'Report' },
    { href: '#method', label: 'Method' },
    { href: '#questions', label: 'Questions' },
  ];

  return (
    <div className="page-landing refresh-site">
      <SkipLink />
      <header className="site-nav">
        <div className="site-nav-inner">
          <BrandLogo to="/" size="sm" subtitle="API security, made clear" />
          <nav className={`site-links ${mobileNavOpen ? 'is-open' : ''}`} aria-label="Page">
            {navLinks.map((item) => (
              <a key={item.href} href={item.href} onClick={() => setMobileNavOpen(false)}>
                {item.label}
              </a>
            ))}
          </nav>
          <div className="site-actions">
            <ThemeToggle className="site-theme-toggle" />
            {session ? (
              <Link to="/dashboard" className="site-account-link">
                Open console <ArrowRight size={16} />
              </Link>
            ) : (
              <Link to="/auth" className="site-signin-link">Sign in</Link>
            )}
            <a href="#scan" className="site-primary-link">
              Check an API <ArrowRight size={16} />
            </a>
          </div>
          <button
            type="button"
            className="site-menu-toggle"
            aria-label={mobileNavOpen ? 'Close navigation' : 'Open navigation'}
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen(!mobileNavOpen)}
          >
            {mobileNavOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        {/* Hero Section: Centered Hero + Connected Neurons Background */}
        <section
          id="scan"
          className="home-hero home-hero-centered relative overflow-hidden"
          onMouseMove={handleMouseMove}
        >
          {/* Interactive Connected Neurons Canvas Network */}
          <ConnectedNeuronsCanvas mousePos={mousePos} />

          {/* Subtle cursor-reactive ambient glow animation */}
          <div
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            style={{
              background: `radial-gradient(650px circle at ${mousePos.x}% ${mousePos.y}%, rgba(200, 90, 50, 0.08), rgba(31, 61, 43, 0.05) 40%, transparent 75%)`,
            }}
            aria-hidden="true"
          />

          <div className="home-hero-copy relative z-10 max-w-4xl mx-auto text-center px-4">
            <div className="home-eyebrow inline-flex items-center gap-2">
              <span className="home-eyebrow-dot" /> API SECURITY CHECKS, MADE SIMPLE
            </div>

            <h1 className="mt-5 font-sans text-4xl sm:text-5xl md:text-6xl font-bold tracking-tight text-ink leading-[1.08]">
              Know what your API is exposing.
            </h1>

            <p className="mt-4 text-muted text-base sm:text-lg max-w-2xl mx-auto leading-relaxed">
              Run a quick, read-only security review. Get a clear score, the evidence behind it, and practical next steps.
            </p>

            {/* Clean Centered Search Bar */}
            <div className="mx-auto mt-7 max-w-2xl">
              {user && (
                <WorkplaceTargetSelector
                  label="Which workplace are you working in?"
                  compact
                  className="mb-3 bg-paper/95 shadow-xs"
                />
              )}
              <form onSubmit={handleScanSubmit} className="home-scan-form home-scan-form-centered !mt-0">
                <label htmlFor={scanInputId} className="sr-only">Public API endpoint</label>
                <div className="home-scan-control">
                  <Globe size={18} className="text-muted" aria-hidden="true" />
                  <input
                    id={scanInputId}
                    type="url"
                    value={targetUrl}
                    onChange={(event) => setTargetUrl(event.target.value)}
                    placeholder="https://api.example.com/v1"
                    disabled={isScanning}
                    aria-label="Public API endpoint URL"
                  />
                  <button type="submit" disabled={isScanning || !targetUrl.trim()}>
                    {isScanning ? 'Starting…' : 'Run security check'} <ArrowRight size={17} aria-hidden="true" />
                  </button>
                </div>
              </form>
            </div>

            {/* "Try an example" Quick-Select Pills */}
            <div className="home-example-row justify-center mt-4 flex flex-wrap items-center gap-2">
              <span className="text-xs uppercase tracking-wider text-muted font-mono font-medium">Try an example</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {SAMPLE_PRESETS.map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => setTargetUrl(preset.url)}
                    disabled={isScanning}
                    className="example-pill"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="home-assurance justify-center mt-5">
              <Shield size={16} />
              <span>Read-only checks. No exploit payloads or data changes.</span>
            </div>
          </div>
        </section>

        {/* Hero Left-Right Split: Robot Mascot Panel Beside Report / Assessment Summary Section */}
        <section id="report" className="home-report-section py-14 px-4 sm:px-6 lg:px-8">
          <div className="max-w-7xl mx-auto">
            <div className="text-center max-w-2xl mx-auto mb-10">
              <span className="home-section-kicker">A REPORT YOU CAN USE</span>
              <h2 className="mt-2 font-sans text-3xl sm:text-4xl font-bold tracking-tight text-ink">
                Not just a score. A way forward.
              </h2>
              <p className="mt-3 text-muted text-base leading-relaxed">
                See what passed, what needs attention, and what to do next. Select any sentinel question to inspect live evidence.
              </p>
            </div>

            {/* Balanced Left-Right Split (No wide empty gap) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
              {/* Left Column (5 Cols): Robot Mascot Panel with Interactive Question Cards */}
              <div className="lg:col-span-5 flex flex-col justify-between">
                <AegisSentinelMascot onSelectPrompt={handleSelectPrompt} hideHeader />
              </div>

              {/* Right Column (7 Cols): Structured Report Assessment Summary */}
              <div className="lg:col-span-7 home-report-card flex flex-col justify-between rounded-3xl p-6 sm:p-8">
                <div>
                  <div className="home-report-card-head flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
                      <span className="font-mono text-[11px] font-bold tracking-wider uppercase text-muted">
                        SECURITY ASSESSMENT SUMMARY
                      </span>
                    </div>
                    <Badge variant="success" size="xs">Completed Probe</Badge>
                  </div>

                  <div className="home-report-score-line my-5 flex items-baseline justify-between">
                    <div>
                      <small className="block text-xs uppercase tracking-wider text-muted font-mono font-medium">Overall score</small>
                      <strong className="text-4xl sm:text-5xl font-sans font-bold !text-safe">
                        92<span className="text-xl text-muted font-normal">/100</span>
                      </strong>
                    </div>
                    <span className="home-report-grade font-mono text-sm font-bold !text-safe bg-safe/10 px-3 py-1 rounded-full border border-safe/25">
                      Good (Grade A+)
                    </span>
                  </div>

                  <div className="home-report-divider my-4 border-t border-line" />

                  <div className="home-report-line flex items-center justify-between text-sm font-medium">
                    <span className="text-ink font-semibold flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-high" aria-hidden="true" />
                      Content security policy
                    </span>
                    <Badge variant="warning" size="xs">Review needed</Badge>
                  </div>
                  <p className="home-report-evidence text-sm text-muted mt-1.5 mb-5">
                    Evidence: No Content-Security-Policy header was returned in API response.
                  </p>

                  <ul className="home-report-list grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6">
                    {REPORT_ITEMS.map((item, index) => (
                      <li key={item.label} className="flex gap-3 items-start p-3 rounded-xl border border-line bg-canvas transition-colors hover:bg-elevated hover:border-line-strong">
                        <span className="font-mono text-xs font-bold text-forest shrink-0 mt-0.5">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <div className="min-w-0 flex-1">
                          <strong className="block text-[13px] font-semibold text-ink leading-tight">{item.label}</strong>
                          <small className="block mt-0.5 text-[11.5px] text-muted leading-relaxed">{item.detail}</small>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="pt-3 border-t border-line flex items-center justify-between">
                  <a href="#scan" className="inline-flex min-h-8 items-center gap-2 py-1 text-sm font-semibold text-forest hover:underline">
                    Run your own check <ArrowRight size={15} />
                  </a>
                  <span className="font-mono text-xs text-muted">4 pillars verified</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Proof Ribbon */}
        <section className="home-proof" aria-label="What AEGIS checks">
          <div><strong>4</strong><span>security areas checked</span></div>
          <div><strong>0</strong><span>exploit payloads sent</span></div>
          <div><strong>Evidence</strong><span>behind every result</span></div>
          <div><strong>PDF</strong><span>shareable reports</span></div>
        </section>

        {/* How It Works: 4 Pillars Section (Preserved) */}
        <section id="method" className="home-section home-method">
          <div className="home-section-heading">
            <div>
              <span className="home-section-kicker">HOW IT WORKS</span>
              <h2>One check. Four clear answers.</h2>
            </div>
            <p>AEGIS checks public signals and explains what it found in everyday language.</p>
          </div>
          <div className="home-pillar-grid">
            {PILLARS.map((pillar, index) => (
              <article className="home-pillar-card" key={pillar.title}>
                <span className="home-pillar-number">0{index + 1}</span>
                <span className="home-pillar-icon"><pillar.icon size={20} /></span>
                <h3>{pillar.title}</h3>
                <p>{pillar.body}</p>
                <small>{pillar.evidence}</small>
              </article>
            ))}
          </div>
        </section>

        {/* Interactive Posture Estimator */}
        <section className="home-estimator-section" aria-label="Interactive posture estimator">
          <div className="home-estimator-copy">
            <span className="home-section-kicker">INTERACTIVE GUIDE</span>
            <h2>See what strong coverage looks like.</h2>
            <p>Choose the protections your API has today to see how they contribute to a sample score. This is a planning guide, not a scan result.</p>
            <div className="home-estimator-score">
              <div>
                <small>Example score</small>
                <strong>{estimatedScore}<span>/100</span></strong>
              </div>
              <span className="home-estimator-grade">Grade {grade}</span>
            </div>
            <div className="home-estimator-track">
              <span style={{ width: `${estimatedScore}%` }} />
            </div>
            <small className="home-estimator-note">{enabledCount} of 4 protections selected</small>
          </div>
          <div className="home-estimator-options">
            {ESTIMATOR_OPTIONS.map((option) => (
              <button
                className="home-estimator-option"
                key={option.id}
                type="button"
                aria-pressed={selectedChecks[option.id]}
                onClick={() => setSelectedChecks((current) => ({ ...current, [option.id]: !current[option.id] }))}
              >
                <span className={`home-estimator-check ${selectedChecks[option.id] ? 'selected' : ''}`}>
                  {selectedChecks[option.id] && <Check size={14} />}
                </span>
                <span>
                  <strong>{option.label}</strong>
                  <small>{option.hint}</small>
                </span>
                <em>+{option.points}</em>
              </button>
            ))}
          </div>
        </section>

        {/* FAQ Section */}
        <section id="questions" className="home-faq-section">
          <div className="home-faq-heading">
            <span className="home-section-kicker">COMMON QUESTIONS</span>
            <h2>Good to know before you scan.</h2>
            <p>Get more detail on how AEGIS works and what it checks.</p>
          </div>
          <div className="home-faq-list">
            {FAQ_ITEMS.map((item, index) => (
              <article className="home-faq-item" key={item.q}>
                <button
                  type="button"
                  aria-expanded={openFaq === index}
                  onClick={() => setOpenFaq(openFaq === index ? null : index)}
                >
                  <span>{item.q}</span>
                  <span>{openFaq === index ? '−' : '+'}</span>
                </button>
                {openFaq === index && <p>{item.a}</p>}
              </article>
            ))}
          </div>
        </section>

        {/* Final CTA Section */}
        <section className="home-final-cta">
          <div>
            <span className="home-section-kicker">START WITH ONE ENDPOINT</span>
            <h2>Get a clearer picture of your API.</h2>
            <p>Run a read-only security check and review the evidence for yourself.</p>
          </div>
          <div className="home-final-cta-actions mt-8 flex flex-wrap items-center justify-center gap-4">
            <a href="#scan" className="home-cta-primary">
              <span>Run a security check</span>
              <ArrowRight size={16} />
            </a>
            <Link to={session ? '/dashboard' : '/auth?mode=signup'} className="home-cta-secondary">
              {session ? 'Open your console' : 'Create an account'}
            </Link>
          </div>
        </section>
      </main>

      <footer className="home-footer">
        <BrandLogo to="/" size="sm" subtitle="API security, made clear" inverted />
        <div>
          <a href="#method">How it works</a>
          <Link to="/spec">API catalog</Link>
          <Link to="/settings">System status</Link>
        </div>
        <span>© {CURRENT_YEAR} AEGIS</span>
      </footer>
    </div>
  );
}

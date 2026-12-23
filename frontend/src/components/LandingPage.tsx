import Link from "next/link";
import { ArrowRight, BellRing, DatabaseBackup, FileText, History, Radar, Search, ShieldCheck } from "lucide-react";
import DemoShowcase from "./DemoShowcase";

const FEATURES = [
  { icon: Radar, title: "23 portals, one list", body: "CPPP, Defence, GeM, Railways, Coal India and the state portals, updated through the day." },
  { icon: Search, title: "Search the way you speak", body: "Type “CCTV in Kerala under 50 lakh closing this week” and the filters are set for you." },
  { icon: FileText, title: "The facts you bid on", body: "Estimated value, EMD, eligibility, required documents and the deadline, laid out on every card." },
  { icon: BellRing, title: "Email alerts", body: "Save your keywords and get one email when new tenders match. The same tender is never sent twice." },
  { icon: History, title: "See what was collected", body: "Every portal shows how many tenders it lists, how many are stored and when it last ran." },
  { icon: DatabaseBackup, title: "Private by design", body: "AI summaries run on your own computer, and the database is backed up every day." },
];

export default function LandingPage() {
  return (
    <div className="landing">
      <div className="landing-top">
        <header className="landing-nav">
          <div className="landing-brand">
            <div className="brand-mark"><ShieldCheck size={20} /></div>
            <div className="brand-text"><strong>RRP Groups</strong><span>Tender Intelligence</span></div>
          </div>
          <div className="landing-nav-actions">
            <Link href="/login" className="btn secondary">Log in</Link>
          </div>
        </header>
        <section className="landing-hero">
          <div>
            <h1>Find the government tenders worth bidding for</h1>
            <p>Open tenders from 23 Indian procurement portals in one place, ranked for defence and surveillance suppliers.</p>
            <div className="landing-hero-actions">
              <Link href="/signup" className="btn">Create an account <ArrowRight size={18} /></Link>
              <Link href="/login" className="btn secondary">Log in</Link>
            </div>
          </div>
          <DemoShowcase />
        </section>
      </div>
      <main>
        <section className="landing-section">
          <h2>Less time on portals, more time on bids</h2>
          <div className="landing-feature-grid">
            {FEATURES.map((f) => (
              <div className="landing-feature-card" key={f.title}>
                <f.icon size={28} />
                <h3>{f.title}</h3>
                <p>{f.body}</p>
              </div>
            ))}
          </div>
        </section>
        <div className="landing-final-cta">
          <div className="landing-section">
            <h2>Start with your first search</h2>
            <Link href="/signup" className="btn">Create an account <ArrowRight size={18} /></Link>
          </div>
        </div>
      </main>
      <footer className="landing-footer">© {new Date().getFullYear()} RRP Groups Tender Intelligence</footer>
    </div>
  );
}

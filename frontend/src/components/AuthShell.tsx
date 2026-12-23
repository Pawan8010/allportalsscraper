import { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, BellRing, Radar, Search, ShieldCheck } from "lucide-react";

export default function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="auth-page">
      <section className="auth-story">
        <Link href="/" className="auth-back"><ArrowLeft size={16} /> Back to home</Link>
        <div>
          <h1>Every government tender, in one search.</h1>
          <p>RRP Groups gathers open tenders from procurement portals across India and puts the ones you can bid for first.</p>
          <ul>
            <li><Radar size={20} /> 23 central and state portals</li>
            <li><Search size={20} /> Search by product, state, value and deadline</li>
            <li><BellRing size={20} /> Email when a matching tender appears</li>
          </ul>
        </div>
        <div className="auth-brand">
          <div className="brand-mark"><ShieldCheck size={20} /></div>
          <div className="brand-text"><strong>RRP Groups</strong><span>Tender Intelligence</span></div>
        </div>
      </section>
      <section className="auth-panel">
        <div className="auth-card">
          <h2>{title}</h2>
          <p>{subtitle}</p>
          {children}
        </div>
      </section>
    </div>
  );
}

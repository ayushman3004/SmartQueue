import { useEffect } from 'react';
import { Link, useLocation } from "react-router-dom";
import { CalendarDays, Users, Clock3, ArrowUpRight, ArrowLeft, Check } from "lucide-react";
import BusinessApplicationPage from "./BusinessApplicationPage";
import { useSeo } from "../utils/useSeo";
import { SUBSCRIPTION_PLANS } from "../shared/subscriptionPlans";
import { businessHero, businessLandingMetadata } from '../seo/publicPages';
import "../styles/business-admission.css";
export default function BusinessMarketingPage() {
  const { hash } = useLocation();
  useSeo(businessLandingMetadata);
  useEffect(() => {
    if (!hash) return;
    const frame = requestAnimationFrame(() => document.getElementById(hash.slice(1))?.scrollIntoView());
    return () => cancelAnimationFrame(frame);
  }, [hash]);
  const plans = Object.values(SUBSCRIPTION_PLANS);
  return (
    <div className="admission business-marketing">
      <header className="admission-nav">
        <Link to="/" aria-label="serveQ home">
          <img src="/serveq-logo.png" alt="serveQ" width="130" />
        </Link>
        <nav>
          <Link to="/" className="business-back-home"><ArrowLeft size={16} aria-hidden="true" /> Back to home</Link>
          <a href="#pricing">Pricing</a>
          <a href="#facilities">Facilities</a>
          <Link to="/hub/login">Owner login</Link>
          <a href="#apply" className="admission-primary">
            Apply to join →
          </a>
        </nav>
      </header>
      <section className="business-marketing-hero">
        <p className="admission-eyebrow">ServeQ for Clinics</p>
        <h1>
          {businessHero.headlineLines[0]}
          <br />
          <em>{businessHero.headlineLines[1]}</em>
          <br />
          {businessHero.headlineLines[2]}
        </h1>
        <p>
          {businessHero.summary}
        </p>
        <div className="business-hero-actions">
          <a href="#apply" className="admission-primary">
            Apply to join ServeQ <ArrowUpRight size={18} aria-hidden="true" />
          </a>
          <a href="#pricing" className="business-pricing-link">View pricing & features <ArrowUpRight size={17} aria-hidden="true" /></a>
        </div>
        <p className="business-starting-price">Plans from ₹{SUBSCRIPTION_PLANS.BASIC.price.toLocaleString("en-IN")} per {SUBSCRIPTION_PLANS.BASIC.durationDays} days. Applying is free.</p>
        <span>Personally reviewed. Set up with care.</span>
      </section>
      <section id="pricing" className="admission-section business-public-pricing" aria-labelledby="business-pricing-title">
        <div className="business-pricing-heading">
          <div><p className="admission-eyebrow">Plans & charges</p><h2 id="business-pricing-title">A clear plan for your business.</h2></div>
          <p>Compare the included facilities before you apply. Choose and pay for your plan after your business is approved and your owner account is activated.</p>
        </div>
        <div className="business-public-plans">
          {plans.map((plan) => (
            <article key={plan.id} className={`business-public-plan${plan.id === "PRO" ? " business-public-plan-pro" : ""}`} aria-labelledby={`public-plan-${plan.id}`}>
              <div className="business-public-plan-heading"><h3 id={`public-plan-${plan.id}`}>{plan.name}</h3><span>{plan.id === "PRO" ? "More room to grow" : "The essentials"}</span></div>
              <p className="business-public-plan-price">₹{plan.price.toLocaleString("en-IN")} <span>/ {plan.durationDays} days</span></p>
              <p className="business-public-plan-tagline">{plan.tagline}</p>
              <p className="business-plan-includes">Included facilities</p>
              <ul>{plan.features.map((feature) => <li key={feature}><Check size={17} aria-hidden="true" /><span>{feature}</span></li>)}</ul>
              {plan.plannedFeatures?.length > 0 && <div><p className="business-plan-includes">Planned features</p><ul>{plan.plannedFeatures.map(feature => <li key={feature}>{feature}</li>)}</ul></div>}
              <a href="#apply" className="admission-primary" aria-label={`Apply to join serveQ with the ${plan.name}`}>Apply to join <ArrowUpRight size={17} aria-hidden="true" /></a>
            </article>
          ))}
        </div>
        <div className="business-pricing-terms"><p>Each payment covers 30 days. One-time payment for each period, with no automatic renewal. A Pro upgrade starts a new 30-day period at full price; unused Basic time is not credited.</p><Link to="/terms">Read the terms <ArrowUpRight size={15} aria-hidden="true" /></Link></div>
      </section>
      <section className="admission-section">
        <p className="admission-eyebrow">Make room for better service</p>
        <h2>A busy day can feel a little calmer.</h2>
        <div className="admission-grid">
          {[
            [
              Users,
              "Crowded waiting areas",
              "Let customers join a digital queue and follow their turn nearby.",
            ],
            [
              CalendarDays,
              "Bookings scattered everywhere",
              "Keep appointments and walk-ins together, with services and staff availability.",
            ],
            [
              Clock3,
              "“How much longer?”",
              "Show a live queue position and an estimated wait as your team serves customers.",
            ],
          ].map(([_Icon, title, copy]) => (
            <article key={title}>
              <_Icon aria-hidden="true" />
              <h3>{title}</h3>
              <p>{copy}</p>
            </article>
          ))}
        </div>
      </section>
      <section id="facilities" className="admission-section admission-clay">
        <p className="admission-eyebrow">Your team, connected</p>
        <h2>One place to run the day.</h2>
        <div className="admission-grid">
          {[
            [
              "Medical scribing",
              "Draft from consultation notes or use live transcription with consent. Only the doctor can approve the prescription.",
            ],
            [
              "Patient records",
              "Check previous prescriptions for the same patient during a follow-up. Patients can open their own records and download PDFs.",
            ],
            [
              "Walk-ins and live queues",
              "Register patients at the counter and track their place alongside live queue entries. Doctors call patients assigned to them.",
            ],
            [
              "Appointments",
              "Set service durations, operating hours and available booking slots.",
            ],
            [
              "Counter payments",
              "Record cash or UPI QR payments for visits at the clinic.",
            ],
            [
              "Pro queue and reporting tools",
              "View queues by room, progress through multiple services with the assigned doctor, and review AI insights into peak hours and revenue.",
            ],
          ].map(([title, copy]) => (
            <article key={title}>
              <Check />
              <h3>{title}</h3>
              <p>{copy}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="admission-section">
        <p className="admission-eyebrow">From application to opening day</p>
        <h2>We’ll help you get started.</h2>
        <ol className="admission-grid">
          {[
            [
              "Apply",
              "Tell us about your business. Our team reviews your details before approving access.",
            ],
            [
              "Activate",
              "Use your email invitation and complete email OTP verification within five hours. Change your temporary password within 24 hours.",
            ],
            [
              "Set up & welcome",
              "Choose your plan, complete the existing setup steps, add services and staff, then launch your clinic.",
            ],
          ].map(([title, copy], i) => (
            <li key={title}>
              <span className="admission-eyebrow">0{i + 1}</span>
              <h3>{title}</h3>
              <p>{copy}</p>
            </li>
          ))}
        </ol>
      </section>
      <section className="admission-section admission-sage">
        <h2>From the waiting room to the follow-up</h2>
        <div className="admission-grid">
          {[
            [
              "Shorter waits",
              "Let patients join a live queue from their phones and see when their turn is approaching.",
            ],
            [
              "Consultation scribe",
              "At enrolled clinics, doctors can transcribe a visit with consent, verify the instructions and review past prescriptions at follow-up.",
            ],
            [
              "Follow-up reminders",
              "Set a follow-up date to remind patients in ServeQ. Pro clinics can also send WhatsApp follow-up reminders to patients who opt in, where configured.",
            ],
          ].map(([title, copy]) => (
            <article key={title}>
              <h3>{title}</h3>
              <p>{copy}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="admission-section admission-faq">
        <p className="admission-eyebrow">Before you apply</p>
        <h2>A few useful answers.</h2>
        {[
          [
            "Where does the consultation recording go?",
            "With everyone’s permission, ServeQ transcribes speech on Render and uses AI to suggest who spoke. After the doctor checks the transcript, AI suggests prescription fields. ServeQ saves the consent record and approved prescription, then discards the transcript. Doctors can also use notes or manual entry.",
          ],
          [
            "Can I create an owner account myself?",
            "Apply first. Only ServeQ administrators can approve a business and send an owner invitation.",
          ],
          [
            "What happens after approval?",
            "We email your login details, a single-use activation code and a link. Complete password login and the email OTP before the five-hour deadline.",
          ],
          [
            "What if my invitation expires?",
            "Contact ServeQ to request a fresh invitation. Your application remains on record.",
          ],
          [
            "When do I pay?",
            "Applying is free. After activation, review and choose a plan before continuing your clinic setup.",
          ],
          [
            "Do I need to set everything up again?",
            "Existing approved owners keep their current onboarding and dashboard. Sign in through Owner login.",
          ],
        ].map(([q, a]) => (
          <details key={q}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </section>
      <BusinessApplicationPage embedded />
    </div>
  );
}

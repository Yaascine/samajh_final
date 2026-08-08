import Image from "next/image";
import Link from "next/link";

export default function LandingPage() {
  return (
    <main className="landing" dir="ltr">
      <nav className="public-nav" aria-label="Public navigation">
        <Link className="brand" href="/"><span>س</span><b>Samajh</b></Link>
        <div><Link href="/privacy">Privacy</Link><Link className="button primary" href="/login">Log in</Link></div>
      </nav>
      <section className="landing-hero">
        <Image src="/samajh-teacher-classroom.png" alt="A teacher reviewing anonymous mathematics exit tickets in a classroom" fill priority sizes="100vw" />
        <div className="hero-scrim" />
        <div className="hero-copy">
          <p className="kicker">Private AI for classroom evidence</p>
          <h1>See the mistake. Teach the next step.</h1>
          <p>Local AI, classroom evidence, and the next five minutes of teaching. Nothing leaves your Mac.</p>
          <div className="hero-actions"><Link className="button primary" href="/login">Teacher login</Link><Link className="button ghost" href="#how-it-works">How it works</Link></div>
        </div>
      </section>
      <section id="how-it-works" className="landing-flow">
        <div><h2>From paper to a useful next step</h2><p>Samajh scans anonymous exit tickets, keeps uncertain handwriting for teacher review, and builds a focused remedial lesson from confirmed evidence.</p></div>
        <ol>
          <li><b>Scan the class</b><span>Single and batch capture continue through weak connections.</span></li>
          <li><b>Review the evidence</b><span>Every conclusion stays attached to the handwriting behind it.</span></li>
          <li><b>Reteach with confidence</b><span>Generate a five-minute Urdu or English lesson after review.</span></li>
        </ol>
      </section>
      <section className="privacy-statement">
        <div><h2>Built around the school, not the cloud</h2><p>SQLite, images, and Ollama stay on the teacher's own computer. Student names are never collected.</p></div>
        <Link href="/privacy">Read the privacy model</Link>
      </section>
      <footer className="public-footer"><span>Samajh سمجھ</span><span>Local-first classroom intelligence</span></footer>
    </main>
  );
}

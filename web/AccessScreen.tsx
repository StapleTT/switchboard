import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import "./access-screen.css";

type Stage = "blocked" | "leaving" | "open";
type Reveal = { x: number; y: number; r: number; reduced: boolean };

// This only conceals the UI. The existing server authentication still owns access.
export function AccessScreen({ children }: { children: ReactNode }) {
  const [stage, setStage] = useState<Stage>(document.documentElement.dataset.entry === "app" ? "open" : "blocked");
  const [expanded, setExpanded] = useState(false);
  const [blockedAt] = useState(() => new Date().toLocaleString());
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const app = useRef<HTMLDivElement>(null);
  const logo = useRef<HTMLImageElement>(null);

  // The app mounts on top, clipped to nothing, and then opens as a circle from the logo.
  // The wrapper never changes, so finishing never remounts the app.
  function enter() {
    try { sessionStorage.setItem("switchboard-entry", "open"); } catch { /* Storage may be disabled. */ }
    const b = logo.current?.getBoundingClientRect();
    const x = b ? b.left + b.width / 2 : 0;
    const y = b ? b.top + b.height / 2 : 0;
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 2;
    setReveal({ x, y, r, reduced: matchMedia("(prefers-reduced-motion: reduce)").matches });
    setStage("leaving");
  }

  useEffect(() => {
    document.documentElement.dataset.entry = stage === "blocked" ? "blocked" : "app";
    if (stage === "leaving" && reveal && app.current) {
      const el = app.current;
      let raf = 0;
      let anim: Animation | null = null;
      const finish = () => setStage("open");
      // Start only once the app has rendered and painted: its first render and data loads would
      // otherwise land on the animation's first frames and make it skip.
      const begun = performance.now();
      const play = () => {
        anim = el.animate(
          reveal.reduced
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [{ clipPath: `circle(0px at ${reveal.x}px ${reveal.y}px)` }, { clipPath: `circle(${reveal.r}px at ${reveal.x}px ${reveal.y}px)` }],
          reveal.reduced ? { duration: 160, easing: "ease-out", fill: "forwards" } : { duration: 500, easing: "cubic-bezier(0.2, 0, 0, 1)", fill: "forwards" },
        );
        anim.finished.then(finish, () => {});
      };
      const wait = () => {
        raf = el.firstElementChild || performance.now() - begun > 1500
          ? requestAnimationFrame(() => (raf = requestAnimationFrame(play)))
          : requestAnimationFrame(wait);
      };
      wait();
      const fallback = setTimeout(finish, 3000); // e.g. the tab went to the background mid-reveal
      return () => { cancelAnimationFrame(raf); clearTimeout(fallback); anim?.cancel(); };
    }
    if (stage !== "blocked") return;
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "s" && !event.altKey) {
        event.preventDefault();
        enter();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [stage]); // eslint-disable-line react-hooks/exhaustive-deps

  const leaving = stage === "leaving";
  // Outside the reveal the wrapper generates no box, so the app lays out exactly as if it were not there.
  // During it, the wrapper covers the page and stays hidden until the animation's first frame takes over.
  const style: CSSProperties = leaving && reveal
    ? { position: "fixed", inset: 0, zIndex: 1000, background: "var(--bg)", willChange: "clip-path, opacity",
        ...(reveal.reduced ? { opacity: 0 } : { clipPath: `circle(0px at ${reveal.x}px ${reveal.y}px)` }) }
    : { display: "contents" };

  return (
    <>
      <div ref={app} style={style}>
        {stage !== "blocked" && children}
      </div>
      {stage !== "open" && (
        <main
          className="access-screen"
          aria-hidden={leaving || undefined}
          inert={leaving || undefined}
        >
          <a className="access-logo" href="#access" onClick={(event) => { event.preventDefault(); enter(); }}>
            <img ref={logo} src="/securly/logo.svg" width="1490" height="389" alt="Securly" />
          </a>
          <header className="access-heading">
            <h1>Looks like this page isn't allowed</h1>
            <p>This page has been blocked by your network administrator.</p>
          </header>
          <div className="access-content">
            <picture className="access-illustration">
              <source media="(prefers-reduced-motion: reduce)" srcSet="/securly/gnome-still.gif" />
              <img src="/securly/gnome.gif" width="922" height="756" alt="" />
            </picture>
            <section className="access-details" aria-labelledby="blocking-details">
              <h2 id="blocking-details">Blocking details</h2>
              <p>URL: {location.host}{location.pathname}</p>
              <p>Reason: Site is in Global Block List</p>
              <div id="blocking-more" hidden={!expanded}>
                <div className="access-detail-group">
                  <p>Category: Artificial Intelligence</p>
                  <p>Policy: Default Policy</p>
                </div>
                <div className="access-detail-group">
                  <p>Date and time: {blockedAt}</p>
                  <p>Filtering method: Chrome Extension</p>
                  <p>Refer to <a href="https://support.securly.com/hc/en-us/articles/4412660935191" target="_blank" rel="noreferrer">KB article</a> for explanation of blocking details</p>
                </div>
              </div>
              <button className="access-more" type="button" aria-expanded={expanded} aria-controls="blocking-more" onClick={() => setExpanded(!expanded)}>
                {expanded ? "Show less" : "Show more"}
              </button>
            </section>
          </div>
        </main>
      )}
    </>
  );
}

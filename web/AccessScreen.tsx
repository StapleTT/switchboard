import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import "./access-screen.css";

type Stage = "blocked" | "leaving" | "open";

// This only conceals the UI. The existing server authentication still owns access.
export function AccessScreen({ children }: { children: ReactNode }) {
  const [stage, setStage] = useState<Stage>(document.documentElement.dataset.entry === "app" ? "open" : "blocked");
  const [expanded, setExpanded] = useState(false);
  const [blockedAt] = useState(() => new Date().toLocaleString());
  const [reveal, setReveal] = useState<{ x: number; y: number; r: number; scroll: number } | null>(null);
  const screen = useRef<HTMLElement>(null);
  const logo = useRef<HTMLImageElement>(null);

  // The app mounts underneath at once (so it loads during the reveal) while this page is cut away
  // from the logo outward. The fragment keeps the app in the same slot, so finishing never remounts it.
  function enter() {
    try { sessionStorage.setItem("switchboard-entry", "open"); } catch { /* Storage may be disabled. */ }
    const b = logo.current?.getBoundingClientRect();
    const x = b ? b.left + b.width / 2 : 0;
    const y = b ? b.top + b.height / 2 : 0;
    // Stop the cut where the last painted content ends; the leftover plain backdrop fades to the app's
    // background instead, so the edge is still slowing when it leaves the last text (and dark mode never flashes white).
    let r = 0;
    const range = document.createRange();
    screen.current?.querySelectorAll(".access-logo, .access-heading > *, .access-illustration, .access-details > *").forEach((el) => {
      range.selectNodeContents(el); // painted extent, not the full-width block box
      const c = range.getBoundingClientRect();
      if (!c.width) return;
      r = Math.max(r, Math.hypot(Math.max(Math.abs(c.left - x), Math.abs(c.right - x)), Math.max(Math.abs(c.top - y), Math.abs(c.bottom - y))));
    });
    setReveal({ x, y, r, scroll: scrollY });
    setStage("leaving");
  }

  useLayoutEffect(() => {
    if (stage === "leaving" && screen.current && reveal) screen.current.scrollTop = reveal.scroll;
  }, [stage, reveal]);

  useEffect(() => {
    document.documentElement.dataset.entry = stage === "blocked" ? "blocked" : "app";
    if (stage === "leaving") {
      // Fallback for when animationend never fires (animations turned off by the browser).
      const t = setTimeout(() => setStage("open"), 900);
      return () => clearTimeout(t);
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
  }, [stage]);

  const leaving = stage === "leaving";
  const style = reveal ? { "--ox": `${reveal.x}px`, "--oy": `${reveal.y}px`, "--rmax": `${reveal.r + 32}px` } as CSSProperties : undefined;

  return (
    <>
      {stage !== "blocked" && children}
      {stage !== "open" && (
        <main
          ref={screen}
          className={`access-screen${leaving ? " leaving" : ""}`}
          style={style}
          aria-hidden={leaving || undefined}
          inert={leaving || undefined}
          onAnimationEnd={(e) => { if (e.target === e.currentTarget) setStage("open"); }}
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

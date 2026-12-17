import { useEffect, useState, type ReactNode } from "react";
import "./access-screen.css";

// This only conceals the UI. The existing server authentication still owns access.
export function AccessScreen({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(document.documentElement.dataset.entry === "app");
  const [expanded, setExpanded] = useState(false);
  const [blockedAt] = useState(() => new Date().toLocaleString());

  function enter() {
    try { sessionStorage.setItem("switchboard-entry", "open"); } catch { /* Storage may be disabled. */ }
    setOpen(true);
  }

  useEffect(() => {
    document.documentElement.dataset.entry = open ? "app" : "blocked";
    if (open) return;
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "s" && !event.altKey) {
        event.preventDefault();
        enter();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open]);

  if (open) return children;

  return (
    <main className="access-screen">
      <a className="access-logo" href="#access" onClick={(event) => { event.preventDefault(); enter(); }}>
        <img src="/securly/logo.svg" width="1490" height="389" alt="Securly" />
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
  );
}

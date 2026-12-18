import { useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Kind } from "./api.ts";
import { useHideApp } from "./AccessScreen.tsx";

// The wordmark doubles as the way back to the blocked page.
export function Brand() {
  const hide = useHideApp();
  return (
    <button type="button" className="brand" aria-label="Hide Switchboard" title="Hide" onClick={hide}>
      <span className="brand-dots" aria-hidden="true" data-hide-origin><i /><i /><i /></span>Switchboard
    </button>
  );
}

// ---- routing (tiny: pushState + popstate) ----
export function navigate(to: string) {
  history.pushState(null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}
export function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  return path;
}
export function Link({ to, children, ...rest }: { to: string; children: ReactNode; className?: string; "aria-current"?: "page" }) {
  return (
    <a href={to} {...rest} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); navigate(to); }}>
      {children}
    </a>
  );
}

// Logos live in web/public/logos/. Single-colour marks are drawn as a mask filled with a theme
// colour (`tint`), so they stay legible on both themes and turn gray in dark mode.
// A full-colour logo would set `fullColor: true`; it renders as an image, grayscaled in dark mode.
// Remove an entry to fall back to the letter tile.
type Logo = { src: string; tint?: string; fullColor?: boolean };
const LOGOS: Partial<Record<Kind, Logo>> = {
  claude: { src: "/logos/claude.png", tint: "var(--logoClaude)" },
  chatgpt: { src: "/logos/chatgpt.png" },
  llama: { src: "/logos/llama-cpp.png" },
};
const LETTER: Record<Kind, string> = { claude: "C", chatgpt: "G", llama: "L" };

export function ProviderMark({ kind, logo = LOGOS[kind], large }: { kind: Kind; logo?: Logo; large?: boolean }) {
  const cls = `mark mark-${kind}${large ? " lg" : ""}`;
  if (!logo) return <span className={cls} aria-hidden="true">{LETTER[kind]}</span>;
  if (logo.fullColor) return <span className={`${cls} has-img`} aria-hidden="true"><img src={logo.src} alt="" /></span>;
  const style = { "--logo": `url("${logo.src}")`, "--tint": logo.tint } as React.CSSProperties;
  return <span className={`${cls} has-logo`} style={style} aria-hidden="true" />;
}

const paths: Record<string, string> = {
  up: "M12 19V5M5 12l7-7 7 7",
  stop: "M7 7h10v10H7z",
  check: "M5 12.5l4.5 4.5L19 7",
  chevron: "M6 9l6 6 6-6",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6",
  back: "M15 18l-6-6 6-6",
  clock: "M12 7v5l3 2M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z",
  plus: "M12 5v14M5 12h14",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z",
  users: "M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M21 19v-1a4 4 0 0 0-3-3.9M15.5 3.1a3.5 3.5 0 0 1 0 6.8",
  plug: "M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4",
  logout: "M9 21H5V3h4M16 17l5-5-5-5M21 12H9",
};
export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

export function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || "light");
  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    const apply = () => flushSync(() => {
      document.documentElement.dataset.theme = next;
      setTheme(next);
    });
    if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(apply);
    else apply();
    localStorage.setItem("theme", next);
    fetch("/api/me", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: next }) }).catch(() => {});
  };
  return [theme, toggle];
}

// The brand's three dots, passing the lit one along while a line connects. Decorative unless labelled.
export function WaitDots({ label }: { label?: string }) {
  return (
    <span className="wait-dots" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <i /><i /><i />
    </span>
  );
}

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

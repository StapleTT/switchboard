import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { openAppTab } from "./blank-tab.ts";
import "./access-screen.css";

type Stage = "blocked" | "leaving" | "open" | "closing";
type Reveal = { x: number; y: number; r: number; reduced: boolean };

const blockedAddress = "/blocked?chromebook=true&reason=policyblacklist&categoryid=BL&policyid=1002&keyword=&ver=-&extension_id=ckecmkbnoanpgplccmnoikfmpcdladkc&extension_version=3.0.83&internal_ip=10.0.0.2&listType=BL";

// Keep the real route in this history entry, including setup tokens, across cover reloads.
// replaceState keeps the browser on this origin and avoids adding navigation steps.
function showBlockedAddress() {
  const visitedUrl = visitedAddress();
  const returnTo = history.state?.switchboardReturnTo ?? (location.pathname === "/blocked" ? "/" : location.pathname + location.search + location.hash);
  const address = new URL(blockedAddress, location.origin);
  address.searchParams.set("url", btoa(visitedUrl));
  history.replaceState({ ...history.state, switchboardReturnTo: returnTo }, "", address);
  return visitedUrl;
}

function appAddress() {
  const returnTo = history.state?.switchboardReturnTo;
  const fallback = location.pathname === "/blocked" ? "/" : location.href;
  const url = new URL(typeof returnTo === "string" ? returnTo : fallback, location.origin);
  return url.origin === location.origin ? url : new URL("/", location.origin);
}

function visitedAddress() {
  const url = appAddress();
  // Display the visited route without copying login secrets or the removed email into the cover.
  if (url.pathname === "/setup" && url.searchParams.has("token")) url.searchParams.delete("token");
  if (url.searchParams.has("useremail")) url.searchParams.delete("useremail");
  url.username = "";
  url.password = "";
  return url.href;
}

function restoreAppAddress() {
  const url = appAddress();
  const { switchboardReturnTo: _, ...state } = history.state;
  history.replaceState(state, "", url);
}

const blockedTimeFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long", month: "2-digit", day: "2-digit", year: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: true, timeZoneName: "short",
});

const HideContext = createContext<() => void>(() => {});
/** Puts the blocked page back over the app. */
export const useHideApp = () => useContext(HideContext);

// This only conceals the UI. The existing server authentication still owns access.
export function AccessScreen({ children }: { children: ReactNode }) {
  const [stage, setStage] = useState<Stage>(document.documentElement.dataset.entry === "app" ? "open" : "blocked");
  const [expanded, setExpanded] = useState(false);
  const [blockedAt, setBlockedAt] = useState(() => new Date());
  const [visitedUrl, setVisitedUrl] = useState(visitedAddress);
  const [externalIp, setExternalIp] = useState("Loading…");
  const [entryError, setEntryError] = useState("");
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const app = useRef<HTMLDivElement>(null);
  const logo = useRef<HTMLImageElement>(null);
  const appTab = useRef<Window | null>(null);

  useLayoutEffect(() => {
    if (window.frameElement?.hasAttribute("data-switchboard-app")) {
      window.frameElement.setAttribute("data-switchboard-entry", stage === "blocked" || stage === "closing" ? "blocked" : "app");
    }
    if (stage === "blocked") setVisitedUrl(showBlockedAddress());
  }, [stage]);

  const blocked = stage === "blocked";
  useEffect(() => {
    if (!blocked) return;
    const controller = new AbortController();
    setExternalIp("Loading…");
    // Look up the browser's public address, not the server's or a LAN/proxy address.
    // Never send the blocked-page query or cookies to the lookup service.
    fetch("https://api64.ipify.org?format=json", {
      credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    }).then(async (response) => {
      if (!response.ok) throw new Error("IP lookup failed");
      const { ip } = await response.json();
      if (typeof ip !== "string" || ip.length > 45 || !/^[\da-f:.]+$/i.test(ip)) throw new Error("Invalid IP");
      // URL parsing validates IPv6 syntax and IPv4 octet ranges.
      const host = new URL(`http://${ip.includes(":") ? `[${ip}]` : ip}/`).hostname;
      if (!ip.includes(":") && !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) throw new Error("Invalid IP");
      if (!controller.signal.aborted) setExternalIp(host.replace(/^\[|\]$/g, ""));
    }).catch(() => {
      if (!controller.signal.aborted) setExternalIp("Unavailable");
    });
    return () => controller.abort();
  }, [blocked]);

  // The app mounts on top, clipped to nothing, and then opens as a circle from the logo.
  // The wrapper never changes, so finishing never remounts the app.
  function enter() {
    if (!window.frameElement?.hasAttribute("data-switchboard-app")) {
      setEntryError("");
      if (appTab.current && !appTab.current.closed) appTab.current.focus();
      else appTab.current = openAppTab(appAddress(), setEntryError);
      return;
    }
    restoreAppAddress();
    const b = logo.current?.getBoundingClientRect();
    const x = b ? b.left + b.width / 2 : 0;
    const y = b ? b.top + b.height / 2 : 0;
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 2;
    setReveal({ x, y, r, reduced: matchMedia("(prefers-reduced-motion: reduce)").matches });
    setStage("leaving");
  }

  // Hiding plays the entry backwards (see the "closing" effect). Mid-reveal there is nothing to
  // play back, so the cover just returns.
  function hide() {
    setVisitedUrl(showBlockedAddress());
    setExpanded(false);
    setBlockedAt(new Date());
    setStage((s) => (s === "open" ? "closing" : s === "leaving" ? "blocked" : s));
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
    if (stage === "closing" && app.current && logo.current) return close(app.current, logo.current, () => setStage("blocked"));
  }, [stage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl/Cmd+Shift+S toggles: opens from the blocked page, hides from anywhere in the app.
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      if (event.repeat) return; // holding the keys must not flicker between the two
      if (stage === "blocked") enter();
      else hide();
    };
    // Keyboard events do not bubble across iframe boundaries. Listen in the blank wrapper too.
    const wrapper = window.frameElement?.hasAttribute("data-switchboard-app") ? window.parent : null;
    const attachWrapper = () => wrapper?.addEventListener("keydown", shortcut);
    const detachWrapper = () => wrapper?.removeEventListener("keydown", shortcut);
    window.addEventListener("keydown", shortcut);
    attachWrapper();
    // Full-page sign-in redirects and frame reloads do not unmount React. Remove the old
    // wrapper listener on navigation, and restore it if this document returns from history.
    window.addEventListener("pagehide", detachWrapper);
    window.addEventListener("pageshow", attachWrapper);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("pagehide", detachWrapper);
      window.removeEventListener("pageshow", attachWrapper);
      detachWrapper();
    };
  }, [stage]); // eslint-disable-line react-hooks/exhaustive-deps

  const leaving = stage === "leaving";
  // Outside the reveal the wrapper generates no box, so the app lays out exactly as if it were not there.
  // During it, the wrapper covers the page and stays hidden until the animation's first frame takes over.
  const cover: CSSProperties = { position: "fixed", inset: 0, zIndex: 1000, background: "var(--bg)", willChange: "clip-path, opacity" };
  const closing = stage === "closing";
  const style: CSSProperties = leaving && reveal
    ? { ...cover, ...(reveal.reduced ? { opacity: 0 } : { clipPath: `circle(0px at ${reveal.x}px ${reveal.y}px)` }) }
    : closing ? cover : { display: "contents" };

  return (
    <>
      <div ref={app} style={style} inert={closing || undefined}>
        {stage !== "blocked" && <HideContext.Provider value={hide}>{children}</HideContext.Provider>}
      </div>
      {stage !== "open" && (
        <main
          className="access-screen"
          data-stage={stage}
          aria-hidden={leaving || undefined}
          inert={leaving || closing || undefined}
        >
          <div className="access-logo">
            <img ref={logo} src="/securly/logo.svg" width="1490" height="389" alt="Securly" />
          </div>
          <header className="access-heading">
            <h1>Looks like this page isn't allowed</h1>
            <p>This page has been blocked by your network administrator.</p>
            {entryError && <p role="alert">{entryError}</p>}
          </header>
          <div className="access-content">
            <picture className="access-illustration">
              <source media="(prefers-reduced-motion: reduce)" srcSet="/securly/gnome-still.gif" />
              <img src="/securly/gnome.gif" width="922" height="756" alt="" />
            </picture>
            <section className="access-details" aria-labelledby="blocking-details">
              <h2 id="blocking-details">Blocking details</h2>
              <p>URL: {visitedUrl}</p>
              <p>Reason: Site is in policy Block List</p>
              <div id="blocking-more" className="access-more-content" data-expanded={expanded} aria-hidden={!expanded} inert={!expanded || undefined}>
                <div className="access-more-inner">
                  <div className="access-detail-group">
                    <p>Category: Anonymous Proxies</p>
                    <p>Policy: Default Policy</p>
                  </div>
                  <div className="access-detail-group">
                    <p>Date and time: {blockedTimeFormat.format(blockedAt).replace(/ (AM|PM)/, "$1")}</p>
                    <p>External IP: {externalIp}</p>
                    <p>Filtering methods: Extension</p>
                    <p>Refer to <a href="https://support.securly.com/hc/en-us/articles/4412660935191" target="_blank" rel="noreferrer">KB article</a> for explanation of blocking details</p>
                  </div>
                </div>
              </div>
              <button className="access-more" type="button" aria-expanded={expanded} aria-controls="blocking-more" onClick={() => setExpanded((value) => !value)}>
                {expanded ? "Show less" : "Show more"}
              </button>
            </section>
          </div>
        </main>
      )}
    </>
  );
}

// The app closes as a circle into the Securly shield, the point the entry opened from, while the
// Switchboard dots gather into one, run into that point, turn blue and swell into the shield; the wordmark then
// wipes in from behind it. Returns a cleanup that cancels everything.
function close(app: HTMLElement, logo: HTMLImageElement, done: () => void) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const b = logo.getBoundingClientRect();
  // The shield is the left 23% of the logo artwork, centred at 11.3% across.
  const x = b.left + b.width * 0.113;
  const y = b.top + b.height / 2;
  const anims: Animation[] = [];
  let undo = () => {};

  if (reduced) {
    anims.push(app.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-out", fill: "forwards" }));
    anims.push(logo.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out", fill: "forwards" }));
  } else {
    // A stand-in for the dots that can leave the app: the app itself is being clipped away.
    // They gather into the middle one (feedback, at once), then travel as a single dot; the trip
    // takes longer the farther it goes, so a dot from mid-screen does not jump.
    let arrive = 200; // with no dots on screen (e.g. phones), the shield blooms as the app finishes closing
    const dots = app.querySelector<HTMLElement>("[data-hide-origin]");
    const d = dots?.getBoundingClientRect();
    if (dots && d?.width) {
      const ghost = dots.cloneNode(true) as HTMLElement;
      Object.assign(ghost.style, { position: "fixed", left: `${d.left}px`, top: `${d.top}px`, margin: "0", zIndex: "1002", pointerEvents: "none" });
      document.body.append(ghost);
      dots.style.visibility = "hidden";
      const centre = (el: Element) => { const c = el.getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2]; };
      const [mx, my] = centre(ghost.children[1]);
      const gather = 90;
      const travel = Math.min(220, Math.max(90, 80 + Math.hypot(x - mx, y - my) * 0.3));
      arrive = gather + travel;
      const total = arrive + 60;
      for (const dot of ghost.children) {
        const [cx, cy] = centre(dot);
        const to = `translate(${x - cx}px, ${y - cy}px) scale(1.6)`;
        anims.push(dot.animate([
          { transform: "none", easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
          { transform: `translateX(${mx - cx}px)`, opacity: 1, offset: gather / total, easing: "cubic-bezier(0.6, 0, 0.2, 1)" },
          { transform: to, opacity: 1, backgroundColor: "#0073e6", offset: arrive / total },
          { transform: to, opacity: 0, backgroundColor: "#0073e6" },
        ], { duration: total, fill: "both" }));
      }
      undo = () => { ghost.remove(); dots.style.visibility = ""; };
    }

    // Timeline in ms. The circle ends as the dot lands, and the app fades over its last stretch,
    // so no sliver of the app (dark in dark mode) is left around the shield.
    const closeMs = Math.max(220, arrive + 20);
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 2;
    anims.push(app.animate(
      [{ clipPath: `circle(${r}px at ${x}px ${y}px)` }, { clipPath: `circle(0px at ${x}px ${y}px)` }],
      { duration: closeMs, easing: "cubic-bezier(0.2, 0, 0, 1)", fill: "forwards" },
    ));
    anims.push(app.animate([{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }], { duration: closeMs, fill: "forwards" }));

    // The shield takes over from the dot at its size (.3 of 32px ≈ the swollen dot), grows, and
    // the wordmark wipes out from behind it.
    const total = arrive + 260;
    const at = (ms: number) => Math.max(0, ms) / total;
    const shield = "inset(-2px 77% -2px -2px)";
    const out = "cubic-bezier(0.16, 1, 0.3, 1)";
    anims.push(logo.animate([
      { opacity: 0, transform: "scale(.3)", clipPath: shield },
      { opacity: 0, transform: "scale(.3)", clipPath: shield, offset: at(arrive - 10) },
      { opacity: 1, transform: "scale(.3)", clipPath: shield, offset: at(arrive + 20), easing: out },
      { opacity: 1, transform: "none", clipPath: shield, offset: at(arrive + 80), easing: out },
      { opacity: 1, transform: "none", clipPath: "inset(-2px -2px -2px -2px)" },
    ], { duration: total, fill: "forwards" }));
  }

  let over = false;
  const finish = () => { if (!over) { over = true; done(); } };
  Promise.all(anims.map((a) => a.finished)).then(finish, () => {});
  const fallback = setTimeout(finish, 1500); // e.g. the tab went to the background mid-close
  return () => { clearTimeout(fallback); anims.forEach((a) => a.cancel()); undo(); };
}

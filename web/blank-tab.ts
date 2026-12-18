/** Open the app without navigating the outer tab away from about:blank. */
export function openAppTab(url: URL, onError: (message: string) => void): Window | null {
  // Must run synchronously in the shortcut handler to retain the browser's user activation.
  const tab = window.open("about:blank", "_blank");
  if (!tab) {
    onError("Allow pop-ups for this site, then press the shortcut again.");
    return null;
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const controller = new AbortController();
  const fail = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    controller.abort();
    tab.close();
    onError("Switchboard couldn't load. Press the shortcut to try again.");
  };

  try {
    const doc = tab.document;
    doc.title = document.title;
    doc.documentElement.lang = "en";
    doc.body.style.cssText = "margin:0;height:100vh;overflow:hidden";
    const icon = doc.createElement("link");
    icon.rel = "icon";
    icon.href = new URL("/securly/favicon.webp", location.origin).href;
    doc.head.append(icon);

    const frame = doc.createElement("iframe");
    frame.title = "Switchboard";
    // theme.js recognizes this marker even when session storage is disabled.
    frame.setAttribute("data-switchboard-app", "");
    frame.setAttribute("data-switchboard-entry", "app");
    frame.style.cssText = "display:block;width:100%;height:100%;border:0";
    frame.src = url.href;
    tab.addEventListener("message", (event) => {
      if (settled || event.source !== frame.contentWindow || event.origin !== url.origin || event.data !== "switchboard-ready") return;
      settled = true;
      clearTimeout(timeout);
      controller.abort();
      tab.focus();
      frame.contentWindow?.focus();
      // Browsers may refuse this for tabs the user opened manually.
      window.close();
    }, { signal: controller.signal });
    frame.addEventListener("load", () => {
      if (settled) return;
      try {
        if (frame.contentWindow?.location.href === "about:blank") return;
        // An empty root may still be waiting for React's ready message.
        if (!frame.contentDocument?.getElementById("root")) fail();
      } catch {
        fail(); // e.g. the server unexpectedly redirected to another origin
      }
    });
    frame.addEventListener("error", fail, { once: true });
    timeout = setTimeout(fail, 15000);
    doc.body.append(frame);
    tab.opener = null;
    return tab;
  } catch {
    fail();
    return null;
  }
}

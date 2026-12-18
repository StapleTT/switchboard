import { lazy, Suspense, useEffect, useState } from "react";
import "./styles.css";
import { api, type Me } from "./api.ts";
import { usePath } from "./ui.tsx";
import { Setup, SignIn } from "./SignIn.tsx";

// Only request the workspace code after the server has accepted this session.
const Workspace = lazy(() => import("./Workspace.tsx"));

export default function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    if (window.frameElement?.hasAttribute("data-switchboard-app")) {
      window.parent.postMessage("switchboard-ready", location.origin);
    }
  }, []);

  useEffect(() => {
    if (path === "/signin" || path === "/setup" || me) return;
    api<Me>("/api/me").then((m) => {
      if (m.prefs.theme && !localStorage.getItem("theme")) document.documentElement.dataset.theme = m.prefs.theme;
      setMe(m);
    }).catch(() => {});
  }, [path, me]);

  if (path === "/signin") return <SignIn />;
  if (path === "/setup") return <Setup />;
  if (!me) return null;
  return <Suspense fallback={null}><Workspace me={me} path={path} /></Suspense>;
}

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { api, type Me } from "./api.ts";
import { usePath } from "./ui.tsx";
import { Chat } from "./Chat.tsx";
import { Connections } from "./Connections.tsx";
import { Users } from "./Users.tsx";
import { ChangePassword, Setup, SignIn } from "./SignIn.tsx";
import { AccessScreen } from "./AccessScreen.tsx";

function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null>(null);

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
  if (path === "/password" && !me.isTemporary) return <ChangePassword />;
  const admin = me.role === "owner" || me.role === "admin";
  if (admin && path === "/connections") return <Connections />;
  if (admin && path === "/users") return <Users me={me} />;
  const m = path.match(/^\/c\/([\w-]+)$/);
  return <Chat me={me} conversationId={m ? m[1] : null} />;
}

createRoot(document.getElementById("root")!).render(<StrictMode><AccessScreen><App /></AccessScreen></StrictMode>);

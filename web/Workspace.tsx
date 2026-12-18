import type { Me } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { Connections } from "./Connections.tsx";
import { Users } from "./Users.tsx";
import { ChangePassword } from "./SignIn.tsx";

export default function Workspace({ me, path }: { me: Me; path: string }) {
  if (path === "/password" && !me.isTemporary) return <ChangePassword />;
  const admin = me.role === "owner" || me.role === "admin";
  if (admin && path === "/connections") return <Connections />;
  if (admin && path === "/users") return <Users me={me} />;
  const m = path.match(/^\/c\/([\w-]+)$/);
  return <Chat me={me} conversationId={m ? m[1] : null} />;
}

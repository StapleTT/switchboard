import { Component, lazy, StrictMode, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AccessScreen } from "./AccessScreen.tsx";

const App = lazy(() => import("./App.tsx"));

class LoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <main className="access-screen" role="alert"><p>This page couldn't load.</p><button type="button" onClick={() => location.reload()}>Reload to try again</button></main>
      : this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode><AccessScreen><LoadBoundary><Suspense fallback={null}><App /></Suspense></LoadBoundary></AccessScreen></StrictMode>,
);

import { useEffect, useId, useRef, useState } from "react";
import { modelLabel, providerName, type LiveProvider, type Selection } from "./api.ts";
import { Icon, ProviderMark } from "./ui.tsx";

interface Props {
  providers: LiveProvider[];
  selection: Selection | null;
  onSelect(s: Selection): void;
  onOpen(): void;
  onRefresh(providerId: string): void;
}

const isOffline = (p: LiveProvider) => p.status === "offline" || p.status === "error";

function meta(p: LiveProvider): { text: string; tone?: "warn" | "err" } {
  if (p.kind === "claude") return p.status === "ready" ? { text: "Claude Code" } : { text: "not connected", tone: "err" };
  if (p.kind === "chatgpt") return p.status === "ready" ? { text: "ChatGPT sign-in" } : { text: "signed out", tone: "err" };
  if (p.status === "loading") return { text: "loading model…", tone: "warn" };
  if (isOffline(p)) return { text: "offline", tone: "err" };
  return { text: `${p.host} · online` };
}

// A row can be picked only when its provider is ready.
const pickable = (p: LiveProvider) => p.status === "ready";

export function ModelMenu({ providers, selection, onSelect, onOpen, onRefresh }: Props) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const uid = useId();

  const rows = providers.flatMap((p) =>
    p.kind === "llama" && isOffline(p) ? [] : p.models.map((m) => ({ p, m, disabled: !pickable(p) })),
  );
  const enabled = rows.map((r, i) => (r.disabled ? -1 : i)).filter((i) => i >= 0);
  const selectedIndex = rows.findIndex((r) => r.p.id === selection?.provider && r.m.id === selection?.model);

  useEffect(() => {
    if (!open) return;
    setActive(selectedIndex >= 0 && !rows[selectedIndex].disabled ? selectedIndex : enabled[0] ?? -1);
    list.current?.focus();
    const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (open && active >= 0) document.getElementById(`${uid}-o${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, uid]);

  const pick = (i: number) => {
    const r = rows[i];
    if (!r || r.disabled) return;
    onSelect({ provider: r.p.id, model: r.m.id });
    setOpen(false);
    btn.current?.focus();
  };

  function onKey(e: React.KeyboardEvent) {
    const pos = enabled.indexOf(active);
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(enabled[Math.min(pos + 1, enabled.length - 1)] ?? -1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(enabled[Math.max(pos - 1, 0)] ?? -1); }
    else if (e.key === "Home") { e.preventDefault(); setActive(enabled[0] ?? -1); }
    else if (e.key === "End") { e.preventDefault(); setActive(enabled[enabled.length - 1] ?? -1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(active); }
  }

  const current = providers.find((p) => p.id === selection?.provider);

  return (
    <div
      ref={wrap}
      style={{ position: "relative", minWidth: 0 }}
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); btn.current?.focus(); } }}
    >
      <button
        ref={btn}
        type="button"
        className="model-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Model: ${current ? providerName(current) : "none"} ${modelLabel(providers, selection?.provider ?? null, selection?.model ?? null)}. Change model`}
        onClick={() => { if (!open) onOpen(); setOpen(!open); }}
        onKeyDown={(e) => { if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !open) { e.preventDefault(); onOpen(); setOpen(true); } }}
      >
        {current ? <ProviderMark kind={current.kind} /> : null}
        <b>{current ? providerName(current) : "Pick a model"}</b>
        <span className={`muted${current?.kind === "llama" ? " mono small" : ""}`}>{modelLabel(providers, selection?.provider ?? null, selection?.model ?? null)}</span>
        <Icon name="chevron" size={16} />
      </button>

      {open && (
        <div
          ref={list}
          className="menu"
          role="listbox"
          tabIndex={-1}
          aria-label="Choose a model for the next message"
          aria-activedescendant={active >= 0 ? `${uid}-o${active}` : undefined}
          onKeyDown={onKey}
        >
          {providers.length === 0 && <p className="menu-note muted">You don't have access to any models yet. Ask the owner.</p>}
          {providers.map((p) => {
            const mt = meta(p);
            const headId = `${uid}-h-${p.id}`;
            return (
              <div key={p.id} className="menu-group" role="group" aria-labelledby={headId}>
                <div className="menu-head" id={headId}>
                  <ProviderMark kind={p.kind} />
                  {providerName(p)}
                  <span className={`menu-meta mono ${mt.tone || ""}`}>{mt.text}</span>
                </div>
                {!(p.kind === "llama" && isOffline(p)) &&
                  p.models.map((m) => {
                    const i = rows.findIndex((r) => r.p.id === p.id && r.m.id === m.id);
                    const selected = i === selectedIndex;
                    return (
                      <div
                        key={m.id}
                        id={`${uid}-o${i}`}
                        role="option"
                        aria-selected={selected}
                        aria-disabled={rows[i].disabled || undefined}
                        className={`option${i === active ? " active" : ""}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pick(i)}
                        onMouseEnter={() => !rows[i].disabled && setActive(i)}
                      >
                        <span className={p.kind === "llama" ? "mono small" : ""}>{m.label}</span>
                        {selected ? <Icon name="check" size={16} /> : p.kind === "llama" && p.status === "ready" && (
                          <span className="state">{m.state === "loaded" ? "loaded" : m.state === "loading" ? "loading…" : "loads on use"}</span>
                        )}
                      </div>
                    );
                  })}
                {p.kind === "llama" && p.status === "ready" && (
                  <div className="menu-foot">
                    List comes from the server
                    <button type="button" className="btn-small" onClick={() => onRefresh(p.id)}><Icon name="refresh" size={14} />Refresh</button>
                  </div>
                )}
                {p.kind === "llama" && p.status === "loading" && (
                  <div className="menu-note statebox-warn">
                    Server is loading a model
                    <button type="button" className="btn-small" onClick={() => onRefresh(p.id)}>Retry</button>
                  </div>
                )}
                {p.kind === "llama" && isOffline(p) && (
                  <div className="menu-note statebox-err">
                    <span>Can't reach <span className="mono">{p.host}</span></span>
                    <button type="button" className="btn-small" onClick={() => onRefresh(p.id)}>Retry</button>
                  </div>
                )}
                {p.kind !== "llama" && p.status !== "ready" && (
                  <p className="menu-note muted">{p.kind === "claude" ? "Claude isn't connected on this machine." : "ChatGPT is signed out."} The owner can fix this under Connections.</p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

import { useState } from "react";
import { api, type ClusterState, type ScoutState, type SimilarState, type Site, type TopicClusterItem } from "../api";
import { useLoad } from "../hooks";
import { Chip, EmptyState, Icon, PageHeader, Spinner, relTime } from "../ui";

const URGENCY = {
  high: { label: "Dringend", tone: "danger" },
  medium: { label: "Aktuell", tone: "warn" },
  low: { label: "Zeitlos, wieder relevant", tone: "info" },
} as const;

function ScoutCard({ site }: { site: Site }) {
  const scout = useLoad(() => api.get<ScoutState>(`/api/sites/${site.id}/scout`), (s) => (s.enabled && (s.runRequested || s.running)) || s.focusPending || s.running);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [testInfo, setTestInfo] = useState<string>();
  const [wish, setWish] = useState("");
  const similar = useLoad(() => api.get<SimilarState>(`/api/sites/${site.id}/ideas/similar`));
  const state = scout.data;

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    setTestInfo(undefined);
    try {
      await action();
      await scout.reload();
      await similar.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!state) return <div className="card">{scout.error ? <span className="error">{scout.error}</span> : <span className="muted"><Spinner /> Themen-Scout wird geladen …</span>}</div>;

  return (
    <div className="card stack">
      <div className="card-title"><Icon name="sparkles" /> Themen-Scout</div>
      <label className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
        <input type="checkbox" style={{ width: "auto" }} checked={state.enabled} disabled={busy} onChange={(e) => void act(() => api.put(`/api/sites/${site.id}/scout`, { enabled: e.target.checked }))} />
        <span><strong>{state.enabled ? "Eingeschaltet" : "Ausgeschaltet"}</strong> – sucht wöchentlich im Netz, welche Themen aus deinem Portfolio gerade aktuell sind</span>
      </label>
      <span className="muted">
        Ausgangspunkt sind dein Themenportfolio (unter „Websites“) und die Kategorien der Website. Die KI recherchiert neue Urteile, Gesetzesänderungen, Fristen und Berichterstattung, lässt bereits behandelte Themen weg und begründet jeden Vorschlag. Mit eingerichteter Search Console kommen die echten Suchanfragen deiner Website dazu (wachsende Begriffe, Lücken); allgemeine Suchvolumen bei Google kennt der Scout nicht. Pro Lauf fallen Kosten für eine Websuche mit der KI an. Es wird nichts ohne dein Zutun geschrieben.
      </span>
      {state.enabled && (
        <div className="row">
          <button className="secondary" disabled={busy || state.runRequested || state.running} onClick={() => void act(() => api.post(`/api/sites/${site.id}/scout/run`))}>
            {state.runRequested || state.running ? <><Spinner /> {state.running ? "Suche läuft – das dauert etwa 1 bis 3 Minuten …" : "Suche wird gestartet …"}</> : "Jetzt nach Themen suchen"}
          </button>
          <span className="muted">
            {state.running && state.lastRunAt ? `Lauf gestartet ${relTime(state.lastRunAt)}` : state.lastRunAt ? `Letzter Lauf ${relTime(state.lastRunAt)}` : "Noch kein Lauf"}
            {state.dismissed > 0 ? ` · abgelehnt: ${state.dismissed}` : ""}
          </span>
        </div>
      )}
      <div className="stack" style={{ gap: 6 }}>
        <label>Eigenes Thema oder Stichworte
          <textarea rows={2} value={wish} maxLength={500} placeholder="z. B. Kündigung im Homeoffice, Datenschutz bei Bewerbungsfotos" onChange={(e) => setWish(e.target.value)} />
        </label>
        <div className="row">
          <button
            className="secondary"
            disabled={busy || wish.trim().length < 3 || state.focusPending || state.running}
            onClick={() => void act(async () => { await api.post(`/api/sites/${site.id}/scout/focus`, { focus: wish.trim() }); setWish(""); })}
          >
            Dazu nach Themen suchen
          </button>
          <button
            className="secondary"
            disabled={busy || wish.trim().length < 3}
            onClick={() => void act(async () => { await api.post(`/api/sites/${site.id}/scout/ideas`, { title: wish.trim().slice(0, 200) }); setWish(""); })}
          >
            Nur als Idee merken
          </button>
          {state.focusPending && <span className="muted"><Spinner /> Gezielte Suche wird gestartet …</span>}
        </div>
        <span className="muted">„Dazu nach Themen suchen“ recherchiert im Netz passende, aktuelle Themenvorschläge (Kosten wie ein Scout-Lauf, auch bei ausgeschaltetem Scout). „Nur als Idee merken“ legt dein Thema ohne Suche in die Liste.</span>
      </div>
      {state.lastError && (state.lastError.startsWith("Hinweis:") ? <span className="muted">{state.lastError}</span> : <span className="error">Letzter Lauf fehlgeschlagen: {state.lastError}</span>)}
      <div className="row">
        <span className="muted">
          Search Console: {!state.gsc.property ? "nicht eingerichtet (Property bei der Website eintragen)" : !state.gsc.keyFound ? "Schlüssel fehlt (JSON-Datei in den Ordner „secrets“ legen und neu starten)" : `verbunden mit ${state.gsc.property}`}
        </span>
        {state.gsc.property && state.gsc.keyFound && (
          <button
            className="secondary"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const r = await api.post<{ queries: number; impressions: number }>(`/api/sites/${site.id}/gsc/test`);
                setTestInfo(`Verbindung in Ordnung: ${r.queries} Suchbegriffe, ${r.impressions} Einblendungen in den letzten 28 Tagen.`);
              })
            }
          >
            Verbindung prüfen
          </button>
        )}
      </div>
      {testInfo && <span className="ok">{testInfo}</span>}
      {state.lastInfo && !state.running && <span className="muted">Letzter Lauf – {state.lastInfo}</span>}
      {state.enabled && !state.runRequested && !state.running && state.ideas.length === 0 && state.lastRunAt && !state.lastError && <span className="muted">Beim letzten Lauf wurden keine neuen Themen gefunden.</span>}
      {state.ideas.length > 0 && similar.data && (
        <span className="muted">
          {similar.data.available
            ? `Blog-Abgleich: ${similar.data.posts} vorhandene Beiträge geprüft${similar.data.checkedAt ? ` (${relTime(similar.data.checkedAt)})` : ""}. `
            : `Blog-Abgleich nicht möglich: ${similar.data.reason} `}
          <button type="button" className="link" disabled={busy} onClick={() => void act(async () => { await api.get(`/api/sites/${site.id}/ideas/similar?refresh=1`); })}>Neu abgleichen</button>
        </span>
      )}
      {state.ideas.map((idea) => (
        <div key={idea.id} className="card stack" style={{ boxShadow: "none" }}>
          <div className="row spread">
            <strong>{idea.title}</strong>
            <span className="row" style={{ flex: "0 0 auto", gap: 6 }}>{idea.origin === "own" && <Chip tone="info">Eigener Vorschlag</Chip>}{idea.origin === "cluster" && <Chip tone="info">Aus Themencluster</Chip>}{idea.origin === "focus" && <Chip tone="info">Gezielt gesucht</Chip>}{idea.origin !== "own" && idea.origin !== "cluster" && <Chip tone={URGENCY[idea.urgency].tone}>{URGENCY[idea.urgency].label}</Chip>}</span>
          </div>
          <span className="muted">{[idea.area, idea.keyword && `Suchbegriff: ${idea.keyword}`].filter(Boolean).join(" · ")}</span>
          {idea.origin !== "own" && <span><strong>{idea.origin === "cluster" ? "Einordnung" : "Warum jetzt"}:</strong> {idea.whyNow}</span>}
          {(similar.data?.matches[idea.id] ?? []).length > 0 && (
            <div className="notice" style={{ padding: "8px 12px" }}>
              <strong>{similar.data!.matches[idea.id]![0]!.level === "identical" ? "Vermutlich schon behandelt:" : "Ähnliche Beiträge im Blog:"}</strong>{" "}
              {similar.data!.matches[idea.id]!.map((m, i) => (
                <span key={m.url}>{i > 0 && " · "}<a href={m.url} target="_blank" rel="noreferrer noopener">{m.title}</a> <span className="muted">({m.level === "identical" ? "sehr ähnlich" : "ähnlich"})</span></span>
              ))}
              {similar.data!.matches[idea.id]![0]!.level === "identical" && <span className="muted"> – dann besser „Als umgesetzt markieren“ oder „Ablehnen“.</span>}
            </div>
          )}
          {idea.demandNote && <span><strong>Suchdaten:</strong> {idea.demandNote}</span>}
          {idea.angle && <span><strong>Nutzen für Leser:</strong> {idea.angle}</span>}
          {idea.sources.length > 0 && (
            <span className="muted">
              Quellen: {idea.sources.map((s, i) => <span key={s.url}>{i > 0 && " · "}<a href={s.url} target="_blank" rel="noreferrer noopener">{s.title || s.url}</a></span>)}
            </span>
          )}
          <div className="row">
            {idea.postId ? (
              <a href={`#/posts/${idea.postId}`}>Beitrag ansehen →</a>
            ) : (
              <button
                disabled={busy}
                onClick={() => {
                  const dup = similar.data?.matches[idea.id]?.[0];
                  if (dup?.level === "identical" && !window.confirm(`Im Blog gibt es vermutlich schon einen sehr ähnlichen Beitrag:\n„${dup.title}“\n\nTrotzdem einen neuen Beitrag erstellen?`)) return;
                  void act(async () => {
                    const post = await api.post<{ id: string }>(`/api/scout/ideas/${idea.id}/post`);
                    window.location.hash = `#/posts/${post.id}`;
                  });
                }}
              >
                Beitrag dazu erstellen
              </button>
            )}
            <button className="secondary" disabled={busy} onClick={() => void act(() => api.post(`/api/scout/ideas/${idea.id}/done`, { done: true }))}>Als umgesetzt markieren</button>
            <button className="secondary" disabled={busy} onClick={() => void act(() => api.post(`/api/scout/ideas/${idea.id}/dismiss`))}>Ablehnen</button>
          </div>
        </div>
      ))}
      {state.done.length > 0 && (
        <details>
          <summary>Umgesetzt ({state.done.length})</summary>
          <div className="list">
            {state.done.map((idea) => (
              <div key={idea.id} className="list-item">
                <div className="list-main">
                  <div className="list-title">{idea.title}</div>
                  <div className="list-meta">{idea.area && <span className="chip">{idea.area}</span>}{idea.doneAt && <span>markiert {relTime(idea.doneAt)}</span>}{idea.postId && <a href={`#/posts/${idea.postId}`}>Beitrag ansehen →</a>}</div>
                </div>
                {!idea.postId && <button className="secondary" disabled={busy} onClick={() => void act(() => api.post(`/api/scout/ideas/${idea.id}/done`, { done: false }))}>Markierung entfernen</button>}
              </div>
            ))}
          </div>
        </details>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

function ClusterBlock({ cluster, busy, onIdea }: { cluster: TopicClusterItem; busy: boolean; onIdea: (cluster: TopicClusterItem, index: number) => void }) {
  const others = cluster.members.filter((m) => !m.isPillar);
  const withoutLink = cluster.pillarUrl && cluster.linksChecked > 0 ? others.filter((m) => !m.linksToPillar) : [];
  return (
    <details className="card fold-card" style={{ boxShadow: "none" }}>
      <summary>
        <strong>{cluster.name}</strong>{" "}
        <Chip tone="neutral">{cluster.members.length} Beitr{cluster.members.length === 1 ? "ag" : "äge"}</Chip>{" "}
        <Chip tone={cluster.pillarUrl ? "success" : "warn"}>{cluster.pillarUrl ? "Hauptseite vorhanden" : "Hauptseite fehlt"}</Chip>{" "}
        {cluster.gaps.length > 0 && <Chip tone="info">{cluster.gaps.length} Lücke{cluster.gaps.length === 1 ? "" : "n"}</Chip>}
      </summary>
      <div className="stack" style={{ marginTop: 10 }}>
        {cluster.summary && <span className="muted">{cluster.summary}{cluster.area ? ` (${cluster.area})` : ""}</span>}
        {cluster.pillarUrl && (
          <span>
            <strong>Hauptseite:</strong> <a href={cluster.pillarUrl} target="_blank" rel="noreferrer noopener">{cluster.pillarTitle}</a>
            {cluster.linksChecked > 0 && others.length > 0 && (
              <> – {others.length - withoutLink.length} von {others.length} Beiträgen des Clusters verlinken sie{withoutLink.length > 0 ? ", " : "."}{withoutLink.length > 0 && <strong>{withoutLink.length} nicht</strong>}</>
            )}
          </span>
        )}
        {withoutLink.length > 0 && (
          <span className="muted">
            Ohne Link auf die Hauptseite: {withoutLink.map((m, i) => <span key={m.url}>{i > 0 && " · "}<a href={m.url} target="_blank" rel="noreferrer noopener">{m.title}</a></span>)}. Tipp: Unter „Überarbeiten“ → „Rückwärts-Verlinkung“ die Hauptseite wählen; das Tool liefert fertige Sätze mit Link.
          </span>
        )}
        {cluster.members.length > 0 && (
          <details>
            <summary>Beiträge im Cluster ({cluster.members.length})</summary>
            <div className="list">
              {cluster.members.map((m) => (
                <div key={m.url} className="list-item">
                  <div className="list-main">
                    <div className="list-title"><a href={m.url} target="_blank" rel="noreferrer noopener">{m.title}</a></div>
                    <div className="list-meta">
                      {m.isPillar ? <span className="chip">Hauptseite</span> : cluster.linksChecked > 0 && cluster.pillarUrl ? <span>{m.linksToPillar ? "verlinkt die Hauptseite" : "verlinkt die Hauptseite nicht"}</span> : null}
                      {cluster.linksChecked > 0 && <span>{m.linksIn} eingehende, {m.linksOut} ausgehende Links im Cluster</span>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}
        {cluster.gaps.length > 0 && (
          <div className="stack" style={{ gap: 6 }}>
            <strong>Fehlende Themen</strong>
            {cluster.gaps.map((g, i) => (
              <div key={`${g.title}-${i}`} className="card stack" style={{ boxShadow: "none" }}>
                <div className="row spread">
                  <strong>{g.title}</strong>
                  {g.pillar && <Chip tone="warn">Hauptseite</Chip>}
                </div>
                <span className="muted">{g.keyword && `Suchbegriff: ${g.keyword}`}</span>
                {g.angle && <span><strong>Nutzen für Leser:</strong> {g.angle}</span>}
                {g.why && <span><strong>Warum:</strong> {g.why}</span>}
                <div className="row">
                  {g.ideaId ? <span className="ok">Als Idee gemerkt (siehe Liste oben)</span> : <button className="secondary" disabled={busy} onClick={() => onIdea(cluster, i)}>Als Idee übernehmen</button>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

function ClusterCard({ site, onIdeasChanged }: { site: Site; onIdeasChanged: () => void }) {
  const state = useLoad(() => api.get<ClusterState>(`/api/sites/${site.id}/clusters`));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const data = state.data;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      await state.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <div className="card">{state.error ? <span className="error">{state.error}</span> : <span className="muted"><Spinner /> Themencluster werden geladen …</span>}</div>;
  return (
    <div className="card stack">
      <div className="card-title"><Icon name="search" /> Themencluster</div>
      <span className="muted">
        Ordnet die vorhandenen Beiträge der Website zu Themenfeldern, nennt je Feld die Hauptseite (Überblicksbeitrag, auf den die anderen verlinken sollten), zeigt, welche Beiträge sie schon verlinken, und schlägt fehlende Unterthemen vor, die du als Idee übernehmen kannst. Kosten: eine KI-Anfrage mit dem leichten Modell (wenige Cent); es wird nichts geändert und nichts geschrieben.
      </span>
      <div className="row">
        <button className="secondary" disabled={busy || !data.canAnalyze} onClick={() => void run(() => api.post(`/api/sites/${site.id}/clusters/analyze`))}>
          {busy ? <><Spinner /> Analysiere – das dauert etwa eine Minute …</> : data.analyzedAt ? "Neu analysieren" : "Themencluster analysieren"}
        </button>
        {data.analyzedAt && !busy && <span className="muted">Letzte Analyse {relTime(data.analyzedAt)}{data.info ? ` – ${data.info}` : ""}</span>}
        {!data.canAnalyze && <span className="muted">Trage bei der Website eine Adresse oder ein Themenportfolio ein.</span>}
      </div>
      {error && <span className="error">{error}</span>}
      {data.analyzedAt && data.clusters.length === 0 && !busy && <span className="muted">Es wurden keine Themencluster gefunden.</span>}
      {data.clusters.map((cluster) => (
        <ClusterBlock
          key={cluster.id}
          cluster={cluster}
          busy={busy}
          onIdea={(c, index) => void run(async () => { await api.post(`/api/clusters/${c.id}/gaps/${index}/idea`); onIdeasChanged(); })}
        />
      ))}
    </div>
  );
}

export function ScoutPage() {
  const sites = useLoad(() => api.get<Site[]>("/api/sites"));
  const [siteId, setSiteId] = useState("");
  const [ideasVersion, setIdeasVersion] = useState(0);
  const list = sites.data ?? [];
  const active = list.find((s) => s.id === siteId) ?? list[0];

  return (
    <>
      <PageHeader title="Themenideen" subtitle="Aktuell gefragte Themen aus deinem Portfolio – die Auswahl für den nächsten Beitrag." />
      {sites.data && list.length === 0 && <EmptyState icon="globe" title="Keine Website angelegt">Lege unter „Websites“ eine Website an.</EmptyState>}
      {list.length > 1 && (
        <div className="card stack">
          <div className="row">
            <label>Website
              <select value={active?.id ?? ""} onChange={(e) => setSiteId(e.target.value)}>
                {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          </div>
        </div>
      )}
      {active && !active.portfolio.trim() && !active.baseUrl && <span className="error">Für diese Website sind weder ein Themenportfolio noch eine Adresse hinterlegt. Trage unter „Websites“ Schwerpunkte ein.</span>}
      {active && <ScoutCard key={`${active.id}-${ideasVersion}`} site={active} />}
      {active && <ClusterCard key={`cluster-${active.id}`} site={active} onIdeasChanged={() => setIdeasVersion((v) => v + 1)} />}
    </>
  );
}

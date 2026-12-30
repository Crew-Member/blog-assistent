import { useEffect, useState } from "react";
import { POST_LABEL, api, isBusy, type Competition, type PostUsage, type FactCheck, type PostDetail, type Site, type PostImage, type TitleSuggestion, type WpPrepare, type WpPublishResult } from "../api";
import { useLoad } from "../hooks";
import { ContentEditor } from "./ContentEditor";
import { usd } from "./CostsPage";
import { Chip, Icon, PageHeader, POST_TONE, SkeletonPage, Spinner, Stepper, StatusChip, type Tone } from "../ui";

const FACT_LABEL: Record<FactCheck["status"], string> = {
  passed: "Faktencheck bestanden – keine Beanstandungen",
  revised: "Faktencheck: Text wurde korrigiert",
  needs_review: "Faktencheck: bitte vor Veröffentlichung prüfen",
  skipped: "Faktencheck nicht durchgeführt – Entwurf ungeprüft",
};
const PROBLEM_LABEL = { unsupported: "nicht belegt", contradicted: "widerspricht den Belegen", imprecise: "ungenau" } as const;
const ACTION_LABEL = { removed: "entfernt", softened: "entschärft", flagged: "unverändert – bitte prüfen" } as const;
const REF_LABEL = { aktenzeichen: "Aktenzeichen", norm: "Norm", datum: "Datum" } as const;

function FactCheckPanel({ check, claims }: { check: FactCheck; claims: string[] }) {
  const missing = check.references.filter((r) => !r.found);
  return (
    <div className={`card ${check.status === "passed" || check.status === "revised" ? "" : "warn"}`}>
      <div className="card-title"><Icon name={check.status === "passed" || check.status === "revised" ? "shield" : "alert"} /> {FACT_LABEL[check.status]}</div>
      <p>{check.summary}</p>
      {check.error && <p className="error">{check.error}</p>}
      {check.issues.length > 0 && (
        <ul>
          {check.issues.map((i, n) => (
            <li key={n}>
              „{i.claim}“ – {PROBLEM_LABEL[i.problem]}, {ACTION_LABEL[i.action]}
              <div className="muted">{i.evidence}</div>
            </li>
          ))}
        </ul>
      )}
      {check.references.length > 0 && (
        <p className="muted">
          Fundstellen im Text: {check.references.length}, davon in Recherche/Unterlagen wiederzufinden: {check.references.length - missing.length}.
          {missing.length > 0 && <> Nicht wiederzufinden: {missing.map((r) => `${REF_LABEL[r.kind]} ${r.text}`).join("; ")}</>}
        </p>
      )}
      {check.sourcesChecked && check.sourcesChecked.length > 0 && (
        <details>
          <summary>Primärquellen direkt geprüft: {check.sourcesChecked.filter((q) => q.ok).length} von {check.sourcesChecked.length} abgerufen</summary>
          <ul>
            {check.sourcesChecked.map((q) => (
              <li key={q.url}>
                <a href={q.url} target="_blank" rel="noreferrer noopener">{q.url}</a>{" "}
                <span className="muted">{q.ok ? "– abgerufen und für die Prüfung verwendet" : `– nicht verwendet (${q.reason ?? "unbekannt"})`}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {claims.length > 0 && (
        <>
          <strong>Offen – bitte prüfen:</strong>
          <ul>{claims.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </>
      )}
    </div>
  );
}


const stockLinks = (q: string) => [
  { name: "Pexels", url: `https://www.pexels.com/search/${encodeURIComponent(q)}/` },
  { name: "Unsplash", url: `https://unsplash.com/s/photos/${encodeURIComponent(q.trim().replace(/\s+/g, "-"))}` },
  { name: "Pixabay", url: `https://pixabay.com/images/search/${encodeURIComponent(q)}/` },
];

function ImagePanel({ post, onChanged }: { post: PostDetail; onChanged: () => void }) {
  const image = post.image;
  const features = useLoad(() => api.get<{ imageGeneration: string | null }>("/api/features"));
  const canGenerate = Boolean(features.data?.imageGeneration);
  const [form, setForm] = useState({ prompt: "", altText: "", caption: "", style: "illustration" as PostImage["style"] });
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [upload, setUpload] = useState<{ file?: File; source: string; ai: boolean; alt: string; caption: string }>({ source: "", ai: false, alt: "", caption: "" });

  useEffect(() => {
    if (image) setForm({ prompt: image.prompt, altText: image.altText, caption: image.caption, style: image.style });
    setDirty(false);
  }, [image?.id, image?.updatedAt]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const edit = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm({ ...form, [key]: e.target.value });
    setDirty(true);
  };
  const working = image?.status === "QUEUED" || image?.status === "GENERATING";
  const label = post.site.labelAiImages && image?.aiGenerated;
  const uploadOnly = Boolean(image && image.origin === "UPLOAD" && !image.prompt);
  const altValue = image ? form.altText : upload.alt;
  const captionValue = image ? form.caption : upload.caption;

  return (
    <div className="card stack">
      <div className="card-title"><Icon name="image" /> Beitragsbild</div>
      {!image && (
        <div className="row">
          <button disabled={busy} onClick={() => run(() => api.post(`/api/posts/${post.id}/image/plan`, { style: "illustration" }))}>{busy ? "Bitte warten …" : "Bildvorschlag: Illustration"}</button>
          <button className="secondary" disabled={busy} onClick={() => run(() => api.post(`/api/posts/${post.id}/image/plan`, { style: "photo" }))}>Bildvorschlag: Foto</button>
          <span className="muted">Die KI schreibt Prompt, Alt-Text und Bildunterschrift – mit lebendigem Motiv, ohne Schrift im Bild und ohne reale Personen.</span>
        </div>
      )}

      {image && (
        <div className="grid">
          <div className="stack">
            {!uploadOnly && <label>Stil
              <select value={form.style} onChange={edit("style")} disabled>
                <option value="illustration">Illustration</option>
                <option value="photo">Foto</option>
              </select>
            </label>}
            {!uploadOnly && <label>Bild-Prompt <span className="muted">– auch für andere Bilddienste nutzbar</span>
              <textarea rows={5} value={form.prompt} onChange={edit("prompt")} />
            </label>}
            <label>Alt-Text (Barrierefreiheit, höchstens 125 Zeichen) <span className="muted">({form.altText.length})</span>
              <input value={form.altText} onChange={edit("altText")} />
            </label>
            <label>Bildunterschrift<input value={form.caption} onChange={edit("caption")} /></label>
            {label && <span className="muted">Beim Senden an WordPress wird „Bild: KI-generiert“ an die Unterschrift angehängt, im Bild vermerkt und als sichtbarer Hinweis vorn in den Beitrag gesetzt.</span>}
            <div className="row">
              <button disabled={busy || !dirty} onClick={() => run(() => api.put(`/api/posts/${post.id}/image`, { prompt: form.prompt, altText: form.altText, caption: form.caption }))}>Änderungen speichern</button>
              {!uploadOnly && <button
                className="secondary"
                disabled={busy || dirty}
                onClick={async () => {
                  await navigator.clipboard.writeText(form.prompt).catch(() => undefined);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? "Kopiert" : "Prompt kopieren"}
              </button>}
            </div>
            <div className="row">
              {!uploadOnly && <button disabled={busy || dirty || working || !canGenerate} title={canGenerate ? "" : "Keine Bildgenerierung eingerichtet (IMAGE_PROVIDER)"} onClick={() => run(() => api.post(`/api/posts/${post.id}/image/generate`))}>
                {working ? "Bild wird erzeugt …" : image.hasFile && image.origin === "AI" ? "Neu generieren" : "Bild generieren"}
              </button>}
              <button className="secondary" disabled={busy || working} onClick={() => { if (!image.hasFile || confirm("Neuen Vorschlag erstellen? Das vorhandene Bild wird ersetzt.")) void run(() => api.post(`/api/posts/${post.id}/image/plan`, { style: form.style })); }}>Neuer Vorschlag</button>
              <button className="secondary danger" disabled={busy || working} onClick={() => run(() => api.del(`/api/posts/${post.id}/image`))}>Bild entfernen</button>
            </div>
            {!canGenerate && !uploadOnly && <span className="muted">Die automatische Bildgenerierung ist nicht eingerichtet. Du kannst den Prompt in einem anderen Bilddienst verwenden und das Ergebnis unten hochladen.</span>}
            {image.status === "FAILED" && image.error && <span className="error">{image.error}</span>}
          </div>

          <div className="stack">
            {image.hasFile ? (
              <>
                <img src={`/api/posts/${post.id}/image/file?v=${encodeURIComponent(image.updatedAt)}`} alt={form.altText} style={{ width: "100%", borderRadius: 6, border: "1px solid var(--line)" }} />
                <span className="muted">
                  {image.origin === "AI" ? "KI-generiert" : image.aiGenerated ? "Hochgeladen (KI-generiert)" : "Hochgeladen"}
                  {image.sourceNote ? ` · ${image.sourceNote}` : ""}
                  {image.inWordPress ? " · in WordPress" : ""}
                </span>
              </>
            ) : (
              <div className="dropzone" style={{ cursor: "default" }}>{working ? "Bild wird erzeugt …" : "Noch kein Bild"}</div>
            )}
          </div>
        </div>
      )}

      {(
        <details open={!image}>
          <summary>Eigenes oder lizenzfreies Bild hochladen{image ? "" : " (ohne KI-Vorschlag)"}</summary>
          <div className="stack" style={{ marginTop: 8 }}>
            <span className="muted">
              Lizenzfreie Fotos suchen („{image?.searchQuery || post.focusKeyword || post.title || "legal documents"}“):{" "}
              {stockLinks(image?.searchQuery || post.focusKeyword || post.title || "legal documents").map((l, i) => (
                <span key={l.name}>{i > 0 && " · "}<a href={l.url} target="_blank" rel="noreferrer noopener">{l.name}</a></span>
              ))}
              . Lizenzbedingungen bitte selbst prüfen; Quelle und Lizenz werden mit dem Bild gespeichert.
            </span>
            <label>Bilddatei (PNG, JPEG oder WebP, höchstens 10 MB)<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setUpload({ ...upload, file: e.target.files?.[0] })} /></label>
            <label>Quelle und Lizenz (Pflicht)<input value={upload.source} onChange={(e) => setUpload({ ...upload, source: e.target.value })} placeholder="z. B. Pexels, Pexels-Lizenz, Foto: Name – oder: Eigenes Foto" /></label>
            {!image && (
              <>
                <label>Alt-Text (Barrierefreiheit, höchstens 125 Zeichen) <span className="muted">({upload.alt.length})</span><input value={upload.alt} onChange={(e) => setUpload({ ...upload, alt: e.target.value })} /></label>
                <label>Bildunterschrift (optional)<input value={upload.caption} onChange={(e) => setUpload({ ...upload, caption: e.target.value })} /></label>
              </>
            )}
            <label className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
              <input type="checkbox" style={{ width: "auto" }} checked={upload.ai} onChange={(e) => setUpload({ ...upload, ai: e.target.checked })} />
              Das Bild ist KI-generiert (z. B. aus einem anderen KI-Dienst) – wird entsprechend gekennzeichnet
            </label>
            <div>
              <button
                disabled={busy || !upload.file || upload.source.trim().length < 3}
                onClick={() =>
                  run(async () => {
                    const body = new FormData();
                    body.append("sourceNote", upload.source);
                    body.append("aiGenerated", String(upload.ai));
                    body.append("altText", altValue);
                    body.append("caption", captionValue);
                    body.append("file", upload.file!, upload.file!.name);
                    await api.post(`/api/posts/${post.id}/image/upload`, body);
                    setUpload({ source: "", ai: false, alt: "", caption: "" });
                  })
                }
              >
                Bild hochladen
              </button>
            </div>
          </div>
        </details>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

const REFINE_IDEAS = ["Kürzer fassen", "Einstieg griffiger formulieren", "Einfachere Sprache, weniger Juristendeutsch", "Handlungsempfehlungen als Checkliste", "Fazit klarer formulieren"];

function RefinePanel({ post, dirty, onDone }: { post: PostDetail; dirty: boolean; onDone: () => void }) {
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();

  async function run(action: () => Promise<{ note?: string } | undefined>) {
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    try {
      const result = await action();
      setNote(result?.note);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="card fold-card">
      <summary className="card-title"><Icon name="sparkles" /> Mit KI nachschärfen <span className="muted fold-hint">Text nach Anweisung ändern, rückgängig machbar</span></summary>
      <div className="stack" style={{ marginTop: 12 }}>
      <span className="muted">Die KI ändert den Text nach deiner Anweisung – ohne neue Fakten, ohne neue Links. Das Ergebnis lässt sich rückgängig machen. Der Faktencheck oben bezieht sich auf die Fassung davor.</span>
      <div className="row">
        {REFINE_IDEAS.map((idea) => <button key={idea} type="button" className="secondary" disabled={busy} onClick={() => setInstruction(idea)}>{idea}</button>)}
      </div>
      <label>Anweisung
        <textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="z. B. Den zweiten Abschnitt kürzer und verständlicher fassen, den Einstieg mit der Kernaussage beginnen." />
      </label>
      {dirty && <span className="error">Es gibt ungespeicherte Änderungen im Textfeld – bitte erst speichern, sonst gehen sie verloren.</span>}
      <div className="row">
        <button disabled={busy || dirty || instruction.trim().length < 3} onClick={() => run(async () => { const r = await api.post<{ note: string }>(`/api/posts/${post.id}/refine`, { instruction }); setInstruction(""); return r; })}>
          {busy ? <><Spinner /> Die KI überarbeitet …</> : "Text nachschärfen"}
        </button>
        {post.canUndoRefine && <button className="secondary" disabled={busy} onClick={() => run(async () => { await api.post(`/api/posts/${post.id}/refine/undo`); return undefined; })}>Letzte Änderung rückgängig</button>}
      </div>
      {note && <div className="notice"><Icon name="check" size={16} /> {note}</div>}
      {error && <span className="error">{error}</span>}
      </div>
    </details>
  );
}

function SiteSwitch({ post, dirty, onDone }: { post: PostDetail; dirty: boolean; onDone: () => void }) {
  const sites = useLoad(() => api.get<Site[]>("/api/sites"));
  const others = (sites.data ?? []).filter((s) => s.id !== post.site.id);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [info, setInfo] = useState<string[]>();
  const chosen = others.find((s) => s.id === (target || others[0]?.id));
  if (others.length === 0 && !info) return null;

  async function move() {
    if (!chosen) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.post<{ moved: number; site: { name: string }; warnings: string[] }>(`/api/posts/${post.id}/site`, { siteId: chosen.id });
      setInfo([`Der Beitrag${r.moved > 1 ? ` und ${r.moved - 1} weitere aus demselben Upload gehören` : " gehört"} jetzt zu „${r.site.name}“.`, ...r.warnings]);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="card fold-card" style={{ marginBottom: 16 }}>
      <summary>Falsche Website gewählt? Website wechseln</summary>
      <div className="stack" style={{ marginTop: 10 }}>
        <span className="muted">
          Der Beitrag (samt Upload und den übrigen Beiträgen daraus) wechselt zu einer anderen Website. Disclaimer, Schlussabsatz und Datumszeile werden für die neue Website neu gesetzt; WordPress-Kategorien und Mediathek-Verknüpfung werden zurückgesetzt. Der Text bleibt unverändert und ist noch im Stil der bisherigen Website geschrieben: Passe ihn danach mit „KI-Nachschärfung“ an (z. B. „Passe Ansprache, Ton und Stil an die neue Website an“). Bildstil und Bildvorschlag ggf. im Reiter „Bild“ neu erstellen. Möglich, solange nichts aus dem Upload an WordPress gesendet wurde.
        </span>
        <div className="row">
          <label>Neue Website
            <select value={chosen?.id ?? ""} disabled={busy} onChange={(e) => setTarget(e.target.value)}>
              {others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <button className="secondary" disabled={busy || dirty || !chosen} onClick={() => void move()}>{busy ? <><Spinner /> Wechsle …</> : `Zu „${chosen?.name ?? ""}“ wechseln`}</button>
        </div>
        {dirty && <span className="muted">Bitte zuerst die ungespeicherten Änderungen im Reiter „Text“ speichern.</span>}
        {error && <span className="error">{error}</span>}
        {info && info.map((line, i) => <span key={i} className={i === 0 ? "ok" : "muted"}>{line}</span>)}
      </div>
    </details>
  );
}

function TitleSuggestions({ postId, current, onPick }: { postId: string; current: string; onPick: (title: string) => void }) {
  const [items, setItems] = useState<TitleSuggestion[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function load() {
    setBusy(true);
    setError(undefined);
    try {
      setItems((await api.post<{ titles: TitleSuggestion[] }>(`/api/posts/${postId}/titles`)).titles);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="row">
        <button type="button" className="secondary" disabled={busy} onClick={load}>
          {busy ? <><Spinner /> Titel werden vorgeschlagen …</> : items ? "Neue Titelvorschläge" : "Titelvorschläge ansehen"}
        </button>
      </div>
      {error && <span className="error">{error}</span>}
      {items && (
        <div className="list">
          {items.map((t) => (
            <button key={t.title} type="button" className={`list-item${t.title === current ? " active" : ""}`} onClick={() => onPick(t.title)} style={{ textAlign: "left" }}>
              <span><strong>{t.title}</strong> <span className="muted">{t.note}</span></span>
              <span className="muted">{t.length} Z. · {t.hasKeyword ? "Keyword ✓" : "ohne Keyword"}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CompetitionPanel({ c, ownWords }: { c: Competition; ownWords: number }) {
  const inRange = ownWords >= c.recommended.min * 0.85 && ownWords <= c.recommended.max * 1.15;
  return (
    <div className="card stack">
      <div className="card-title"><Icon name="layers" /> Vergleich mit den Top-Ergebnissen</div>
      <span className="muted">Suchbegriff „{c.keyword}“ · Suchintention: {c.intent}</span>
      <div className="row">
        <Chip tone={inRange ? "success" : "warn"} icon={inRange ? "check" : "alert"}>Dein Beitrag: {ownWords} Wörter</Chip>
        <Chip tone="neutral">Empfohlen: {c.recommended.min}–{c.recommended.max}</Chip>
        <Chip tone="neutral">Median der Treffer: {c.medianWords}</Chip>
      </div>
      {c.rationale && <span>{c.rationale}</span>}
      <details>
        <summary>{c.pages.length} verglichene Seiten</summary>
        <ul>
          {c.pages.map((p) => (
            <li key={p.url}><a href={p.url} target="_blank" rel="noreferrer noopener">{p.title}</a> <span className="muted">– {p.words} Wörter</span></li>
          ))}
          {c.failed.map((f) => <li key={f.url} className="muted">{f.url} – nicht ausgewertet ({f.reason})</li>)}
        </ul>
        <span className="muted">Treffer einer Websuche, nicht exakt Googles Reihenfolge. Die Länge ist nur eine Orientierung.</span>
      </details>
      {c.missingTopics.length > 0 && (
        <div>
          <strong>Aspekte, die Konkurrenzseiten behandeln:</strong>
          <ul>{c.missingTopics.map((t, i) => <li key={i}>{t}</li>)}</ul>
          <span className="muted">Die KI greift sie nur auf, wenn die Recherche sie belegt. Fehlt dir einer, ergänze ihn von Hand oder lass den Beitrag mit „Mit KI nachschärfen“ anpassen.</span>
        </div>
      )}
      {c.structureHints.length > 0 && <span className="muted">Gliederung bei den Top-Seiten: {c.structureHints.join(" · ")}</span>}
    </div>
  );
}

function UsageNote({ postId, status }: { postId: string; status: string }) {
  const { data } = useLoad(() => api.get<PostUsage>(`/api/posts/${postId}/usage`), () => isBusy(status));
  if (!data || data.calls === 0) return null;
  return (
    <details className="muted">
      <summary>Kosten dieses Beitrags: ca. {usd(data.costUsd)} (Schätzung)</summary>
      <ul>
        {data.steps.map((s) => <li key={s.step}>{s.label}: {usd(s.costUsd)}{s.calls > 1 ? ` (${s.calls}×)` : ""}</li>)}
      </ul>
      <a href="#/costs">Gesamtübersicht</a>
    </details>
  );
}

function WordPressPanel({ post, dirty, onDone }: { post: PostDetail; dirty: boolean; onDone: () => void }) {
  const [prep, setPrep] = useState<WpPrepare>();
  const [selected, setSelected] = useState<number[]>([]);
  const [primary, setPrimary] = useState<number>();
  const [newSelected, setNewSelected] = useState<string[]>([]);
  const [tags, setTags] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<WpPublishResult>();
  const [builder, setBuilder] = useState<string | undefined>(post.revisionOf?.builder ?? undefined);
  const [draftFlow, setDraftFlow] = useState(false);
  const [keepDate, setKeepDate] = useState(true);
  const [copied, setCopied] = useState(false);

  /** Veroeffentlichten Originalbeitrag ersetzen (Datum und Adresse bleiben). Bei Seitenbaukasten-Beitraegen nur mit force. */
  async function replaceOriginal(force = false) {
    const warning = force
      ? `Der Beitrag „${post.revisionOf?.title}“ wird mit dem Text überschrieben, aber die Seite zeigt weiter den Inhalt des Seitenbaukastens. Trotzdem ersetzen?`
      : `Den veröffentlichten Beitrag „${post.revisionOf?.title}“ jetzt mit dem neuen Text überschreiben? Er ist sofort live; WordPress behält den alten Stand in den Versionen.`;
    if (!confirm(warning)) return;
    setBusy(true);
    setError(undefined);
    try {
      setResult(await api.post<WpPublishResult>(`/api/posts/${post.id}/wordpress/publish`, { replaceOriginal: true, confirmReplace: true, confirmBuilder: force }));
      onDone();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const m = /^BUILDER:([^:]*):/.exec(message);
      if (m) setBuilder(m[1] || "Seitenbaukasten");
      else setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function copyForBuilder() {
    setError(undefined);
    try {
      const c = await api.get<{ html: string; text: string }>(`/api/posts/${post.id}/wordpress/content`);
      try {
        await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([c.html], { type: "text/html" }), "text/plain": new Blob([c.text], { type: "text/plain" }) })]);
      } catch {
        await navigator.clipboard.writeText(c.html);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const builderUrl = post.revisionOf
    ? `${post.site.baseUrl.replace(/\/+$/, "")}/wp-admin/post.php?post=${post.revisionOf.wpPostId}&action=${builder === "Elementor" ? "elementor" : "edit"}`
    : "";

  async function load() {
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      const p = await api.post<WpPrepare>(`/api/posts/${post.id}/wordpress/prepare`);
      setPrep(p);
      setSelected(p.suggested);
      setPrimary(p.suggested[0]);
      setNewSelected([]);
      setTags(p.tags.join(", "));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.post<WpPublishResult>(`/api/posts/${post.id}/wordpress/publish`, {
        categoryIds: selected,
        ...(primary && selected.includes(primary) ? { primaryCategoryId: primary } : {}),
        newCategories: newSelected,
        tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
        keepOriginalDate: Boolean(post.revisionOf) && keepDate,
      });
      setResult(r);
      setPrep(undefined);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const editUrl = result?.editUrl ?? post.wpEditUrl;
  const seo = result?.seo ?? post.wpSeo;

  return (
    <div className="card stack">
      <div className="card-title"><Icon name="send" /> WordPress</div>
      {editUrl && (
        <div>
          {post.wpReplacedAt ? "Originalbeitrag in WordPress" : "Entwurf in WordPress"}: <a href={editUrl} target="_blank" rel="noreferrer noopener">im Editor öffnen</a>
          {post.wpPushedAt && <span className="muted"> · zuletzt gesendet {new Date(post.wpPushedAt).toLocaleString("de-DE")}</span>}
        </div>
      )}
      {seo && <div className={seo.status === "set" ? "ok" : "error"}>{seo.message}</div>}
      {dirty && <div className="error">Es gibt ungespeicherte Änderungen. Gesendet wird der gespeicherte Stand – bitte erst speichern.</div>}

      {post.revisionOf?.searchQueries ? <span className="muted">Bei der Überarbeitung berücksichtigt: {post.revisionOf.searchQueries} Suchanfragen aus der Search Console, über die dieser Beitrag gefunden wird.</span> : null}

      {post.revisionOf && !draftFlow && !prep && (
        <div className="stack">
          {!builder && (
            <>
              <span>Überarbeitung von „{post.revisionOf.title}“: Der veröffentlichte Beitrag wird mit diesem Text aktualisiert. Datum und Adresse bleiben, WordPress behält den alten Stand in den Versionen.</span>
              <div className="row">
                <button disabled={busy || dirty} onClick={() => void replaceOriginal(false)}>{busy ? "Bitte warten …" : "Beitrag in WordPress aktualisieren"}</button>
                <a href={post.revisionOf.url} target="_blank" rel="noreferrer noopener" className="muted">Original ansehen</a>
              </div>
            </>
          )}
          {builder && (
            <div className="notice">
              <strong><Icon name="alert" size={16} /> Dieser Beitrag wurde mit {builder} gebaut.</strong>
              <div style={{ marginTop: 6 }}>Die Website zeigt den Inhalt aus {builder}, nicht den Beitragstext – ein Ersetzen über das Tool würde auf der Seite nichts ändern. So geht es:</div>
              <ol style={{ margin: "6px 0 10px 18px", padding: 0 }}>
                <li>Text kopieren</li>
                <li>Beitrag in {builder} öffnen</li>
                <li>Den Text im Textblock einfügen und speichern (das Layout bleibt)</li>
              </ol>
              <div className="row">
                <button disabled={busy || dirty} onClick={() => void copyForBuilder()}><Icon name="copy" size={16} /> {copied ? "Kopiert" : "Text kopieren"}</button>
                <a className="chip chip-info" href={builderUrl} target="_blank" rel="noreferrer noopener" style={{ padding: "8px 14px" }}>In {builder} öffnen <Icon name="external" size={14} /></a>
              </div>
              {post.image?.aiGenerated && post.site.labelAiImages && <div className="muted" style={{ marginTop: 6 }}>Der Hinweis auf das KI-Bild ist im kopierten Text enthalten. Das Beitragsbild setzt du in WordPress selbst.</div>}
            </div>
          )}
          <details>
            <summary>Weitere Möglichkeiten</summary>
            <div className="stack" style={{ marginTop: 8 }}>
              <div><button className="secondary" onClick={() => setDraftFlow(true)}>Stattdessen als neuen Entwurf senden</button> <span className="muted">– das Original bleibt unverändert, der neue Beitrag bekommt eine eigene Adresse</span></div>
              {builder && <div><button className="secondary danger" disabled={busy || dirty} onClick={() => void replaceOriginal(true)}>Beitragstext trotzdem ersetzen</button> <span className="muted">– die Seite ändert sich dabei meist nicht sichtbar</span></div>}
            </div>
          </details>
        </div>
      )}

      {post.revisionOf && draftFlow && !prep && (
        <div className="stack">
          <label className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
            <input type="checkbox" style={{ width: "auto" }} checked={keepDate} onChange={(e) => setKeepDate(e.target.checked)} />
            <span>Datum des Originals übernehmen <span className="muted">– der neue Entwurf erhält das ursprüngliche Veröffentlichungsdatum. Die Adresse bekommt WordPress neu.</span></span>
          </label>
          <div><button className="link" onClick={() => setDraftFlow(false)}>← zurück zum Aktualisieren des Originals</button></div>
        </div>
      )}

      {result?.replaced && <div className="ok">Der veröffentlichte Beitrag wurde aktualisiert. Datum und Adresse sind unverändert.</div>}

      {!prep && (!post.revisionOf || draftFlow) && (
        <div className="row">
          <button disabled={busy || dirty} onClick={load}>{busy ? "Bitte warten …" : editUrl ? "Entwurf in WordPress aktualisieren" : "An WordPress senden (als Entwurf)"}</button>
          {editUrl && <span className="muted">Änderungen, die du in WordPress am Entwurf gemacht hast, werden dabei überschrieben. Bereits veröffentlichte Beiträge werden nie angefasst.</span>}
        </div>
      )}

      {prep && (
        <>
          {prep.suggestionError && <div className="error">{prep.suggestionError}</div>}
          <div>
            <strong>Kategorien</strong> <span className="muted">– Vorschlag der KI vorausgewählt, bitte prüfen.{" "}{selected.length > 1 ? "Bei mehreren Kategorien bitte die Hauptkategorie wählen – sie wird z. B. im Beitragsbild eingeblendet." : ""}</span>
            <div className="stack" style={{ gap: 4, marginTop: 6, maxHeight: 220, overflow: "auto" }}>
              {prep.categories.map((c) => (
                <label key={c.id} className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
                  <input type="checkbox" style={{ width: "auto" }} checked={selected.includes(c.id)} onChange={() => { const next = toggle(selected, c.id); setSelected(next); if (!next.includes(primary ?? -1)) setPrimary(next[0]); }} />
                  {c.parent ? "– " : ""}{c.name} <span className="muted">({c.count})</span>
                  {selected.length > 1 && selected.includes(c.id) && (
                    <label className="row" style={{ flexDirection: "row", gap: 4, flex: "0 0 auto", marginLeft: "auto", color: "inherit" }}>
                      <input type="radio" name="primary-cat" style={{ width: "auto" }} checked={primary === c.id} onChange={() => setPrimary(c.id)} /> Haupt
                    </label>
                  )}
                  {prep.suggested.includes(c.id) && <span className="tag">KI-Vorschlag</span>}
                </label>
              ))}
            </div>
          </div>
          {prep.newSuggestions.length > 0 && (
            <div>
              <strong>Neue Kategorie vorgeschlagen</strong> <span className="muted">– wird nur angelegt, wenn du sie ankreuzt</span>
              {prep.newSuggestions.map((name) => (
                <label key={name} className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
                  <input type="checkbox" style={{ width: "auto" }} checked={newSelected.includes(name)} onChange={() => setNewSelected(toggle(newSelected, name))} />
                  {name} <span className="tag">neu</span>
                </label>
              ))}
            </div>
          )}
          <label>Schlagwörter (durch Komma getrennt)<input value={tags} onChange={(e) => setTags(e.target.value)} /></label>
          <div className="row">
            <button disabled={busy} onClick={publish}>{busy ? "Sende …" : prep.existing ? "Entwurf aktualisieren" : "Als Entwurf in WordPress anlegen"}</button>
            <button className="secondary" disabled={busy} onClick={() => setPrep(undefined)}>Abbrechen</button>
          </div>
        </>
      )}
      {result?.imageNotice && <div className="ok">Sichtbarer Hinweis auf das KI-Bild wurde vorn in den Beitrag gesetzt.</div>}
      {result?.image && result.image.status !== "none" && <div className={result.image.status === "set" ? "ok" : "error"}>{result.image.message}</div>}
      {result && <div className="ok">{result.updated ? "Entwurf in WordPress aktualisiert." : "Entwurf in WordPress angelegt."} Er ist noch nicht veröffentlicht.</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

type PostTab = "check" | "text" | "seo" | "image" | "wp";
const POST_TABS: { id: PostTab }[] = [{ id: "check" }, { id: "text" }, { id: "seo" }, { id: "image" }, { id: "wp" }];

export function PostPage({ id }: { id: string }) {
  const { data, error, reload } = useLoad(() => api.get<PostDetail>(`/api/posts/${id}`), (p) => isBusy(p.status) || p.image?.status === "QUEUED" || p.image?.status === "GENERATING");
  const [form, setForm] = useState({ title: "", slug: "", metaDescription: "", focusKeyword: "", excerpt: "", contentHtml: "" });
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [tab, setTabState] = useState<PostTab>();

  useEffect(() => {
    if (data?.status === "DRAFT_READY") {
      setForm({
        title: data.title ?? "",
        slug: data.slug ?? "",
        metaDescription: data.metaDescription ?? "",
        focusKeyword: data.focusKeyword ?? "",
        excerpt: data.excerpt ?? "",
        contentHtml: data.contentHtml ?? "",
      });
    }
  }, [data?.status, data?.title, data?.contentHtml]);

  if (error) return <p className="error">{error}</p>;
  if (!data) return <SkeletonPage />;
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => { setForm({ ...form, [key]: e.target.value }); setSaved(false); setDirty(true); };
  const steps = ["Warteschlange", "Recherche", "Entwurf", "Faktencheck", "Fertig"];
  const stepIndex = { QUEUED: 0, RESEARCHING: 1, DRAFTING: 2, FACTCHECKING: 3, DRAFT_READY: 4, FAILED: 1 }[data.status];
  const seoOk = data.seoChecks.filter((c) => c.ok).length;
  const factTone: Tone = !data.factCheck ? "neutral" : data.factCheck.status === "passed" || data.factCheck.status === "revised" ? "success" : "warn";
  const factText = !data.factCheck ? "Faktencheck offen" : { passed: "Faktencheck bestanden", revised: "Faktencheck: korrigiert", needs_review: "Faktencheck: prüfen", skipped: "Faktencheck fehlt" }[data.factCheck.status];
  const needsCheck = !data.factCheck || data.factCheck.status === "needs_review" || data.factCheck.status === "skipped" || data.unverifiedClaims.length > 0;
  const savedTab = (() => {
    try {
      const v = sessionStorage.getItem(`post-tab-${id}`);
      return POST_TABS.some((t) => t.id === v) ? (v as PostTab) : undefined;
    } catch {
      return undefined;
    }
  })();
  const activeTab: PostTab = tab ?? savedTab ?? (needsCheck ? "check" : "text");
  const setTab = (next: PostTab) => {
    setTabState(next);
    try {
      sessionStorage.setItem(`post-tab-${id}`, next);
    } catch {
      /* ohne Speicher nur fuer diese Sitzung */
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <>
      <a className="back" href={`#/submissions/${data.topic.submissionId}`}><Icon name="arrowLeft" size={16} /> Zum Upload</a>
      <PageHeader title={data.title ?? data.topic.title} subtitle={data.site.name}>
        <StatusChip status={data.status} label={POST_LABEL[data.status]} tones={POST_TONE} />
      </PageHeader>

      {!data.wpPostId && !data.revisionOf && (data.status === "DRAFT_READY" || data.status === "FAILED") && <SiteSwitch post={data} dirty={dirty} onDone={() => void reload()} />}

      {data.source === "own" && (
        <div className="notice">
          <Icon name="pen" size={16} /> <strong>Eigener Text:</strong> Der Text stammt von dir und wurde unverändert übernommen. Die KI hat nur Titel, Meta-Description, Fokus-Keyword, Slug und Auszug ergänzt; ein Faktencheck fand nicht statt. Hinweise zur Auffindbarkeit stehen im Reiter „Prüfung“ unter den Recherchenotizen.
        </div>
      )}
      {data.revisionOf && (
        <div className="notice">
          <Icon name="pen" size={16} /> Überarbeitung von{" "}
          <a href={data.revisionOf.url} target="_blank" rel="noreferrer noopener">„{data.revisionOf.title}“</a>. Beim Senden an WordPress entsteht ein <strong>neuer Entwurf</strong>; der veröffentlichte Beitrag bleibt unverändert. Übernimm danach die Änderungen in WordPress (oder ersetze den alten Beitrag) – die Änderungsliste steht im Reiter „Prüfung“ bei den Recherchenotizen.
        </div>
      )}
      {data.status !== "DRAFT_READY" && (
        <div className="card stack">
          <Stepper steps={steps} current={stepIndex} failed={data.status === "FAILED"} />
          {isBusy(data.status) && <span className="muted">{data.source === "own" ? "Die KI ergänzt die Angaben für Suchmaschinen – das dauert nur kurz. Die Seite aktualisiert sich selbst." : "Die KI recherchiert und schreibt – das kann einige Minuten dauern. Die Seite aktualisiert sich selbst."}</span>}
        </div>
      )}
      {data.status === "FAILED" && (
        <div className="card stack" style={{ marginTop: 16 }}>
          <p className="error"><Icon name="alert" /> {data.error}</p>
          <div><button onClick={async () => { await api.post(`/api/posts/${id}/regenerate`); void reload(); }}><Icon name="refresh" size={16} /> Erneut versuchen</button></div>
        </div>
      )}

      {data.status === "DRAFT_READY" && (
        <>
          <div className="tabbar" role="tablist" aria-label="Bereiche des Beitrags">
            <button role="tab" aria-selected={activeTab === "check"} className={`tab${activeTab === "check" ? " active" : ""}`} onClick={() => setTab("check")}>
              <Icon name={factTone === "success" && data.unverifiedClaims.length === 0 ? "shield" : "alert"} size={15} /> Prüfung
              <span className={`tab-badge tab-${factTone === "success" && data.unverifiedClaims.length === 0 ? "success" : "warn"}`}>{data.unverifiedClaims.length > 0 ? `${data.unverifiedClaims.length} prüfen` : factTone === "success" ? "ok" : "offen"}</span>
            </button>
            <button role="tab" aria-selected={activeTab === "text"} className={`tab${activeTab === "text" ? " active" : ""}`} onClick={() => setTab("text")}>
              <Icon name="pen" size={15} /> Text
              {dirty && <span className="tab-badge tab-warn">ungespeichert</span>}
            </button>
            <button role="tab" aria-selected={activeTab === "seo"} className={`tab${activeTab === "seo" ? " active" : ""}`} onClick={() => setTab("seo")}>
              <Icon name="search" size={15} /> SEO
              {data.seoChecks.length > 0 && <span className={`tab-badge tab-${seoOk === data.seoChecks.length ? "success" : "warn"}`}>{seoOk}/{data.seoChecks.length}</span>}
            </button>
            <button role="tab" aria-selected={activeTab === "image"} className={`tab${activeTab === "image" ? " active" : ""}`} onClick={() => setTab("image")}>
              <Icon name="image" size={15} /> Bild
              <span className={`tab-badge tab-${data.image?.hasFile ? "success" : "neutral"}`}>{data.image?.hasFile ? "ok" : "fehlt"}</span>
            </button>
            <button role="tab" aria-selected={activeTab === "wp"} className={`tab${activeTab === "wp" ? " active" : ""}`} onClick={() => setTab("wp")}>
              <Icon name="send" size={15} /> WordPress
              <span className={`tab-badge tab-${data.wpPostId ? "success" : "neutral"}`}>{data.wpPostId ? "gesendet" : "offen"}</span>
            </button>
          </div>

          <div className="stack-lg">
            <div role="tabpanel" hidden={activeTab !== "check"} className="stack-lg">
              <div id="sec-check" className="card-section">
                {data.factCheck ? (
                  <FactCheckPanel check={data.factCheck} claims={data.unverifiedClaims} />
                ) : (
                  data.unverifiedClaims.length > 0 && (
                    <div className="card warn">
                      <div className="card-title"><Icon name="alert" /> Bitte vor Veröffentlichung prüfen – nicht belegt</div>
                      <ul>{data.unverifiedClaims.map((c, i) => <li key={i}>{c}</li>)}</ul>
                    </div>
                  )
                )}
              </div>
              {data.sources.length > 0 && (
                <div className="card">
                  <div className="card-title"><Icon name="external" /> Quellen</div>
                  <ul>{data.sources.map((s, i) => <li key={i}><a href={s.url} target="_blank" rel="noreferrer noopener">{s.title || s.url}</a><div className="muted">{s.note}</div></li>)}</ul>
                </div>
              )}
              {data.researchNotes && <details className="card"><summary>Recherchenotizen der KI{data.revisionOf ? " und Änderungsliste" : ""}</summary><pre>{data.researchNotes}</pre></details>}
            </div>

            <div role="tabpanel" hidden={activeTab !== "text"} className="stack-lg">
              <RefinePanel post={data} dirty={dirty} onDone={() => void reload()} />
              <details className="card fold-card">
                <summary>Titel und Angaben für Suchmaschinen <span className="muted" style={{ fontWeight: 400 }}>– Titel, Slug, Fokus-Keyword, Meta-Description, Auszug</span></summary>
                <div className="stack" style={{ marginTop: 10 }}>
                  <label>Titel<input value={form.title} onChange={set("title")} /></label>
                  <TitleSuggestions postId={id} current={form.title} onPick={(title) => { setForm({ ...form, title }); setSaved(false); setDirty(true); }} />
                  <div className="row">
                    <label>Slug<input value={form.slug} onChange={set("slug")} /></label>
                    <label>Fokus-Keyword<input value={form.focusKeyword} onChange={set("focusKeyword")} /></label>
                  </div>
                  <label>Meta-Description <span className="muted">({form.metaDescription.length}/155)</span><textarea rows={2} value={form.metaDescription} onChange={set("metaDescription")} /></label>
                  <label>Auszug<textarea rows={3} value={form.excerpt} onChange={set("excerpt")} /></label>
                </div>
              </details>
              <div className="card stack">
                <div className="card-title"><Icon name="pen" /> Text bearbeiten</div>
                <ContentEditor title={form.title} value={form.contentHtml} onChange={(html) => { setForm((f) => ({ ...f, contentHtml: html })); setSaved(false); setDirty(true); }} />
                <div className="savebar stack" style={{ gap: 6 }}>
                  {saveError && <p className="error">{saveError}</p>}
                  <div className="row">
                    <button
                      onClick={async () => {
                        try {
                          await api.put(`/api/posts/${id}`, form);
                          setSaved(true);
                          setDirty(false);
                          setSaveError(undefined);
                          void reload();
                        } catch (e) {
                          setSaveError(e instanceof Error ? e.message : String(e));
                        }
                      }}
                    >
                      <Icon name="check" size={16} /> Änderungen speichern
                    </button>
                    {saved && <Chip tone="success" icon="check">Gespeichert</Chip>}
                    {dirty && !saved && <Chip tone="warn">Ungespeicherte Änderungen</Chip>}
                    <button className="secondary" onClick={async () => { if (confirm("Neu recherchieren und schreiben? Manuelle Änderungen gehen verloren.")) { await api.post(`/api/posts/${id}/regenerate`); void reload(); } }}><Icon name="refresh" size={16} /> Neu erstellen</button>
                  </div>
                </div>
              </div>
            </div>

            <div role="tabpanel" hidden={activeTab !== "seo"} className="grid">
              <div className="stack">
                {data.seoChecks.length > 0 && (
                  <div id="sec-seo" className="card card-section">
                    <div className="card-title"><Icon name="search" /> SEO-Prüfung <span className="muted" style={{ fontWeight: 500 }}>({seoOk}/{data.seoChecks.length})</span></div>
                    <ul className="seo-list">
                      {data.seoChecks.map((c) => (
                        <li key={c.id}>
                          <span className={c.ok ? "ok" : "error"}>{c.ok ? "✓" : "✗"}</span> <span>{c.label} <span className="muted">– {c.detail}</span></span>
                        </li>
                      ))}
                    </ul>
                    <span className="muted">Gespeicherte Änderungen aus dem Reiter „Text“ fließen in die Prüfung ein.</span>
                  </div>
                )}
                {data.secondaryKeywords.length > 0 && <div className="card"><div className="card-title">Weitere Keywords</div><div>{data.secondaryKeywords.map((k) => <span key={k} className="tag">{k}</span>)}</div></div>}
              </div>
              <div className="stack">
                {data.competition ? <CompetitionPanel c={data.competition} ownWords={(form.contentHtml.replace(/<[^>]+>/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length} /> : <div className="card muted">Für diesen Beitrag gibt es keinen Vergleich mit den Top-Ergebnissen.</div>}
              </div>
            </div>

            <div role="tabpanel" hidden={activeTab !== "image"} id="sec-image" className="card-section"><ImagePanel post={data} onChanged={() => void reload()} /></div>
            <div role="tabpanel" hidden={activeTab !== "wp"} id="sec-wp" className="card-section"><WordPressPanel post={data} dirty={dirty} onDone={() => void reload()} /></div>
          </div>
        </>
      )}
      <UsageNote postId={id} status={data.status} />
      <hr />
      <button className="secondary danger" onClick={async () => { if (confirm("Beitrag löschen?")) { await api.del(`/api/posts/${id}`); window.location.hash = `#/submissions/${data.topic.submissionId}`; } }}><Icon name="trash" size={16} /> Beitrag löschen</button>
    </>
  );
}

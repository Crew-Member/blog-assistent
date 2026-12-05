import { useState } from "react";
import { api, type LearnState, type Site, type StyleSample, type VisibilityReport, type WpTestResult } from "../api";
import { useLoad } from "../hooks";
import { Chip, EmptyState, Icon, PageHeader, Spinner, relTime } from "../ui";

const EMPTY = { name: "", baseUrl: "", language: "de", audience: "", tone: "", styleGuide: "", disclaimer: "", closingHtml: "", closingTargets: "", preferredLinks: "", portfolio: "", gscProperty: "", competitionCheck: true, structureSummary: true, structureFaq: true, imageStyleGuide: "", aiNoticeText: "", labelAiImages: true, wpUsername: "", wpAppPassword: "", clearWpPassword: false };

function StyleSamples({ site, onApply }: { site: Site; onApply: (tone: string, styleGuide: string) => void }) {
  const { data: samples, reload } = useLoad(() => api.get<StyleSample[]>(`/api/sites/${site.id}/style-samples`));
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [count, setCount] = useState(3);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <strong>Beispielbeiträge (Stilvorlage)</strong>
      <span className="muted">Die KI orientiert sich beim Schreiben an Satzbau, Ansprache und Gliederung dieser Beiträge – Inhalte übernimmt sie nicht. Die jeweils drei neuesten werden verwendet.</span>
      {samples?.map((s) => (
        <div key={s.id} className="row spread">
          <span>{s.title} <span className="muted">({s.text.length.toLocaleString("de-DE")} Zeichen)</span></span>
          <button type="button" className="link" onClick={() => run(async () => { await api.del(`/api/style-samples/${s.id}`); await reload(); })}>entfernen</button>
        </div>
      ))}
      <div className="row">
        <label className="narrow">Anzahl<input type="number" min={1} max={10} value={count} onChange={(e) => setCount(Number(e.target.value))} /></label>
        <button type="button" className="secondary" disabled={busy || !site.baseUrl} title={site.baseUrl ? "" : "Adresse der Website fehlt"} onClick={() => run(async () => {
          const r = await api.post<{ imported: number; skipped: number }>(`/api/sites/${site.id}/style-samples/import-wordpress`, { count });
          setMessage(`${r.imported} Beitrag/Beiträge importiert, ${r.skipped} übersprungen.`);
          await reload();
        })}>Neueste Beiträge von der Website importieren</button>
        <button type="button" className="secondary" disabled={busy || !samples?.length} onClick={() => run(async () => {
          const r = await api.post<{ tone: string; styleGuide: string }>(`/api/sites/${site.id}/derive-style`);
          onApply(r.tone, r.styleGuide);
          setMessage("Vorschlag in Tonalität und Leitfaden eingetragen – bitte prüfen und speichern.");
        })}>Stil aus Beispielen ableiten</button>
      </div>
      <details>
        <summary>Beitrag selbst einfügen</summary>
        <div className="stack">
          <label>Titel<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Text<textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="Beitragstext hier einfügen (mindestens 200 Zeichen)" /></label>
          <div><button type="button" className="secondary" disabled={busy || !title.trim() || !text.trim()} onClick={() => run(async () => {
            await api.post(`/api/sites/${site.id}/style-samples`, { title, text });
            setTitle("");
            setText("");
            await reload();
          })}>Als Beispiel speichern</button></div>
        </div>
      </details>
      {message && <span className="muted">{message}</span>}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

function WordPressAccess({
  site,
  form,
  set,
  setForm,
}: {
  site?: Site;
  form: typeof EMPTY;
  set: (key: keyof typeof EMPTY) => (e: { target: { value: string } }) => void;
  setForm: (f: typeof EMPTY) => void;
}) {
  const [result, setResult] = useState<WpTestResult>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  return (
    <div className="stack">
      <strong>WordPress-Anbindung (Entwürfe direkt anlegen)</strong>
      <span className="muted">
        Benutzername und ein <em>Anwendungspasswort</em> aus WordPress (Benutzer → Profil → Anwendungspasswörter). Beiträge werden nur als Entwurf angelegt, nie veröffentlicht. Die Adresse muss mit https:// beginnen.
        Das Passwort wird verschlüsselt gespeichert und nie wieder angezeigt.
      </span>
      <div className="row">
        <label>WordPress-Benutzername<input value={form.wpUsername} onChange={set("wpUsername")} autoComplete="off" /></label>
        <label>
          Anwendungspasswort
          <input
            type="password"
            value={form.wpAppPassword}
            onChange={set("wpAppPassword")}
            autoComplete="new-password"
            placeholder={site?.hasWpPassword && !form.clearWpPassword ? "gespeichert – leer lassen, um es zu behalten" : "xxxx xxxx xxxx xxxx xxxx xxxx"}
          />
        </label>
      </div>
      <div className="row">
        {site && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(undefined);
              setResult(undefined);
              try {
                setResult(await api.post<WpTestResult>(`/api/sites/${site.id}/wordpress/test`));
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Verbindung testen (mit gespeicherten Daten)
          </button>
        )}
        {site?.hasWpPassword && (
          <label className="row" style={{ flexDirection: "row", gap: 6, flex: "0 0 auto" }}>
            <input type="checkbox" style={{ width: "auto" }} checked={form.clearWpPassword} onChange={(e) => setForm({ ...form, clearWpPassword: e.target.checked })} />
            Passwort beim Speichern entfernen
          </label>
        )}
      </div>
      {!site && <span className="muted">Speichere die Website zuerst, danach kannst du die Verbindung testen.</span>}
      {site && <span className="muted">Geänderte Zugangsdaten zuerst speichern, dann testen.</span>}
      {result && (
        <span className={result.canPublish ? "ok" : "error"}>
          ✓ Angemeldet als {result.user}. {result.canPublish ? "Beiträge anlegen: erlaubt." : "Dieser Benutzer darf keine Beiträge anlegen."}{" "}
          {result.rankMath ? "Rank Math erkannt." : "Rank Math nicht erkannt."} {result.categories} Kategorien gefunden.
        </span>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

const VIS_GROUPS = { crawler: "Crawler (Suchmaschinen und KI)", technik: "Technik der Website", beitrag: "Neuester Beitrag" } as const;
const VIS_ICON = { ok: "✓", warn: "!", fail: "✗", info: "i" } as const;

/** Prüft, ob Suchmaschinen und KI-Crawler die Website finden und lesen dürfen (nur öffentliche Seiten, ändert nichts). */
function VisibilityCheckPanel({ siteId }: { siteId: string }) {
  const [report, setReport] = useState<VisibilityReport>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      setReport(await api.post<VisibilityReport>(`/api/sites/${siteId}/visibility`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const counts = report ? { fail: report.checks.filter((c) => c.status === "fail").length, warn: report.checks.filter((c) => c.status === "warn").length } : undefined;
  return (
    <div className="stack">
      <span className="muted">
        Prüft die öffentlichen Seiten der Website: robots.txt (dürfen Google, Bing, ChatGPT-Suche, Claude, Perplexity und KI-Training zugreifen?), Sitemap, „noindex“, Canonical, Artikel-Daten (Schema), Autor und Datum am neuesten Beitrag. Es wird nichts verändert und nichts gekostet.
      </span>
      <div className="row">
        <button type="button" className="secondary" disabled={busy} onClick={() => void run()}>{busy ? <><Spinner /> Prüfe …</> : "Auffindbarkeit jetzt prüfen"}</button>
        {report && counts && <span className={counts.fail ? "error" : counts.warn ? "muted" : "ok"}>{counts.fail} Fehler, {counts.warn} Hinweise</span>}
      </div>
      {error && <span className="error">{error}</span>}
      {report && (Object.keys(VIS_GROUPS) as (keyof typeof VIS_GROUPS)[]).map((group) => {
        const items = report.checks.filter((c) => c.group === group);
        if (items.length === 0) return null;
        return (
          <div key={group} className="stack" style={{ gap: 4 }}>
            <strong>{VIS_GROUPS[group]}{group === "beitrag" && report.samplePost ? `: ${report.samplePost.title}` : ""}</strong>
            {items.map((c) => (
              <div key={c.id} className="row" style={{ alignItems: "flex-start", gap: 8, flexWrap: "nowrap" }}>
                <Chip tone={c.status === "ok" ? "success" : c.status === "fail" ? "danger" : c.status === "warn" ? "warn" : "neutral"}>{VIS_ICON[c.status]}</Chip>
                <span><strong>{c.label}:</strong> {c.message}</span>
              </div>
            ))}
          </div>
        );
      })}
      {report && <span className="muted">Stand: {new Date(report.checkedAt).toLocaleString("de-DE")}. Es werden nur öffentliche Seiten gelesen; hinter Zugangsschutz oder Cloudflare-Prüfungen kann das Ergebnis abweichen.</span>}
    </div>
  );
}

/** Leitet aus deinen Korrekturen an KI-Entwürfen Regelvorschläge für den Stilleitfaden ab. Übernommene Regeln landen im Feld (zum Speichern des Formulars). */
function CorrectionLearning({ site, current, onApply }: { site: Site; current: string; onApply: (styleGuide: string) => void }) {
  const state = useLoad(() => api.get<LearnState>(`/api/sites/${site.id}/learn`));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [includeLearned, setIncludeLearned] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const data = state.data;
  const proposals = data?.proposals ?? [];

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      await action();
      await state.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card stack" style={{ boxShadow: "none" }}>
      <strong>Aus meinen Korrekturen lernen</strong>
      <span className="muted">
        Das Tool vergleicht die KI-Fassung deiner Beiträge mit dem Stand, den du bearbeitet hast (Text, Titel, Meta-Description, Anweisungen an „Mit KI nachschärfen“), und schlägt wiederkehrende Stilregeln vor. Sachliche Änderungen (Aktenzeichen, Fakten) zählen nicht. Nichts wird von selbst geändert: Du wählst Regeln aus, sie werden an den Stilleitfaden angehängt und gelten erst nach „Speichern“. Kosten: eine KI-Anfrage mit dem leichten Modell (wenige Cent).
      </span>
      <div className="row">
        <button
          type="button"
          className="secondary"
          disabled={busy || (!includeLearned && data?.newPosts === 0)}
          onClick={() => void run(async () => { const r = await api.post<LearnState>(`/api/sites/${site.id}/learn/analyze`, { includeLearned }); setPicked(new Set(r.proposals.map((_, i) => i))); })}
        >
          {busy ? <><Spinner /> Werte aus …</> : "Korrekturen auswerten"}
        </button>
        <span className="muted">{data ? (data.newPosts > 0 ? `${data.newPosts} Beitrag${data.newPosts === 1 ? "" : "e"} mit neuen Korrekturen` : "Keine neuen Korrekturen") : ""}</span>
        <label className="row" style={{ flexDirection: "row", gap: 6, flex: "0 0 auto" }}>
          <input type="checkbox" style={{ width: "auto" }} checked={includeLearned} onChange={(e) => setIncludeLearned(e.target.checked)} />
          Auch bereits ausgewertete einbeziehen
        </label>
      </div>
      {error && <span className="error">{error}</span>}
      {message && <span className="ok">{message}</span>}
      {data?.analyzedAt && <span className="muted">Letzte Auswertung {relTime(data.analyzedAt)}{data.info ? ` – ${data.info}` : ""}</span>}
      {proposals.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <strong>Regelvorschläge</strong>
          {proposals.map((p, i) => (
            <label key={i} className="row" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, flexWrap: "nowrap", color: "inherit" }}>
              <input type="checkbox" style={{ width: "auto", marginTop: 4 }} checked={picked.has(i)} onChange={(e) => { const next = new Set(picked); if (e.target.checked) next.add(i); else next.delete(i); setPicked(next); }} />
              <span>
                <strong>{p.rule}</strong> <span className="muted">(in {p.support} Beitr{p.support === 1 ? "ag" : "ägen"})</span>
                {p.example && <span className="muted" style={{ display: "block" }}>Beispiel: {p.example}</span>}
              </span>
            </label>
          ))}
          <div className="row">
            <button
              type="button"
              disabled={busy || picked.size === 0}
              onClick={() =>
                void run(async () => {
                  const lines = proposals.filter((_, i) => picked.has(i)).map((p) => `- ${p.rule}`);
                  const heading = `Gelernte Regeln (aus Korrekturen, ${new Date().toLocaleDateString("de-DE")}):`;
                  onApply(`${current.trimEnd()}${current.trim() ? "\n\n" : ""}${heading}\n${lines.join("\n")}`);
                  await api.post(`/api/sites/${site.id}/learn/dismiss`);
                  setMessage(`${lines.length} Regel${lines.length === 1 ? "" : "n"} an den Stilleitfaden angehängt. Zum Übernehmen unten „Speichern“ klicken.`);
                })
              }
            >
              Ausgewählte in den Stilleitfaden übernehmen
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/sites/${site.id}/learn/dismiss`); })}>Verwerfen</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Einklappbarer Abschnitt im Website-Formular. */
function FormSection({ title, hint, open, children }: { title: string; hint?: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="fold" open={open}>
      <summary><span className="fold-title">{title}</span>{hint && <span className="muted fold-hint">{hint}</span>}</summary>
      <div className="fold-body stack">{children}</div>
    </details>
  );
}

function SiteForm({ initial, onSaved, onCancel }: { initial?: Site; onSaved: () => void; onCancel?: () => void }) {
  const [form, setForm] = useState({ ...EMPTY, ...initial, wpAppPassword: "", clearWpPassword: false });
  const [error, setError] = useState<string>();
  const set = (key: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  return (
    <form
      className="card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          if (initial) await api.put(`/api/sites/${initial.id}`, form);
          else await api.post("/api/sites", form);
          if (!initial) setForm(EMPTY);
          setError(undefined);
          onSaved();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }}
    >
      <FormSection title="Grunddaten" hint="Name, Adresse und Zielgruppe der Website" open>
      <div className="row">
        <label>Name<input value={form.name} onChange={set("name")} required /></label>
        <label>Adresse (URL)<input value={form.baseUrl} onChange={set("baseUrl")} placeholder="https://" /></label>
        <label className="narrow">Sprache<input value={form.language} onChange={set("language")} /></label>
      </div>
      <label>Zielgruppe<textarea rows={2} value={form.audience} onChange={set("audience")} placeholder="z. B. Geschäftsführer und Rechtsabteilungen mittelständischer Unternehmen" /></label>
      </FormSection>
      <FormSection title="Schreibstil und Beitragsaufbau" hint="Tonalität, Stilleitfaden, Kurzfassung, Fragenabschnitt, Wettbewerbsvergleich">
      <label>Tonalität<textarea rows={2} value={form.tone} onChange={set("tone")} placeholder="z. B. sachlich, präzise, Sie-Ansprache, keine Werbesprache" /></label>
      <label>Stilleitfaden / Beispiele<textarea rows={5} value={form.styleGuide} onChange={set("styleGuide")} placeholder="Gewünschte Länge, Gliederung, Besonderheiten – oder Auszüge aus bestehenden Beiträgen als Stilvorlage" /></label>
      <label className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
        <input type="checkbox" style={{ width: "auto" }} checked={form.structureSummary} onChange={(e) => setForm({ ...form, structureSummary: e.target.checked })} />
        <span>Kurzfassung „Das Wichtigste in Kürze“ direkt nach dem Einstieg <span className="muted">– 3 bis 4 knappe Punkte; hilft Lesern und Suchmaschinen</span></span>
      </label>
      <label className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
        <input type="checkbox" style={{ width: "auto" }} checked={form.structureFaq} onChange={(e) => setForm({ ...form, structureFaq: e.target.checked })} />
        <span>Abschnitt „Häufige Fragen“ am Ende <span className="muted">– 3 bis 4 Leserfragen mit kurzen Antworten</span></span>
      </label>
      <label className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
        <input type="checkbox" style={{ width: "auto" }} checked={form.competitionCheck} onChange={(e) => setForm({ ...form, competitionCheck: e.target.checked })} />
        <span>Vor dem Schreiben die Top-Ergebnisse zum Suchbegriff auswerten (Zielumfang, Gliederung) <span className="muted">– kostet eine zusätzliche Websuche je Beitrag</span></span>
      </label>
        {initial && <StyleSamples site={initial} onApply={(tone, styleGuide) => setForm({ ...form, tone, styleGuide })} />}
        {initial && <CorrectionLearning site={initial} current={form.styleGuide} onApply={(styleGuide) => setForm({ ...form, styleGuide })} />}
      </FormSection>
      <FormSection title="Schlussabsatz, Links und Disclaimer" hint="Fester Schlussabsatz, Zielseiten je Kategorie, Wunschlinks, Rechtshinweis">
      <label>Fester Schlussabsatz <span className="muted">(optional, HTML erlaubt: &lt;a&gt;, &lt;strong&gt;, &lt;em&gt;)</span>
        <textarea rows={3} value={form.closingHtml} onChange={set("closingHtml")} placeholder='z. B. <p>Haben Sie Fragen zum Datenschutz in Ihrem Unternehmen? <a href="https://…/kontakt/">Sprechen Sie uns an.</a></p>' />
      </label>
      <label>Zielseiten je Hauptkategorie für den Schlussabsatz <span className="muted">(optional – eine Zeile je Kategorie: „Kategorie | Adresse | Linktext“. Im Schlussabsatz stehen dafür die Platzhalter {"{{url}}"} und {"{{bereich}}"}. Die Zeile „Standard“ gilt, wenn keine Kategorie passt)</span>
        <textarea rows={5} value={form.closingTargets} onChange={set("closingTargets")} placeholder={"Standard | https://…/blog/ | Aktuelle Beiträge aus unserem Blog\nArbeitsrecht | https://…/arbeitsrecht/ | Mehr zum Arbeitsrecht"} />
      </label>
      <label>Bevorzugte interne Links <span className="muted">(optional, eine Zeile je Seite: „Titel | Adresse“ – die KI verlinkt sie, wo es passt)</span>
        <textarea rows={3} value={form.preferredLinks} onChange={set("preferredLinks")} placeholder={"Datenschutzberatung | https://…/leistungen/datenschutz/\nKontakt | https://…/kontakt/"} />
      </label>
      <label>Disclaimer (wird unter jeden Beitrag gesetzt)<textarea rows={3} value={form.disclaimer} onChange={set("disclaimer")} /></label>
      </FormSection>
      <FormSection title="Bilder" hint="Bildstil und Kennzeichnung KI-generierter Bilder">
      <label>Bildstil für Beitragsbilder <span className="muted">(optional – gilt für jeden KI-Bildvorschlag dieser Website: Stil, Farben, Motivwelt, Perspektive, was vermieden werden soll)</span>
        <textarea rows={5} value={form.imageStyleGuide} onChange={set("imageStyleGuide")} placeholder={"z. B. Dokumentarischer Foto-Stil, natürliches Licht, Büro- und Werkstattumgebungen kleiner Unternehmen. Farbwelt: ruhige Blau- und Grautöne mit einem warmen Akzent. Meist Nahaufnahmen von Händen, Geräten und Dokumenten, Personen eher von hinten oder seitlich. Keine Stockfoto-Klischees (Handschlag, Schloss im Vordergrund)."} />
      </label>
      <label className="row" style={{ flexDirection: "row", gap: 8, flex: "0 0 auto", color: "inherit" }}>
        <input type="checkbox" style={{ width: "auto" }} checked={form.labelAiImages} onChange={(e) => setForm({ ...form, labelAiImages: e.target.checked })} />
        KI-generierte Beitragsbilder kennzeichnen: Bildunterschrift („Bild: KI-generiert“), Vermerk in der Bilddatei und sichtbarer Hinweis im Beitrag
      </label>
      {form.labelAiImages && (
        <label>Wortlaut des sichtbaren Hinweises im Beitrag <span className="muted">(erscheint nur bei KI-generiertem Beitragsbild; leer = Standard)</span>
          <input value={form.aiNoticeText} onChange={set("aiNoticeText")} placeholder="Beitragsbild: KI-generiert." />
        </label>
      )}
      </FormSection>
      <FormSection title="Themen und Suchdaten" hint="Themenportfolio für den Themen-Scout, Search Console">
      <label>Themenportfolio <span className="muted">(optional – Rechtsgebiete und Schwerpunkte, eine Zeile je Thema. Der Themen-Scout liest zusätzlich die Kategorien der Website selbst aus)</span>
        <textarea rows={4} value={form.portfolio} onChange={set("portfolio")} placeholder={"Datenschutzrecht (DSGVO, Beschäftigtendatenschutz, Bußgelder)\nKI-Recht (KI-Verordnung, Haftung)\nArbeitsrecht mit Datenschutzbezug"} />
      </label>
      <label>Search-Console-Property <span className="muted">(optional – genau so wie in der Search Console links oben, z. B. https://kirmse.eu/ oder sc-domain:kirmse.eu; der Themen-Scout nutzt damit die echten Suchanfragen der Website)</span>
        <input value={form.gscProperty} onChange={set("gscProperty")} placeholder="https://kirmse.eu/" />
      </label>
      </FormSection>
      {initial && initial.baseUrl && (
        <FormSection title="Auffindbarkeit" hint="Prüfung für Suchmaschinen und KI-Crawler (robots.txt, Sitemap, Schema, Autor)">
          <VisibilityCheckPanel siteId={initial.id} />
        </FormSection>
      )}
      <FormSection title="WordPress-Zugang" hint="Benutzername und Anwendungspasswort">
        <WordPressAccess site={initial} form={form} set={set} setForm={setForm} />
      </FormSection>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button type="submit">{initial ? "Speichern" : "Website anlegen"}</button>
        {onCancel && <button type="button" className="secondary" onClick={onCancel}>Abbrechen</button>}
      </div>
    </form>
  );
}

export function SitesPage() {
  const { data: sites, error, reload } = useLoad(() => api.get<Site[]>("/api/sites"));
  const [editing, setEditing] = useState<string>();

  return (
    <>
      <PageHeader title="Websites" subtitle="Für jede Website hinterlegst du Zielgruppe, Ton, Stilvorlagen und den WordPress-Zugang." />
      {error && <p className="error">{error}</p>}
      {sites?.length === 0 && <EmptyState icon="globe" title="Noch keine Website">Lege unten deine erste Website an.</EmptyState>}
      <div className="stack-lg">
        {sites?.map((site) =>
          editing === site.id ? (
            <SiteForm key={site.id} initial={site} onCancel={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); void reload(); }} />
          ) : (
            <div key={site.id} className="card">
              <div className="row spread" style={{ alignItems: "flex-start" }}>
                <div className="stack" style={{ gap: 6 }}>
                  <div className="card-title"><Icon name="globe" /> {site.name}</div>
                  {site.baseUrl && <a className="muted" href={site.baseUrl} target="_blank" rel="noreferrer noopener">{site.baseUrl}</a>}
                  <div className="muted">{site.audience || "Keine Zielgruppe hinterlegt"}</div>
                  <div className="chips">
                    {site.hasWpPassword && site.wpUsername ? <Chip tone="success" icon="check">WordPress verbunden ({site.wpUsername})</Chip> : <Chip tone="neutral" icon="alert">WordPress nicht eingerichtet</Chip>}
                    <Chip tone={site.disclaimer ? "success" : "warn"} icon={site.disclaimer ? "check" : "alert"}>{site.disclaimer ? "Disclaimer hinterlegt" : "Kein Disclaimer"}</Chip>
                    {site.closingHtml && <Chip tone="info" icon="check">Schlussabsatz</Chip>}
                    {site.preferredLinks.trim() && <Chip tone="info" icon="check">Wunschlinks</Chip>}
                    {site.labelAiImages && <Chip tone="info" icon="image">KI-Bilder werden gekennzeichnet</Chip>}
                  </div>
                </div>
                <div className="row">
                  <button className="secondary" onClick={() => setEditing(site.id)}><Icon name="pen" size={16} /> Bearbeiten</button>
                  <button
                    className="secondary danger"
                    onClick={async () => {
                      if (confirm(`„${site.name}“ samt allen Uploads und Beiträgen löschen?`)) {
                        await api.del(`/api/sites/${site.id}`);
                        void reload();
                      }
                    }}
                  >
                    <Icon name="trash" size={16} /> Löschen
                  </button>
                </div>
              </div>
            </div>
          ),
        )}
      </div>
      <h2>Neue Website</h2>
      <SiteForm onSaved={() => void reload()} />
    </>
  );
}

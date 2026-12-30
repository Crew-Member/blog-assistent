import { markChanged, mergeChecked, outlineOf, planCheckScope } from "./lib/checkscope.js";
import { autoLinkNorms } from "./lib/norms.js";
import { Prisma, type PrismaClient } from "@prisma/client";
import { explainAiError } from "./ai/errors.js";
import { demandPeriods, formatQuestionQueries, questionQueries, summarizePageDemand, type GscRow, type SearchConsole } from "./lib/gsc.js";
import { siteClosing } from "./lib/closing.js";
import type { RevisionInput, AiDocument, AiService, CompetitionGuidance, DraftResult, FactCheckResult, ResearchResult, SiteProfile, TopicProposal } from "./ai/types.js";
import { escapeHtml, sanitizePostHtml, applyLinkPolicy, urlKey } from "./lib/html.js";
import { fetchSitePosts } from "./lib/wordpress.js";
import { parsePreferredLinks } from "./lib/links.js";
import { fetchLinkedSources, fetchPrimarySources, urlsIn } from "./lib/sources.js";
import { autoLinkRulings } from "./lib/rulings.js";
import { recordUsage, withUsageContext } from "./lib/usage.js";
import { clampWords, fetchCompetitorPages, median, pickCompetitorUrls } from "./lib/competition.js";
import { checkReferences, type ReferenceCheck } from "./lib/references.js";
import { slugWithKeyword } from "./lib/slug.js";
import { keywordStats } from "./lib/seo.js";
import { stripHtml } from "./lib/extract.js";
import type { ImageProvider } from "./image/provider.js";
import { markAsAiGenerated } from "./lib/png.js";
import type { FileStorage } from "./lib/storage.js";

export interface PipelineDeps {
  prisma: PrismaClient;
  ai: AiService;
  storage: FileStorage;
  /** Optional: ohne Anbieter gibt es nur Prompts, Stockfoto-Suche und Upload. */
  images?: ImageProvider;
  /** Fuer Tests austauschbar (Abruf vorhandener Beitraege fuer interne Links). */
  fetcher?: typeof fetch;
  /** Kosten je erzeugtem Bild (USD) fuer die Kostenuebersicht. */
  imageCostUsd?: number;
  /** Google Search Console (Nachfragedaten fuer den Themen-Scout); ohne Schluessel nicht vorhanden. */
  searchConsole?: SearchConsole;
}

function profileOf(site: { name: string; language: string; audience: string; tone: string; styleGuide: string }): SiteProfile {
  return { name: site.name, language: site.language, audience: site.audience, tone: site.tone, styleGuide: site.styleGuide };
}

function errorMessage(error: unknown): string {
  return explainAiError(error).slice(0, 1200);
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

async function loadAiDocuments({ prisma, storage }: PipelineDeps, submissionId: string): Promise<AiDocument[]> {
  const docs = await prisma.document.findMany({ where: { submissionId }, orderBy: { createdAt: "asc" } });
  const result: AiDocument[] = [];
  for (const doc of docs) {
    if (doc.extractedText !== null) {
      result.push({ filename: doc.filename, kind: "text", mimeType: doc.mimeType, text: doc.extractedText });
    } else {
      const data = await storage.load(doc.storageKey);
      const kind = doc.mimeType === "application/pdf" ? "pdf" : "image";
      result.push({ filename: doc.filename, kind, mimeType: doc.mimeType, base64: data.toString("base64") });
    }
  }
  return result;
}

/** Schritt 1: Unterlagen lesen und Themen vorschlagen. */
export function analyzeSubmission(deps: PipelineDeps, submissionId: string): Promise<void> {
  return withUsageContext({ submissionId }, () => analyzeSubmissionRun(deps, submissionId));
}

/**
 * Ruft Links aus dem Hinweis der Auftraggebers ab (z. B. das Original-Urteil) und legt sie als Unterlagen an.
 * Gibt je nicht abrufbarem Link eine Meldung zurueck; schon abgerufene Links werden nicht erneut geladen.
 */
async function fetchNoteLinks(deps: PipelineDeps, submissionId: string, note: string): Promise<string[]> {
  const { prisma, storage } = deps;
  const urls = urlsIn(note);
  if (urls.length === 0) return [];
  const existing = new Set((await prisma.document.findMany({ where: { submissionId }, select: { filename: true } })).map((d) => d.filename));
  const todo = urls.filter((u) => !existing.has(`Link: ${u}`.slice(0, 255)));
  const failures: string[] = [];
  const results = await fetchLinkedSources(todo, deps.fetcher as never);
  for (const r of results) {
    const doc = r.document;
    if (!r.ok || !doc) {
      failures.push(`${r.url}: ${r.reason ?? "nicht abrufbar"}`);
      continue;
    }
    const data = doc.kind === "pdf" ? Buffer.from(doc.base64 ?? "", "base64") : Buffer.from(doc.text ?? "", "utf8");
    await prisma.document.create({
      data: {
        submissionId,
        filename: doc.filename.slice(0, 255),
        mimeType: doc.kind === "pdf" ? "application/pdf" : "text/plain",
        sizeBytes: data.length,
        storageKey: await storage.save(data),
        extractedText: doc.kind === "text" ? (doc.text ?? "") : null,
      },
    });
  }
  return failures;
}

async function analyzeSubmissionRun(deps: PipelineDeps, submissionId: string): Promise<void> {
  const { prisma, ai } = deps;
  try {
    const submission = await prisma.submission.findUniqueOrThrow({ where: { id: submissionId }, include: { site: true } });
    const failures = await fetchNoteLinks(deps, submissionId, submission.note);
    const documents = await loadAiDocuments(deps, submissionId);
    if (documents.length === 0) {
      throw new Error(failures.length ? `Der Link konnte nicht abgerufen werden (${failures.join("; ")}). Bitte das Dokument (z. B. das Urteil als PDF) hochladen.` : "Es liegen keine Unterlagen vor.");
    }
    const warning = failures.length
      ? `Nicht abrufbar: ${failures.join("; ")}. Der Beitrag stützt sich dann nur auf die übrigen Unterlagen. Lade das Original (z. B. das Urteil als PDF) hoch, damit sich der Beitrag am Wortlaut orientiert.`
      : null;
    const note = warning ? `${submission.note}\n\n[Systemhinweis: ${warning}]` : submission.note;

    const topics = await ai.analyze({ site: profileOf(submission.site), note, documents });

    await prisma.$transaction([
      prisma.topic.deleteMany({ where: { submissionId } }),
      prisma.topic.createMany({
        data: topics.map((t) => ({
          submissionId,
          title: t.title,
          angle: t.angle,
          summary: t.summary,
          keyFacts: t.keyFacts,
          keywords: t.keywords,
        })),
      }),
      prisma.submission.update({ where: { id: submissionId }, data: { status: "ANALYZED", error: warning } }),
    ]);
  } catch (error) {
    await prisma.submission.update({ where: { id: submissionId }, data: { status: "FAILED", error: errorMessage(error) } });
  }
}

export function assemblePostHtml(contentHtml: string, disclaimer: string, closingHtml = "", now = new Date(), originalDate?: string): string {
  const closing = sanitizePostHtml(closingHtml);
  const main = sanitizePostHtml(autoLinkNorms(sanitizePostHtml(contentHtml)));
  const body = closing ? `${main}\n${closing}` : main;
  const stand = now.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" });
  // Bei Ueberarbeitungen: Datum der Erstveroeffentlichung mit nennen ("Stand:" bleibt der Anfang der Zeile).
  const original = originalDate && /^\d{4}-\d{2}-\d{2}/.test(originalDate) ? `${originalDate.slice(8, 10)}.${originalDate.slice(5, 7)}.${originalDate.slice(0, 4)}` : "";
  const standText = original ? `Stand: ${stand} (aktualisiert). Ursprünglich veröffentlicht am ${original}.` : `Stand: ${stand}.`;
  // Der Disclaimer darf Links und einfache Hervorhebungen enthalten (a, strong, em); ohne Tags bleibt er reiner, maskierter Text.
  const note = disclaimer.trim();
  const noteHtml = /<\/?[a-z][^>]*>/i.test(note) ? sanitizePostHtml(`<p>${note}</p>`).replace(/^<p>/, "").replace(/<\/p>\s*$/, "") : escapeHtml(note);
  const footer = `<p><em>${[escapeHtml(standText), noteHtml].filter(Boolean).join(" ")}</em></p>`;
  return `${body}\n${footer}`;
}

/** Mindestdichte, unter der der Text automatisch mit dem Fokus-Keyword nachgebessert wird, und Zieldichte. */
export const KEYWORD_MIN_DENSITY = 0.9;
export const KEYWORD_TARGET_DENSITY = 1.25;

const hrefsOf = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => (m[1] ?? "").replace(/&amp;/g, "&")).sort();

/**
 * Sprachmodelle setzen das Fokus-Keyword meist zu selten ein. Liegt die Dichte unter 0,9 %, bittet dieser Schritt das Modell, es auf etwa
 * 1,25 % zu erhoehen, ohne neue Aussagen. Das Ergebnis wird nur uebernommen, wenn Links, Ueberschriften und Umfang im Wesentlichen gleich
 * bleiben und die Dichte tatsaechlich gestiegen ist; sonst bleibt der urspruengliche Text. Wirft nie.
 */
export async function ensureKeywordDensity(
  ai: AiService,
  input: { site: SiteProfile; title: string; focusKeyword: string; contentHtml: string },
): Promise<{ contentHtml: string; changed: boolean }> {
  const keyword = input.focusKeyword.trim();
  const before = keywordStats(stripHtml(input.contentHtml), keyword);
  if (!keyword || before.words < 300 || before.density >= KEYWORD_MIN_DENSITY) return { contentHtml: input.contentHtml, changed: false };
  const target = Math.ceil((before.words * KEYWORD_TARGET_DENSITY) / 100);
  try {
    const refined = await ai.refine({
      site: input.site,
      title: input.title,
      focusKeyword: keyword,
      contentHtml: input.contentHtml,
      instruction: [
        `Das Fokus-Keyword „${keyword}“ kommt nur ${before.count}-mal wörtlich vor (${before.density.toFixed(1).replace(".", ",")} % bei ${before.words} Wörtern). Erhöhe die Dichte auf etwa 1,25 %, also auf rund ${target} wörtliche Vorkommen (etwa ${Math.max(1, target - before.count)} zusätzliche).`,
        `Setze „${keyword}“ in genau dieser Schreibweise (gleiche Beugung) an passenden Stellen ein: im Einstieg, in höchstens jeder zweiten Zwischenüberschrift, in Absätzen und Listenpunkten. Ersetze dafür bevorzugt Umschreibungen und Pronomen („das Urteil“, „diese Pflicht“, „die Regelung“) durch das Keyword oder passe Sätze leicht an.`,
        "Es entstehen keine neuen Aussagen, Fakten oder Zahlen, keine Wiederholung im selben Satz, kein erkennbares Keyword-Stopfen. Alle Links, Fundstellen und Überschriften bleiben ansonsten unverändert.",
      ].join(" "),
    });
    const after = keywordStats(stripHtml(refined.contentHtml), keyword);
    const sameLinks = JSON.stringify(hrefsOf(refined.contentHtml)) === JSON.stringify(hrefsOf(input.contentHtml));
    const sameHeadings = (refined.contentHtml.match(/<h2[\s>]/g) ?? []).length === (input.contentHtml.match(/<h2[\s>]/g) ?? []).length;
    const sizeOk = after.words >= before.words * 0.9 && after.words <= before.words * 1.15;
    if (sameLinks && sameHeadings && sizeOk && after.count > before.count && after.density <= 2.5) return { contentHtml: refined.contentHtml, changed: true };
  } catch {
    /* ohne Nachbesserung weiter */
  }
  return { contentHtml: input.contentHtml, changed: false };
}

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

export type FactCheckStatus = "passed" | "revised" | "needs_review" | "skipped";

export interface StoredFactCheck {
  status: FactCheckStatus;
  summary: string;
  issues: FactCheckResult["issues"];
  references: Pick<ReferenceCheck, "kind" | "text" | "found">[];
  /** Frei zugaengliche Primaerquellen (Gerichte, Gesetze, Behoerden), die fuer die Pruefung abgerufen wurden. */
  sourcesChecked?: { url: string; ok: boolean; reason?: string }[];
  /** Gesetzt, wenn nur die geaenderten Abschnitte einer Ueberarbeitung geprueft wurden. */
  scope?: { mode: "changed"; changed: number; total: number };
  ranAt: string;
  error?: string;
}

/** Wertet das Ergebnis des Faktenchecks aus und ergaenzt die deterministische Fundstellen-Pruefung. */
export function evaluateFactCheck(
  draft: DraftResult,
  check: FactCheckResult,
  evidence: string[],
  now = new Date(),
): { html: string; stored: StoredFactCheck; unverified: string[] } {
  const html = sanitizePostHtml(check.revisedHtml);
  const references = checkReferences(html, evidence);
  const missing = references.filter((r) => !r.found);
  const flagged = check.issues.filter((i) => i.action === "flagged");
  const shrunk = html.length < sanitizePostHtml(draft.contentHtml).length * 0.4;

  let status: FactCheckStatus = "passed";
  if (check.issues.length > 0) status = "revised";
  if (flagged.length > 0 || missing.length > 0 || shrunk) status = "needs_review";

  const unverified = [
    ...flagged.map((i) => i.claim),
    ...missing.map((r) => `${r.text} – in Recherche und Unterlagen nicht wiederzufinden, bitte prüfen`),
    ...(shrunk ? ["Der Faktencheck hat den Text stark gekürzt – bitte Inhalt auf Vollständigkeit prüfen"] : []),
  ];
  return {
    html,
    unverified,
    stored: {
      status,
      summary: check.summary,
      issues: check.issues,
      references: references.map(({ kind, text, found }) => ({ kind, text, found })),
      ranAt: now.toISOString(),
    },
  };
}

/** Adressen des Originalbeitrags einer Ueberarbeitung (Permalink und ?p=ID), auf die nicht verlinkt werden darf. */
export function selfUrls(baseUrl: string, rev: { url?: string; wpPostId?: number } | null | undefined): string[] {
  if (!rev) return [];
  const urls = rev.url ? [rev.url] : [];
  try {
    if (rev.wpPostId) urls.push(`${new URL(baseUrl).origin}/?p=${rev.wpPostId}`);
  } catch {
    /* keine gueltige Basisadresse */
  }
  return urls;
}

function hostOfUrl(url: string): string[] {
  try {
    return [new URL(url).hostname.toLowerCase().replace(/^www\./, "")];
  } catch {
    return [];
  }
}

export interface StoredCompetition {
  keyword: string;
  intent: string;
  pages: { url: string; title: string; words: number }[];
  failed: { url: string; reason: string }[];
  medianWords: number;
  recommended: { min: number; max: number };
  rationale: string;
  missingTopics: string[];
  structureHints: string[];
  ranAt: string;
}

/** Vergleich mit den Top-Ergebnissen zum Suchbegriff. Liefert nichts, wenn zu wenige vergleichbare Seiten gefunden werden. */
async function runCompetition(deps: PipelineDeps, site: SiteProfile, topic: TopicProposal, baseUrl: string): Promise<{ guidance: CompetitionGuidance; stored: StoredCompetition } | undefined> {
  const keyword = (topic.keywords[0] ?? "").trim() || topic.title;
  const found = await deps.ai.findCompetitors({ site, keyword });
  const urls = pickCompetitorUrls(found.results, baseUrl);
  if (urls.length < 2) return undefined;
  const fetched = await fetchCompetitorPages(urls, deps.fetcher as never);
  const pages = fetched.flatMap((p) => (p.ok ? [p] : []));
  if (pages.length < 2) return undefined;
  const insights = await deps.ai.analyzeCompetition({ site, keyword, topic, notes: found.notes, pages });
  const min = clampWords(insights.recommendedMinWords);
  const max = Math.max(clampWords(insights.recommendedMaxWords), min + 100);
  const missingTopics = insights.missingTopics.slice(0, 8);
  const structureHints = insights.structureHints.slice(0, 5);
  return {
    guidance: { keyword, intent: insights.intent, recommendedMinWords: min, recommendedMaxWords: max, missingTopics, structureHints },
    stored: {
      keyword,
      intent: insights.intent,
      pages: pages.map((p) => ({ url: p.url, title: p.title, words: p.words })),
      failed: fetched.flatMap((p) => (p.ok ? [] : [{ url: p.url, reason: p.reason }])),
      medianWords: median(pages.map((p) => p.words)),
      recommended: { min, max },
      rationale: insights.rationale,
      missingTopics,
      structureHints,
      ranAt: new Date().toISOString(),
    },
  };
}

/** Schritt 2-4: Recherche, Entwurf und Faktencheck fuer ein ausgewaehltes Thema. */
/** Eigener Text des Nutzers: Der Text bleibt wie geschrieben; die KI ergaenzt nur Titel, Beschreibung, Fokus-Keyword, Slug und Auszug. System-Zusaetze (Schlussabsatz, Stand, Disclaimer) wie bei jedem Beitrag. */
async function finalizeOwnPost(deps: PipelineDeps, post: Prisma.PostGetPayload<{ include: { site: true; topic: true } }>): Promise<void> {
  const { prisma, ai } = deps;
  const doc = await prisma.document.findFirst({ where: { submissionId: post.topic.submissionId }, orderBy: { createdAt: "asc" } });
  if (!doc || !doc.extractedText) throw new Error("Der eigene Text liegt nicht mehr vor.");
  const html = sanitizePostHtml(doc.extractedText);
  await prisma.post.update({ where: { id: post.id }, data: { status: "DRAFTING", error: null } });
  const keywords = asStringArray(post.topic.keywords);
  const seo = await ai.seoForText({ site: profileOf(post.site), title: post.topic.title, text: stripHtml(html), ...(keywords[0] ? { focusKeywordHint: keywords[0] } : {}) });
  const keyword = seo.focusKeyword.trim();
  const note = "Eigener Text: Der Text wurde unverändert übernommen. Die KI hat nur Titel, Beschreibung, Fokus-Keyword, Slug und Auszug ergänzt; es fand kein Faktencheck statt.";
  await prisma.post.update({
    where: { id: post.id },
    data: {
      status: "DRAFT_READY",
      error: null,
      title: clip(seo.title, 120),
      slug: slugWithKeyword(seo.slug || seo.title, keyword, 50),
      metaDescription: clip(seo.metaDescription, 160),
      focusKeyword: keyword,
      secondaryKeywords: seo.secondaryKeywords,
      excerpt: seo.excerpt.trim(),
      contentHtml: assemblePostHtml(html, post.site.disclaimer, siteClosing(post.site), new Date()),
      sources: [],
      unverifiedClaims: [],
      researchNotes: `${note}${seo.hints.length ? `\n\nHinweise zur Auffindbarkeit (am Text selbst nichts geändert):\n${seo.hints.map((h) => `- ${h}`).join("\n")}` : ""}`,
      factCheck: { status: "skipped", summary: "Eigener Text des Autors: nicht von der KI geschrieben und nicht inhaltlich geprüft. Prüfe Fakten und Fundstellen selbst.", issues: [], references: [], ranAt: new Date().toISOString() } as unknown as Prisma.InputJsonValue,
      competition: Prisma.DbNull,
      originalFields: Prisma.DbNull,
      refineLog: [],
      learnedAt: null,
    },
  });
}

export function generatePost(deps: PipelineDeps, postId: string): Promise<void> {
  return withUsageContext({ postId }, () => generatePostRun(deps, postId));
}

async function generatePostRun(deps: PipelineDeps, postId: string): Promise<void> {
  const { prisma, ai } = deps;
  try {
    const post = await prisma.post.findUniqueOrThrow({
      where: { id: postId },
      include: { site: { include: { styleSamples: { orderBy: { createdAt: "desc" }, take: 3 } } }, topic: true },
    });
    if (post.source === "own") return finalizeOwnPost(deps, post);
    const site = profileOf(post.site);
    const topic: TopicProposal = {
      title: post.topic.title,
      angle: post.topic.angle,
      summary: post.topic.summary,
      keyFacts: asStringArray(post.topic.keyFacts),
      keywords: asStringArray(post.topic.keywords),
    };

    const research: ResearchResult = await ai.research({ site, topic, narrow: Boolean(post.revisionSource) });
    await prisma.post.update({ where: { id: postId }, data: { status: "DRAFTING", researchNotes: research.notes, factCheck: Prisma.DbNull, competition: Prisma.DbNull, originalFields: Prisma.DbNull, refineLog: [], learnedAt: null } });

    const styleSamples = post.site.styleSamples.map((s) => ({ title: s.title, text: s.text }));
    const rev = post.revisionSource as { wpPostId?: number; title?: string; url?: string; html?: string; instructions?: string; publishedAt?: string } | null;
    const revision: RevisionInput | undefined = rev ? { title: rev.title ?? "", url: rev.url ?? "", html: sanitizePostHtml(rev.html ?? ""), instructions: rev.instructions ?? "" } : undefined;
    // Suchdaten zur Seite aus der Search Console (optional; Fehler stoppen die Ueberarbeitung nie).
    if (revision && rev && revision.url && post.site.gscProperty && deps.searchConsole?.configured()) {
      try {
        const sc = deps.searchConsole;
        const periods = demandPeriods();
        const [pageNow, pageBefore, siteNow] = await Promise.all([
          sc.queries(post.site.gscProperty, ...periods.current, { page: revision.url }),
          sc.queries(post.site.gscProperty, ...periods.previous, { page: revision.url }),
          sc.queries(post.site.gscProperty, ...periods.current),
        ]);
        const summary = summarizePageDemand(pageNow, pageBefore, siteNow, revision.title);
        if (summary.text) {
          revision.searchData = summary.text;
          await prisma.post.update({ where: { id: postId }, data: { revisionSource: { ...rev, searchQueries: summary.count } as unknown as Prisma.InputJsonValue } });
        }
      } catch {
        /* ohne Suchdaten weiter */
      }
    }
    // Interne Links: vorhandene Beitraege der Website (best effort - ohne Liste gibt es einfach keine internen Links).
    let relatedPosts: { title: string; url: string; excerpt: string }[] = [];
    if (post.site.baseUrl) {
      try {
        relatedPosts = (await fetchSitePosts(post.site.baseUrl, { count: 30 }, deps.fetcher as never))
          .filter((p) => p.url && !(revision?.url && urlKey(p.url) === urlKey(revision.url)))
          .map((p) => ({ title: p.title, url: p.url, excerpt: p.excerpt }));
      } catch {
        relatedPosts = [];
      }
    }
    // Vom Nutzer hinterlegte Wunschziele (z. B. Leistungsseiten) stehen vorn und gelten ebenfalls als bekannte Seiten.
    const preferred = parsePreferredLinks(post.site.preferredLinks).map((l) => ({ title: `${l.title} (bevorzugt)`, url: l.url, excerpt: "" }));
    relatedPosts = [...preferred, ...relatedPosts.filter((p) => !preferred.some((x) => x.url === p.url))];
    // Optional: Vergleich mit den Top-Ergebnissen (Umfang, Gliederung). Fehler hier stoppen den Beitrag nie.
    let competition: CompetitionGuidance | undefined;
    let competitorHosts: string[] = [];
    // Der Wettbewerbsvergleich lohnt sich bei neuen Beitraegen; bei Ueberarbeitungen sparen wir die zusaetzliche Websuche.
    if (post.site.competitionCheck && !post.revisionSource) {
      const result = await runCompetition(deps, site, topic, post.site.baseUrl).catch(() => undefined);
      if (result) {
        competition = result.guidance;
        competitorHosts = result.stored.pages.flatMap((p) => hostOfUrl(p.url));
        await prisma.post.update({ where: { id: postId }, data: { competition: result.stored as unknown as Prisma.InputJsonValue } });
      }
    }
    // Echte Fragen der Zielgruppe aus der Search Console (optional; Fehler stoppen den Beitrag nie).
    let questionRows: GscRow[] = [];
    if (post.site.gscProperty && deps.searchConsole?.configured()) {
      try {
        const rows = await deps.searchConsole.queries(post.site.gscProperty, ...demandPeriods().current);
        questionRows = questionQueries(rows, [topic.title, ...topic.keywords, revision?.title ?? ""].join(" "));
      } catch {
        questionRows = [];
      }
    }
    const searchQuestions = questionRows.length ? formatQuestionQueries(questionRows) : "";
    const uploaded = await loadAiDocuments(deps, post.topic.submissionId);
    const draft = await ai.draft({ site, topic, research, styleSamples, documents: uploaded, ...(searchQuestions ? { searchQuestions } : {}), relatedPosts, ...(competition ? { competition } : {}), ...(revision ? { revision } : {}), structure: { summary: post.site.structureSummary, faq: post.site.structureFaq } });
    // Bekannte interne Ziele: Liste der Website plus Links, die schon im Originalbeitrag standen.
    const originalLinks = [...(revision?.html ?? "").matchAll(/href="([^"]+)"/g)].map((m) => (m[1] ?? "").replace(/&amp;/g, "&"));
    const internalLinks = [...relatedPosts.map((p) => ({ title: p.title, url: p.url })), ...originalLinks.map((url) => ({ title: "", url }))];
    const knownInternal = internalLinks.map((l) => l.url);
    // Allgemeine Quellen (Infoportale, Presse, Blogs) nur aus der Recherche bzw. dem Originalbeitrag und nie von verglichenen Wettbewerbern.
    const linkOptions = {
      generalAllowed: [...research.sources.map((s) => s.url), ...draft.sources.map((s) => s.url), ...originalLinks],
      blockedHosts: competitorHosts,
      // Der Originalbeitrag wird durch die Ueberarbeitung ersetzt bzw. ergaenzt: nie auf ihn selbst verlinken.
      blockedUrls: selfUrls(post.site.baseUrl, rev),
    };
    // Zitierte Entscheidungen verlinken (bevorzugt auf die Gerichtswebsite), soweit die Recherche eine Quelle dazu gefunden hat.
    const rulingSources = [...research.sources, ...draft.sources.map((s) => ({ url: s.url, title: s.title, note: s.note }))];
    draft.contentHtml = applyLinkPolicy(autoLinkRulings(draft.contentHtml, rulingSources), post.site.baseUrl, knownInternal, linkOptions);
    // Keyword-Dichte pruefen und bei Bedarf nachbessern (vor dem Faktencheck, damit dieser den endgueltigen Text sieht).
    draft.contentHtml = (await ensureKeywordDensity(ai, { site, title: draft.title, focusKeyword: draft.focusKeyword, contentHtml: draft.contentHtml })).contentHtml;
    if (draft.changeSummary.trim()) {
      await prisma.post.update({ where: { id: postId }, data: { researchNotes: `Änderungen gegenüber dem Original:\n${draft.changeSummary.trim()}\n\n${research.notes}` } });
    }
    const draftFields = {
      title: clip(draft.title, 120),
      slug: slugWithKeyword(draft.slug || draft.title, draft.focusKeyword, 50),
      metaDescription: clip(draft.metaDescription, 160),
      focusKeyword: draft.focusKeyword.trim(),
      secondaryKeywords: draft.secondaryKeywords,
      excerpt: draft.excerpt.trim(),
      sources: draft.sources,
    };
    // Entwurf sofort sichern: schlaegt der Faktencheck fehl, geht die Arbeit nicht verloren.
    await prisma.post.update({
      where: { id: postId },
      data: { ...draftFields, ...(searchQuestions ? { researchNotes: `${draft.changeSummary.trim() ? `Änderungen gegenüber dem Original:\n${draft.changeSummary.trim()}\n\n` : ""}${research.notes}\n\nFragen aus der Search Console (für Überschriften und Fragenabschnitt herangezogen):\n${searchQuestions}` } : {}), status: "FACTCHECKING", contentHtml: assemblePostHtml(draft.contentHtml, post.site.disclaimer, siteClosing(post.site), new Date(), rev?.publishedAt), unverifiedClaims: draft.unverifiedClaims },
    });

    // Primaerquellen direkt abrufen: Quellen aus der Recherche und im Entwurf verlinkte amtliche Seiten.
    const hrefs = [...draft.contentHtml.matchAll(/href="([^"]+)"/g)].map((m) => (m[1] ?? "").replace(/&amp;/g, "&"));
    const primary = await fetchPrimarySources([...research.sources.map((s) => s.url), ...draft.sources.map((s) => s.url), ...hrefs], deps.fetcher as never).catch(() => []);
    const primaryDocs = primary.flatMap((p) => (p.document ? [p.document] : []));
    const documents = [...uploaded, ...primaryDocs];
    const sourcesChecked = primary.map((p) => ({ url: p.url, ok: p.ok, ...(p.reason ? { reason: p.reason } : {}) }));
    const evidence = [
      research.notes,
      topic.summary,
      ...topic.keyFacts,
      ...research.sources.map((s) => s.title),
      ...documents.flatMap((d) => (d.text ? [d.text] : [])),
    ];

    try {
      // Ueberarbeitung: Nur neue oder geaenderte Abschnitte pruefen (spart Kosten); die uebrigen stammen unveraendert aus dem veroeffentlichten Beitrag.
      let check: FactCheckResult | undefined;
      let scopeNote: StoredFactCheck["scope"];
      const original = rev?.html ? sanitizePostHtml(rev.html) : "";
      if (original && !(post.revisionSource as { fullCheck?: boolean } | null)?.fullCheck) {
        const plan = planCheckScope(draft.contentHtml, original);
        if (plan.blocks.length >= 4 && plan.share <= 0.6) {
          scopeNote = { mode: "changed", changed: plan.changed.length, total: plan.blocks.length };
          if (plan.changed.length === 0) {
            check = { summary: "Keine inhaltlichen Änderungen gegenüber dem veröffentlichten Beitrag; ein Faktencheck war nicht nötig.", issues: [], revisedHtml: draft.contentHtml };
          } else {
            const scoped = await ai.factCheck({ site, topic, research, draft: { ...draft, contentHtml: markChanged(plan) }, documents, internalLinks, scope: { changedOnly: true, changed: plan.changed.length, total: plan.blocks.length, outline: outlineOf(plan.blocks) } });
            const merged = mergeChecked(plan, scoped.revisedHtml);
            if (merged) check = { ...scoped, revisedHtml: merged };
            else scopeNote = undefined; // Antwort nicht zuordenbar: ganzen Text pruefen
          }
        }
      }
      if (!check) check = await ai.factCheck({ site, topic, research, draft, documents, internalLinks });
      // Unveraenderte Abschnitte stammen aus dem Original: Fundstellen darin gelten durch den veroeffentlichten Beitrag als belegt.
      const { html: checked, stored: base, unverified } = evaluateFactCheck(draft, check, scopeNote ? [...evidence, stripHtml(original)] : evidence);
      const stored: StoredFactCheck = {
        ...base,
        ...(scopeNote ? { scope: scopeNote, summary: `Geprüft wurden nur die ${scopeNote.changed} neuen oder geänderten von ${scopeNote.total} Abschnitten; der Rest ist unverändert aus dem veröffentlichten Beitrag. ${base.summary}` } : {}),
        ...(sourcesChecked.length ? { sourcesChecked } : {}),
      };
      const html = applyLinkPolicy(autoLinkRulings(checked, rulingSources), post.site.baseUrl, knownInternal, linkOptions);
      await prisma.post.update({
        where: { id: postId },
        data: { status: "DRAFT_READY", error: null, contentHtml: assemblePostHtml(html, post.site.disclaimer, siteClosing(post.site), new Date(), rev?.publishedAt), unverifiedClaims: unverified, factCheck: stored as unknown as Prisma.InputJsonValue },
      });
    } catch (error) {
      const stored: StoredFactCheck = { status: "skipped", summary: "Der Faktencheck konnte nicht durchgeführt werden – der Entwurf ist ungeprüft.", issues: [], references: [], ranAt: new Date().toISOString(), error: errorMessage(error) };
      await prisma.post.update({ where: { id: postId }, data: { status: "DRAFT_READY", error: null, factCheck: stored as unknown as Prisma.InputJsonValue } });
    }
    // Stand der KI-Fassung festhalten: Spaeter zeigt der Vergleich mit dem Endstand, was der Nutzer korrigiert hat ("Lernen aus Korrekturen").
    const ready = await prisma.post.findUnique({ where: { id: postId }, select: { title: true, metaDescription: true, excerpt: true, contentHtml: true } });
    if (ready) await prisma.post.update({ where: { id: postId }, data: { originalFields: ready as unknown as Prisma.InputJsonValue } });
  } catch (error) {
    await prisma.post.update({ where: { id: postId }, data: { status: "FAILED", error: errorMessage(error) } });
  }
}

export const AI_LABEL = "Bild: KI-generiert";

/** Bildunterschrift inkl. KI-Kennzeichnung (wenn das Bild KI-generiert ist und die Website es verlangt). */
export function finalCaption(caption: string, aiGenerated: boolean, labelAiImages: boolean): string {
  const base = caption.trim();
  if (!aiGenerated || !labelAiImages || /KI-generiert/i.test(base)) return base;
  return base ? `${base} (${AI_LABEL})` : AI_LABEL;
}

/** Erzeugt das Bild zu einem geplanten Prompt ueber den konfigurierten Anbieter und legt es ab. */
export function generateImage(deps: PipelineDeps, postId: string): Promise<void> {
  return withUsageContext({ postId }, () => generateImageRun(deps, postId));
}

async function generateImageRun({ prisma, storage, images, imageCostUsd }: PipelineDeps, postId: string): Promise<void> {
  try {
    if (!images) throw new Error("Bildgenerierung ist nicht eingerichtet (IMAGE_PROVIDER).");
    const image = await prisma.postImage.findUniqueOrThrow({ where: { postId } });
    if (!image.prompt.trim()) throw new Error("Es gibt keinen Bild-Prompt.");
    const generated = await images.generate({ prompt: image.prompt });
    recordUsage({ step: "image_generate", model: images.name, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, webSearches: 0, fixedCostUsd: imageCostUsd ?? 0 });
    const data = markAsAiGenerated(generated.data, `KI-generiert (${images.name})`);
    const key = await storage.save(data);
    if (image.storageKey) await storage.remove(image.storageKey);
    await prisma.postImage.update({
      where: { postId },
      data: { status: "READY", error: null, origin: "AI", aiGenerated: true, storageKey: key, mimeType: generated.mimeType, wpMediaId: null },
    });
  } catch (error) {
    await prisma.postImage.updateMany({ where: { postId }, data: { status: "FAILED", error: errorMessage(error) } });
  }
}

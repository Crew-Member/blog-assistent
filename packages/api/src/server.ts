import { imageNoticeHtml, withImageNotice } from "./lib/ainotice.js";
import { STEP_LABELS, recordUsage, useUsageContext } from "./lib/usage.js";
import { explainAiError } from "./ai/errors.js";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { existsSync } from "node:fs";
import fastifyCookie from "@fastify/cookie";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { AiService } from "./ai/types.js";
import type { Config } from "./config.js";
import type { FileStorage } from "./lib/storage.js";
import { detectKind, extractDocument, stripHtml } from "./lib/extract.js";
import { applyLinkPolicy, namedTargets, sanitizePostHtml, unwrapBlockedLinks, unwrapLinksNotIn, urlKey } from "./lib/html.js";
import { selfUrls } from "./pipeline.js";
import { demandPeriods } from "./lib/gsc.js";
import { analyzeSeoPotential, seoOverview, seoThresholds } from "./lib/seo-potential.js";
import { parseClosingTargets, resolveClosing, siteClosing, targetFor } from "./lib/closing.js";
import { escapeHtml } from "./lib/html.js";
import { urlsIn } from "./lib/sources.js";
import { checkSiteVisibility } from "./lib/visibility.js";
import { analyzeClusters, type ClusterGap } from "./clusters.js";
import { findSimilar } from "./lib/similar.js";
import { ownFormat, ownTextToHtml } from "./lib/owntext.js";
import { correctionsOf, hasCorrections, type PostSnapshot } from "./lib/corrections.js";
import { autoLinkNorms } from "./lib/norms.js";
import type { SearchConsole } from "./lib/gsc.js";
import { keywordInText, seoChecks } from "./lib/seo.js";
import { slugify } from "./lib/slug.js";
import { decryptSecret, encryptSecret } from "./lib/secrets.js";
import { detectPageBuilder, fetchAllSitePosts, fetchSitePost, fetchSitePosts, fetchWordPressPosts } from "./lib/wordpress.js";
import { WordPressClient, WordPressError, type WpDraftInput } from "./lib/wp-client.js";
import { markAsAiGenerated, sniffImageType } from "./lib/png.js";
import { optimizeForWeb } from "./lib/webimage.js";
import { prepareForRestyle, restylePrompt } from "./lib/restyle.js";
import type { ImageProvider } from "./image/provider.js";
import { finalCaption } from "./pipeline.js";

export interface ServerDeps {
  config: Config;
  prisma: PrismaClient;
  storage: FileStorage;
  ai: AiService;
  /** Optional: Bildgenerierung; ohne gibt es nur Prompts, Stockfoto-Suche und Upload. */
  images?: ImageProvider;
  /** Fuer Tests austauschbar (WordPress-Import). */
  fetcher?: typeof fetch;
  /** Google Search Console (Nachfragedaten); optional. */
  searchConsole?: SearchConsole;
  /** Verzeichnis mit dem gebauten Frontend (optional). */
  webDir?: string;
}

const MAX_FILE_BYTES = 25 * 1024 * 1024;
// Claude akzeptiert max. 32 MB pro Request (Base64 blaeht um ~33 % auf) -> PDFs/Bilder insgesamt begrenzen.
const MAX_BINARY_TOTAL_BYTES = 20 * 1024 * 1024;
const SESSION_MAX_AGE_S = 60 * 60 * 24 * 14;

const siteSchema = z.object({
  name: z.string().trim().min(1).max(120),
  baseUrl: z.string().trim().max(300).default(""),
  language: z.string().trim().min(2).max(10).default("de"),
  audience: z.string().trim().max(2000).default(""),
  tone: z.string().trim().max(2000).default(""),
  styleGuide: z.string().max(20000).default(""),
  disclaimer: z.string().max(4000).default(""),
  closingHtml: z.string().max(4000).default(""),
  closingTargets: z.string().max(4000).default(""),
  preferredLinks: z.string().max(4000).default(""),
  portfolio: z.string().max(4000).default(""),
  gscProperty: z.string().trim().max(300).default(""),
  competitionCheck: z.boolean().default(true),
  structureSummary: z.boolean().default(true),
  imageStyleGuide: z.string().max(4000).default(""),
  structureFaq: z.boolean().default(true),
  aiNoticeText: z.string().trim().max(500).default(""),
  labelAiImages: z.boolean().default(true),
  wpUsername: z.string().trim().max(120).default(""),
  // Leer/fehlend = vorhandenes Passwort behalten
  wpAppPassword: z.string().max(200).optional(),
  clearWpPassword: z.boolean().optional(),
});

const wpPublishSchema = z.object({
  categoryIds: z.array(z.number().int().positive()).max(10).default([]),
  tags: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  // Hauptkategorie (muss unter categoryIds sein): wird in Rank Math als primaere Kategorie gesetzt und steht an erster Stelle.
  primaryCategoryId: z.number().int().positive().optional(),
  // Vom Nutzer bestaetigte NEUE Kategorien (Namen) - werden in WordPress angelegt
  newCategories: z.array(z.string().trim().min(1).max(60)).max(3).default([]),
  // Nur bei Ueberarbeitungen: den veroeffentlichten Originalbeitrag ersetzen (Datum und Adresse bleiben). Erfordert die ausdrueckliche Bestaetigung.
  replaceOriginal: z.boolean().default(false),
  confirmReplace: z.boolean().default(false),
  // Nur wenn das Original mit einem Seitenbaukasten (Elementor u. a.) gebaut ist: bestaetigt, dass trotzdem ersetzt werden soll.
  confirmBuilder: z.boolean().default(false),
  // Nur bei Ueberarbeitungen, die als NEUER Entwurf gesendet werden: das Datum des Originals uebernehmen.
  keepOriginalDate: z.boolean().default(false),
});

const styleSampleSchema = z.object({
  title: z.string().trim().min(1).max(200),
  url: z.string().trim().max(500).default(""),
  text: z.string().trim().min(200, "Beispieltext ist zu kurz (mindestens 200 Zeichen)").max(60000),
});
const MAX_STYLE_SAMPLES = 20;

const postUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  slug: z.string().trim().max(120).optional(),
  metaDescription: z.string().trim().max(300).optional(),
  focusKeyword: z.string().trim().max(120).optional(),
  excerpt: z.string().trim().max(2000).optional(),
  contentHtml: z.string().max(200000).optional(),
});

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function buildServer({ config, prisma, storage, ai, images, fetcher, searchConsole, webDir }: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test", trustProxy: true, bodyLimit: 2 * 1024 * 1024 });

  /** Gibt nie das (verschluesselte) WordPress-Passwort heraus, nur ob eines gespeichert ist. */
  const publicSite = <T extends { wpAppPassword: string }>(site: T) => {
    const { wpAppPassword, ...rest } = site;
    return { ...rest, hasWpPassword: wpAppPassword !== "" };
  };

  const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
  const sniffImage = sniffImageType;
  const publicImage = (i: { id: string; status: string; origin: string; aiGenerated: boolean; error: string | null; style: string; prompt: string; altText: string; caption: string; searchQuery: string; sourceNote: string; storageKey: string | null; wpMediaId: number | null; updatedAt: Date }) => ({
    id: i.id,
    status: i.status,
    origin: i.origin,
    aiGenerated: i.aiGenerated,
    error: i.error,
    style: i.style,
    prompt: i.prompt,
    altText: i.altText,
    caption: i.caption,
    searchQuery: i.searchQuery,
    sourceNote: i.sourceNote,
    hasFile: i.storageKey !== null,
    inWordPress: i.wpMediaId !== null,
    updatedAt: i.updatedAt,
  });

  const wpClientFor = async (siteId: string) => {
    const site = await prisma.site.findUnique({ where: { id: siteId } });
    if (!site) throw new HttpError(404, "Website nicht gefunden");
    if (!site.baseUrl || !site.wpUsername || !site.wpAppPassword) {
      throw new HttpError(400, "Der WordPress-Zugang ist für diese Website nicht eingerichtet (Websites → Bearbeiten: Adresse, Benutzername und Anwendungspasswort).");
    }
    const password = decryptSecret(site.wpAppPassword, config.SESSION_SECRET);
    if (!password) throw new HttpError(400, "Das gespeicherte Anwendungspasswort ist nicht lesbar (SESSION_SECRET geändert?). Bitte unter Websites → Bearbeiten neu eingeben.");
    try {
      return { site, client: new WordPressClient(site.baseUrl, site.wpUsername, password, fetcher) };
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
  };

  app.register(fastifyCookie, { secret: config.SESSION_SECRET });
  app.register(fastifyMultipart, { limits: { fileSize: MAX_FILE_BYTES, files: 15, fields: 10 } });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) return reply.code(error.status).send({ error: error.message });
    if (error instanceof WordPressError) return reply.code(error.status === 409 ? 409 : 502).send({ error: error.message });
    reply.send(error);
  });

  // --- Auth ---------------------------------------------------------------
  const attempts = new Map<string, { count: number; resetAt: number }>();

  const isAuthenticated = (request: { cookies: Record<string, string | undefined>; unsignCookie: (v: string) => { valid: boolean; value: string | null } }) => {
    const raw = request.cookies["session"];
    if (!raw) return false;
    const result = request.unsignCookie(raw);
    return result.valid && result.value === "ok";
  };

  app.addHook("onRequest", async (request, reply) => {
    const url = request.url.split("?")[0] ?? "";
    if (!url.startsWith("/api/") || url === "/api/health" || url === "/api/auth/login") return;
    if (!isAuthenticated(request)) return reply.code(401).send({ error: "Nicht angemeldet" });
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.post("/api/auth/login", async (request, reply) => {
    const now = Date.now();
    const entry = attempts.get(request.ip);
    if (entry && entry.resetAt > now && entry.count >= 10) {
      return reply.code(429).send({ error: "Zu viele Versuche. Bitte spaeter erneut versuchen." });
    }
    const body = z.object({ password: z.string() }).safeParse(request.body);
    if (!body.success || !safeEqual(body.data.password, config.ADMIN_PASSWORD)) {
      attempts.set(request.ip, { count: (entry && entry.resetAt > now ? entry.count : 0) + 1, resetAt: entry && entry.resetAt > now ? entry.resetAt : now + 15 * 60_000 });
      return reply.code(401).send({ error: "Falsches Passwort" });
    }
    attempts.delete(request.ip);
    reply.setCookie("session", "ok", { signed: true, httpOnly: true, sameSite: "strict", secure: "auto", path: "/", maxAge: SESSION_MAX_AGE_S });
    return { ok: true };
  });

  app.post("/api/auth/logout", async (_request, reply) => {
    reply.clearCookie("session", { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async () => ({ ok: true }));

  // --- Websites -----------------------------------------------------------
  app.get("/api/sites", async () => (await prisma.site.findMany({ orderBy: { name: "asc" } })).map(publicSite));

  app.post("/api/sites", async (request, reply) => {
    const body = siteSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Ungültige Eingabe", details: body.error.flatten() });
    const { wpAppPassword, clearWpPassword: _clear, ...data } = body.data;
    const created = await prisma.site.create({ data: { ...data, wpAppPassword: encryptSecret(wpAppPassword?.trim() ?? "", config.SESSION_SECRET) } });
    return reply.code(201).send(publicSite(created));
  });

  app.put<{ Params: { id: string } }>("/api/sites/:id", async (request, reply) => {
    const body = siteSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Ungültige Eingabe", details: body.error.flatten() });
    const exists = await prisma.site.findUnique({ where: { id: request.params.id }, select: { id: true } });
    if (!exists) return reply.code(404).send({ error: "Website nicht gefunden" });
    const { wpAppPassword, clearWpPassword, ...data } = body.data;
    const newPassword = wpAppPassword?.trim();
    return publicSite(
      await prisma.site.update({
        where: { id: request.params.id },
        data: { ...data, ...(clearWpPassword ? { wpAppPassword: "" } : newPassword ? { wpAppPassword: encryptSecret(newPassword, config.SESSION_SECRET) } : {}) },
      }),
    );
  });

  app.delete<{ Params: { id: string } }>("/api/sites/:id", async (request, reply) => {
    const { count } = await prisma.site.deleteMany({ where: { id: request.params.id } });
    return count ? reply.code(204).send() : reply.code(404).send({ error: "Website nicht gefunden" });
  });

  // --- WordPress-Anbindung ---------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/sites/:id/wordpress/test", async (request) => {
    const { client } = await wpClientFor(request.params.id);
    const me = await client.me();
    const [namespaces, categories] = await Promise.all([client.namespaces().catch(() => [] as string[]), client.categories()]);
    return { ok: true, user: me.name, canPublish: me.canPublish, rankMath: namespaces.includes("rankmath/v1"), categories: categories.length };
  });

  app.post<{ Params: { id: string } }>("/api/posts/:id/wordpress/prepare", async (request) => {
    const post = await prisma.post.findUnique({ where: { id: request.params.id }, include: { site: true } });
    if (!post) throw new HttpError(404, "Beitrag nicht gefunden");
    if (post.status !== "DRAFT_READY") throw new HttpError(409, "Nur fertige Entwürfe können an WordPress gesendet werden.");
    const { client } = await wpClientFor(post.siteId);
    useUsageContext({ postId: post.id, siteId: post.siteId });
    const categories = await client.categories();

    let suggested: number[] = [];
    let newSuggestions: string[] = [];
    let suggestionError: string | undefined;
    try {
      const suggestion = await ai.suggestCategories({
        site: { name: post.site.name, language: post.site.language, audience: post.site.audience, tone: post.site.tone, styleGuide: post.site.styleGuide },
        post: { title: post.title ?? "", excerpt: post.excerpt ?? "", focusKeyword: post.focusKeyword ?? "", text: stripHtml(post.contentHtml ?? "") },
        categories: categories.map((c) => ({ id: c.id, name: c.name })),
      });
      suggested = suggestion.categoryIds;
      newSuggestions = suggestion.newCategories;
    } catch (error) {
      suggestionError = `Kategorie-Vorschlag nicht möglich: ${error instanceof Error ? error.message : String(error)}`;
    }
    const previous = Array.isArray(post.wpCategoryIds) ? (post.wpCategoryIds as number[]) : [];
    const secondary = Array.isArray(post.secondaryKeywords) ? (post.secondaryKeywords as string[]) : [];
    return {
      categories: categories.map((c) => ({ id: c.id, name: c.name, parent: c.parent, count: c.count })),
      suggested: post.wpPostId && previous.length ? previous : suggested,
      newSuggestions,
      suggestionError,
      tags: secondary.slice(0, 5),
      existing: post.wpPostId ? { wpPostId: post.wpPostId, editUrl: post.wpEditUrl, link: post.wpLink } : null,
      replaced: Boolean(post.wpReplacedAt),
    };
  });

  /**
   * Der Text, wie er an WordPress geht: Ist das Beitragsbild KI-generiert, steht ein sichtbarer Hinweis vorn (zusaetzlich zur Bildunterschrift);
   * er wird nur beim Versand eingefuegt und nicht im Entwurf gespeichert. Eine Ueberarbeitung verlinkt nie auf den Originalbeitrag selbst.
   */
  async function wpContentFor(post: { id: string; contentHtml: string | null; revisionSource: unknown }, site: { baseUrl: string; labelAiImages: boolean; aiNoticeText: string }) {
    const html = post.contentHtml ?? "";
    const image = await prisma.postImage.findUnique({ where: { postId: post.id } });
    const imageNotice = Boolean(site.labelAiImages && image && image.status === "READY" && image.storageKey && image.aiGenerated);
    const revisionSource = post.revisionSource as { url?: string; wpPostId?: number } | null;
    const cleaned = revisionSource ? unwrapBlockedLinks(html, selfUrls(site.baseUrl, revisionSource)) : html;
    if (cleaned !== html) await prisma.post.update({ where: { id: post.id }, data: { contentHtml: cleaned } });
    return { content: withImageNotice(cleaned, imageNotice ? imageNoticeHtml(site) : ""), imageNotice };
  }

  // Fertiger Text zum Einfuegen in einen Seitenbaukasten (Elementor u. a.): exakt das, was an WordPress gehen wuerde.
  app.get<{ Params: { id: string } }>("/api/posts/:id/wordpress/content", async (request) => {
    const post = await prisma.post.findUnique({ where: { id: request.params.id }, include: { site: true } });
    if (!post) throw new HttpError(404, "Beitrag nicht gefunden");
    if (post.status !== "DRAFT_READY" || !post.contentHtml) throw new HttpError(409, "Der Entwurf ist noch nicht fertig.");
    const { content, imageNotice } = await wpContentFor(post, post.site);
    return { title: post.title ?? "", html: content, text: stripHtml(content), imageNotice };
  });

  app.post<{ Params: { id: string } }>("/api/posts/:id/wordpress/publish", async (request) => {
    const body = wpPublishSchema.safeParse(request.body ?? {});
    if (!body.success) throw new HttpError(400, "Ungültige Auswahl von Kategorien oder Schlagwörtern");
    const post = await prisma.post.findUnique({ where: { id: request.params.id } });
    if (!post) throw new HttpError(404, "Beitrag nicht gefunden");
    if (post.status !== "DRAFT_READY" || !post.title || !post.contentHtml) throw new HttpError(409, "Nur fertige Entwürfe können an WordPress gesendet werden.");
    const { client, site } = await wpClientFor(post.siteId);

    const { content: baseContent, imageNotice: needsImageNotice } = await wpContentFor(post, site);

    // Ersetzen des veroeffentlichten Originals: nur bei Ueberarbeitungen, nur mit Bestaetigung, nur das Original dieser Ueberarbeitung.
    const source = post.revisionSource as { wpPostId?: number } | null;
    const replace = body.data.replaceOriginal;
    if (replace) {
      if (!source?.wpPostId) throw new HttpError(400, "Nur eine Überarbeitung kann den Originalbeitrag ersetzen.");
      if (!body.data.confirmReplace) throw new HttpError(400, "Bitte das Ersetzen des veröffentlichten Beitrags ausdrücklich bestätigen.");
    } else if (post.wpReplacedAt) {
      throw new HttpError(409, "Dieser Beitrag hat den Originalbeitrag in WordPress ersetzt. Bitte erneut „Originalbeitrag ersetzen“ wählen, um ihn weiter zu aktualisieren.");
    }

    if (replace && !body.data.confirmBuilder) {
      // Seitenbaukaesten liefern auf der Website ihren eigenen Inhalt aus - das Ersetzen des Beitragstextes aendert dort oft nichts.
      const builder = detectPageBuilder(await client.renderedContent(source!.wpPostId!).catch(() => ""));
      if (builder) {
        throw new HttpError(409, `BUILDER:${builder}: Dieser Beitrag wurde mit ${builder} gebaut.`);
      }
    }

    // Schlussabsatz mit Zielseite passend zur Hauptkategorie (nur wenn die Website Zielseiten je Kategorie hinterlegt hat und der Absatz unveraendert im Text steht).
    let contentForWp = baseContent;
    const closingTargets = parseClosingTargets(site.closingTargets);
    if (!replace && closingTargets.length && body.data.categoryIds.length) {
      try {
        const names = new Map((await client.categories()).map((c) => [c.id, c.name]));
        const primaryName = names.get(body.data.primaryCategoryId && body.data.categoryIds.includes(body.data.primaryCategoryId) ? body.data.primaryCategoryId : body.data.categoryIds[0]!);
        const standard = siteClosing(site);
        const wanted = resolveClosing(site.closingHtml, targetFor(closingTargets, primaryName));
        if (standard && wanted && wanted !== standard && baseContent.includes(standard)) contentForWp = baseContent.replace(standard, wanted);
      } catch {
        /* Kategorien nicht lesbar: Standard-Schlussabsatz bleibt */
      }
    }

    const existingCategories = replace || !body.data.newCategories.length ? [] : await client.categories();
    const createdCategoryIds = replace ? [] : await client.ensureCategories(body.data.newCategories, existingCategories);
    const primaryId = body.data.primaryCategoryId && body.data.categoryIds.includes(body.data.primaryCategoryId) ? body.data.primaryCategoryId : undefined;
    const categoryIds = [...new Set([...(primaryId ? [primaryId] : []), ...body.data.categoryIds, ...createdCategoryIds])];

    const draft: WpDraftInput = {
      title: post.title,
      content: contentForWp,
      slug: post.slug ?? undefined,
      excerpt: post.excerpt ?? undefined,
      categories: categoryIds,
      tags: replace ? [] : await client.ensureTags(body.data.tags),
      ...(!replace && body.data.keepOriginalDate && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test((post.revisionSource as { publishedAt?: string } | null)?.publishedAt ?? "") ? { date: (post.revisionSource as { publishedAt: string }).publishedAt } : {}),
    };
    const meta = { description: post.metaDescription ?? "", focusKeyword: post.focusKeyword ?? "", ...(!replace && primaryId ? { primaryCategory: primaryId } : {}) };

    // Beitragsbild: Fehler hier verhindern den Entwurf nicht, werden aber gemeldet.
    let imageResult: { status: "set" | "none" | "failed"; message: string } = { status: "none", message: "Kein Beitragsbild vorhanden." };
    const image = await prisma.postImage.findUnique({ where: { postId: post.id } });
    if (image && image.status === "READY" && image.storageKey) {
      try {
        // Fuer das Web verkleinern (max. 1600 px Breite, JPEG); das Original im Tool bleibt unveraendert.
        const web = await optimizeForWeb(await storage.load(image.storageKey), image.mimeType ?? "image/png", image.aiGenerated);
        const mediaId = await client.syncMedia({
          existingId: image.wpMediaId,
          data: web.data,
          mimeType: web.mimeType,
          filename: `${post.slug || "beitragsbild"}.${web.ext}`,
          alt: image.altText,
          caption: finalCaption(image.caption, image.aiGenerated, site.labelAiImages),
          title: post.title,
          description: image.sourceNote || (image.aiGenerated ? "KI-generiertes Bild" : ""),
        });
        draft.featuredMedia = mediaId;
        await prisma.postImage.update({ where: { postId: post.id }, data: { wpMediaId: mediaId } });
        imageResult = { status: "set", message: image.altText.trim() ? "Beitragsbild übertragen." : "Beitragsbild übertragen – der Alt-Text fehlt noch (Barrierefreiheit)." };
      } catch (error) {
        imageResult = { status: "failed", message: `Das Beitragsbild konnte nicht übertragen werden: ${error instanceof Error ? error.message : String(error)}` };
      }
    }

    let result;
    let updated = false;
    if (replace) {
      // Status, Datum, Adresse, Kategorien und Schlagwoerter des Originals bleiben unveraendert.
      result = await client.updateExisting(source!.wpPostId!, { title: post.title, content: contentForWp, excerpt: post.excerpt ?? undefined, featuredMedia: draft.featuredMedia }, meta);
      updated = true;
    } else {
      if (post.wpPostId) {
        try {
          result = await client.updateDraft(post.wpPostId, draft, meta);
          updated = true;
        } catch (error) {
          // Wurde der Entwurf in WordPress geloescht, einen neuen anlegen; sonst (z. B. schon veroeffentlicht) abbrechen.
          if (!(error instanceof WordPressError && error.status === 404)) throw error;
        }
      }
      result ??= await client.createDraft(draft, meta);
    }

    const namespaces = await client.namespaces().catch(() => [] as string[]);
    const seo = await client.setRankMath(result.id, meta, namespaces);
    await prisma.post.update({
      where: { id: post.id },
      data: { wpPostId: result.id, wpEditUrl: result.editUrl, wpLink: result.link, ...(replace ? {} : { wpCategoryIds: categoryIds }), wpSeo: seo, wpPushedAt: new Date(), wpReplacedAt: replace ? new Date() : null },
    });
    return { wpPostId: result.id, editUrl: result.editUrl, link: result.link, seo, updated, image: imageResult, imageNotice: needsImageNotice, replaced: replace };
  });

  // --- Stilvorlagen ---------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/sites/:id/style-samples", async (request) =>
    prisma.styleSample.findMany({ where: { siteId: request.params.id }, orderBy: { createdAt: "desc" }, select: { id: true, title: true, url: true, createdAt: true, text: true } }),
  );

  app.post<{ Params: { id: string } }>("/api/sites/:id/style-samples", async (request, reply) => {
    const body = styleSampleSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Ungültige Eingabe" });
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { id: true, _count: { select: { styleSamples: true } } } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (site._count.styleSamples >= MAX_STYLE_SAMPLES) return reply.code(409).send({ error: `Höchstens ${MAX_STYLE_SAMPLES} Beispielbeiträge pro Website` });
    return reply.code(201).send(await prisma.styleSample.create({ data: { ...body.data, siteId: site.id } }));
  });

  app.post<{ Params: { id: string } }>("/api/sites/:id/style-samples/import-wordpress", async (request, reply) => {
    const parsed = z.object({ count: z.number().int().min(1).max(10).default(3) }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Anzahl muss zwischen 1 und 10 liegen" });
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { id: true, baseUrl: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.baseUrl) return reply.code(400).send({ error: "Für die Website ist keine Adresse hinterlegt" });
    let posts;
    try {
      posts = await fetchWordPressPosts(site.baseUrl, parsed.data.count, fetcher);
    } catch (error) {
      return reply.code(502).send({ error: `Import nicht möglich: ${error instanceof Error ? error.message : String(error)}` });
    }
    const existing = new Set((await prisma.styleSample.findMany({ where: { siteId: site.id }, select: { url: true } })).map((s) => s.url));
    const fresh = posts.filter((p) => p.text.length >= 200 && !(p.url && existing.has(p.url)));
    await prisma.styleSample.createMany({ data: fresh.map((p) => ({ siteId: site.id, title: p.title, url: p.url, text: p.text.slice(0, 60000) })) });
    return { imported: fresh.length, skipped: posts.length - fresh.length };
  });

  app.delete<{ Params: { id: string } }>("/api/style-samples/:id", async (request, reply) => {
    const { count } = await prisma.styleSample.deleteMany({ where: { id: request.params.id } });
    return count ? reply.code(204).send() : reply.code(404).send({ error: "Beispielbeitrag nicht gefunden" });
  });

  // Schlaegt Tonalitaet und Leitfaden aus den Beispielbeitraegen vor - wird nicht gespeichert, der Nutzer uebernimmt es im Formular.
  app.post<{ Params: { id: string } }>("/api/sites/:id/derive-style", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, include: { styleSamples: { orderBy: { createdAt: "desc" }, take: 5 } } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (site.styleSamples.length === 0) return reply.code(400).send({ error: "Bitte zuerst Beispielbeiträge hinzufügen" });
    useUsageContext({ siteId: site.id });
    try {
      return await ai.deriveStyle({
        site: { name: site.name, language: site.language, audience: site.audience, tone: site.tone, styleGuide: site.styleGuide },
        samples: site.styleSamples.map((s) => ({ title: s.title, text: s.text })),
      });
    } catch (error) {
      return reply.code(502).send({ error: `Stilableitung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}` });
    }
  });

  // --- Uploads / Submissions ---------------------------------------------
  app.get("/api/submissions", async () =>
    prisma.submission.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { site: { select: { id: true, name: true } }, _count: { select: { documents: true, topics: true } } },
    }),
  );

  app.post<{ Params: { siteId: string } }>("/api/sites/:siteId/submissions", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.siteId }, select: { id: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });

    let note = "";
    const files: { filename: string; mimeType: string; data: Buffer }[] = [];
    try {
      for await (const part of request.parts()) {
        if (part.type === "field") {
          if (part.fieldname === "note" && typeof part.value === "string") note = part.value.slice(0, 4000);
        } else {
          files.push({ filename: part.filename, mimeType: part.mimetype, data: await part.toBuffer() });
        }
      }
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "FST_REQ_FILE_TOO_LARGE") return reply.code(413).send({ error: "Datei ist groesser als 25 MB" });
      throw error;
    }
    if (files.length === 0 && urlsIn(note, 1).length === 0) return reply.code(400).send({ error: "Keine Datei hochgeladen. Alternativ einen Link (https://…) im Hinweisfeld angeben." });

    const unsupported = files.filter((f) => detectKind(f.filename, f.mimeType).kind === "unsupported").map((f) => f.filename);
    if (unsupported.length) {
      return reply.code(400).send({
        error: `Dateityp nicht unterstuetzt: ${unsupported.join(", ")}. Erlaubt: PDF, E-Mail (.eml, .msg), Word (.docx), Text/Markdown/HTML, Bilder (PNG/JPG/GIF/WebP).`,
      });
    }

    const extracted: { file: { filename: string; data: Buffer }; doc: Awaited<ReturnType<typeof extractDocument>> }[] = [];
    let binaryBytes = 0;
    const add = (file: { filename: string; data: Buffer }, doc: Awaited<ReturnType<typeof extractDocument>>) => {
      if (doc.kind !== "text") binaryBytes += file.data.length;
      extracted.push({ file, doc });
    };
    for (const file of files) {
      let doc;
      try {
        doc = await extractDocument(file.filename, file.mimeType, file.data);
      } catch (error) {
        return reply.code(400).send({ error: `${file.filename} konnte nicht gelesen werden: ${error instanceof Error ? error.message : String(error)}` });
      }
      add(file, doc);
      // PDF-/Word-Anhaenge von Mails (z. B. das Urteil im Newsletter) als eigene Unterlagen aufnehmen.
      for (const att of doc.attachments ?? []) {
        try {
          add({ filename: `${file.filename} › ${att.filename}`, data: att.data }, await extractDocument(att.filename, att.mimeType, att.data));
        } catch {
          // nicht lesbarer Anhang: ignorieren, die Mail selbst bleibt erhalten
        }
      }
    }
    if (extracted.length > 25) return reply.code(400).send({ error: "Zu viele Dateien (inklusive Mail-Anhängen höchstens 25)" });
    if (binaryBytes > MAX_BINARY_TOTAL_BYTES) {
      return reply.code(413).send({ error: "PDFs und Bilder zusammen duerfen 20 MB nicht uebersteigen" });
    }

    const stored = [];
    for (const { file, doc } of extracted) {
      stored.push({
        filename: file.filename.slice(0, 255),
        mimeType: doc.mimeType,
        sizeBytes: file.data.length,
        storageKey: await storage.save(file.data),
        extractedText: doc.kind === "text" ? (doc.text ?? "") : null,
      });
    }

    const submission = await prisma.submission.create({
      data: { siteId: site.id, note, documents: { create: stored } },
      include: { documents: { select: { id: true, filename: true, mimeType: true, sizeBytes: true } } },
    });
    return reply.code(201).send(submission);
  });

  app.get<{ Params: { id: string } }>("/api/submissions/:id", async (request, reply) => {
    const submission = await prisma.submission.findUnique({
      where: { id: request.params.id },
      include: {
        site: { select: { id: true, name: true } },
        documents: { select: { id: true, filename: true, mimeType: true, sizeBytes: true }, orderBy: { createdAt: "asc" } },
        topics: { orderBy: { createdAt: "asc" }, include: { posts: { select: { id: true, status: true, title: true }, orderBy: { createdAt: "desc" } } } },
      },
    });
    return submission ?? reply.code(404).send({ error: "Upload nicht gefunden" });
  });

  app.post<{ Params: { id: string } }>("/api/submissions/:id/reanalyze", async (request, reply) => {
    const { count } = await prisma.submission.updateMany({
      where: { id: request.params.id, status: { in: ["ANALYZED", "FAILED"] } },
      data: { status: "UPLOADED", error: null },
    });
    return count ? { ok: true } : reply.code(409).send({ error: "Analyse laeuft bereits oder Upload nicht gefunden" });
  });

  app.delete<{ Params: { id: string } }>("/api/submissions/:id", async (request, reply) => {
    const { count } = await prisma.submission.deleteMany({ where: { id: request.params.id } });
    return count ? reply.code(204).send() : reply.code(404).send({ error: "Upload nicht gefunden" });
  });

  // --- Themen -> Beitraege ----------------------------------------------
  app.post<{ Params: { id: string } }>("/api/topics/:id/posts", async (request, reply) => {
    const topic = await prisma.topic.findUnique({ where: { id: request.params.id }, include: { submission: { select: { siteId: true } } } });
    if (!topic) return reply.code(404).send({ error: "Thema nicht gefunden" });
    const post = await prisma.post.create({ data: { siteId: topic.submission.siteId, topicId: topic.id } });
    return reply.code(201).send(post);
  });

  // --- Bestehende Beitraege ueberarbeiten --------------------------------
  // Liste der veroeffentlichten Beitraege einer Website (oeffentliche REST-API), optional mit Suche.
  app.get<{ Params: { id: string }; Querystring: { search?: string } }>("/api/sites/:id/wp-posts", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { baseUrl: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.baseUrl) return reply.code(400).send({ error: "Für die Website ist keine Adresse hinterlegt" });
    try {
      return await fetchSitePosts(site.baseUrl, { search: request.query.search, count: 20 }, fetcher);
    } catch (error) {
      return reply.code(502).send({ error: `Beiträge konnten nicht geladen werden: ${error instanceof Error ? error.message : String(error)}` });
    }
  });

  // Legt eine Ueberarbeitung als NEUEN Beitragsentwurf an; der bestehende Beitrag in WordPress bleibt unveraendert.
  async function createRevision(siteId: string, wpPostId: number, instructions: string, fullCheck = false) {
    const site = await prisma.site.findUnique({ where: { id: siteId }, select: { id: true, baseUrl: true } });
    if (!site) throw new HttpError(404, "Website nicht gefunden");
    if (!site.baseUrl) throw new HttpError(400, "Für die Website ist keine Adresse hinterlegt");
    let original;
    try {
      original = await fetchSitePost(site.baseUrl, wpPostId, fetcher);
    } catch (error) {
      throw new HttpError(502, `Beitrag konnte nicht geladen werden: ${error instanceof Error ? error.message : String(error)}`);
    }
    const html = sanitizePostHtml(original.html);
    const text = stripHtml(original.html);
    // Mit einem Seitenbaukasten gebaute Beitraege zeigen auf der Website den Inhalt des Baukastens, nicht den Beitragstext aus der REST-API.
    const builder = detectPageBuilder(original.html);
    return prisma.$transaction(async (tx) => {
      const submission = await tx.submission.create({ data: { siteId: site.id, note: `Überarbeitung: ${original.title}`.slice(0, 300), status: "ANALYZED" } });
      const topic = await tx.topic.create({
        data: {
          submissionId: submission.id,
          title: original.title,
          angle: instructions.trim() || "Bestehenden Beitrag auf Aktualität, Verständlichkeit und SEO prüfen und überarbeiten",
          summary: `Überarbeitung des bestehenden Beitrags „${original.title}“ (${original.url}).\n\n${text.slice(0, 4000)}`,
          keyFacts: [],
          keywords: [],
        },
      });
      return tx.post.create({
        data: {
          siteId: site.id,
          topicId: topic.id,
          revisionSource: { wpPostId: original.id, title: original.title, url: original.url, html, instructions: instructions.trim(), publishedAt: original.date, ...(builder ? { builder } : {}), ...(fullCheck ? { fullCheck: true } : {}) },
        },
      });
    });
  }

  app.post<{ Params: { id: string } }>("/api/sites/:id/revisions", async (request, reply) => {
    const body = z.object({ wpPostId: z.number().int().positive(), instructions: z.string().max(3000).default(""), fullCheck: z.boolean().default(false) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Ungültige Eingabe" });
    return reply.code(201).send(await createRevision(request.params.id, body.data.wpPostId, body.data.instructions, body.data.fullCheck));
  });

  // --- Aktualisierungsradar ---------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/sites/:id/radar", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { radarEnabled: true, radarLastRunAt: true, radarRunRequested: true, radarLastError: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    const all = await prisma.radarFinding.findMany({ where: { siteId: request.params.id } });
    const rank: Record<string, number> = { outdated: 0, update_recommended: 1, current: 2 };
    const findings = all
      .filter((f) => f.verdict !== "current" && !f.dismissed)
      .sort((a, b) => (rank[a.verdict] ?? 3) - (rank[b.verdict] ?? 3) || (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0));
    return {
      enabled: site.radarEnabled,
      lastRunAt: site.radarLastRunAt,
      runRequested: site.radarRunRequested,
      lastError: site.radarLastError,
      stats: { checked: all.length, current: all.filter((f) => f.verdict === "current").length, dismissed: all.filter((f) => f.dismissed && f.verdict !== "current").length },
      findings,
    };
  });

  app.put<{ Params: { id: string } }>("/api/sites/:id/radar", async (request, reply) => {
    const body = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Ungültige Eingabe" });
    const { count } = await prisma.site.updateMany({ where: { id: request.params.id }, data: { radarEnabled: body.data.enabled, ...(body.data.enabled ? {} : { radarRunRequested: false }) } });
    return count ? { enabled: body.data.enabled } : reply.code(404).send({ error: "Website nicht gefunden" });
  });

  app.post<{ Params: { id: string } }>("/api/sites/:id/radar/run", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { radarEnabled: true, baseUrl: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.radarEnabled) return reply.code(409).send({ error: "Der Aktualisierungsradar ist für diese Website ausgeschaltet." });
    if (!site.baseUrl) return reply.code(400).send({ error: "Für die Website ist keine Adresse hinterlegt" });
    await prisma.site.update({ where: { id: request.params.id }, data: { radarRunRequested: true } });
    return reply.code(202).send({ ok: true });
  });

  app.post<{ Params: { id: string } }>("/api/radar/findings/:id/dismiss", async (request, reply) => {
    const { count } = await prisma.radarFinding.updateMany({ where: { id: request.params.id }, data: { dismissed: true } });
    return count ? { ok: true } : reply.code(404).send({ error: "Befund nicht gefunden" });
  });

  // Startet aus einem Befund die Ueberarbeitung; die Gruende des Radars werden zur Anweisung.
  app.post<{ Params: { id: string } }>("/api/radar/findings/:id/revise", async (request, reply) => {
    const finding = await prisma.radarFinding.findUnique({ where: { id: request.params.id } });
    if (!finding) return reply.code(404).send({ error: "Befund nicht gefunden" });
    const reasons = Array.isArray(finding.reasons) ? finding.reasons.filter((r): r is string => typeof r === "string") : [];
    const instructions = [`Aktualisiere den Beitrag. ${finding.summary}`.trim(), ...reasons.map((r) => `- ${r}`)].join("\n").slice(0, 3000);
    const post = await createRevision(finding.siteId, finding.wpPostId, instructions);
    await prisma.radarFinding.update({ where: { id: finding.id }, data: { revisionPostId: post.id } });
    return reply.code(201).send(post);
  });

  // --- Themen-Scout -----------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/sites/:id/scout", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { scoutEnabled: true, scoutLastRunAt: true, scoutRunRequested: true, scoutRunning: true, scoutLastError: true, scoutLastInfo: true, scoutFocus: true, gscProperty: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    const all = await prisma.topicIdea.findMany({ where: { siteId: request.params.id } });
    const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
    const isDone = (i: { postId: string | null; doneAt: Date | null }) => Boolean(i.postId || i.doneAt);
    const done = all.filter((i) => !i.dismissed && isDone(i)).sort((a, b) => (b.doneAt ?? b.createdAt).getTime() - (a.doneAt ?? a.createdAt).getTime());
    const ideas = all
      .filter((i) => !i.dismissed && !isDone(i))
      .sort((a, b) => (rank[a.urgency] ?? 1) - (rank[b.urgency] ?? 1) || a.createdAt.getTime() - b.createdAt.getTime());
    return { enabled: site.scoutEnabled, lastRunAt: site.scoutLastRunAt, runRequested: site.scoutRunRequested, focusPending: Boolean(site.scoutFocus), running: site.scoutRunning && Boolean(site.scoutLastRunAt) && Date.now() - site.scoutLastRunAt!.getTime() < 20 * 60_000, lastError: site.scoutLastError, lastInfo: site.scoutLastInfo, dismissed: all.filter((i) => i.dismissed).length, ideas, done, gsc: { property: site.gscProperty, keyFound: Boolean(searchConsole?.configured()), email: searchConsole?.email() ?? null } };
  });

  app.put<{ Params: { id: string } }>("/api/sites/:id/scout", async (request, reply) => {
    const body = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Ungültige Eingabe" });
    const { count } = await prisma.site.updateMany({ where: { id: request.params.id }, data: { scoutEnabled: body.data.enabled, ...(body.data.enabled ? {} : { scoutRunRequested: false }) } });
    return count ? { enabled: body.data.enabled } : reply.code(404).send({ error: "Website nicht gefunden" });
  });

  app.post<{ Params: { id: string } }>("/api/sites/:id/scout/run", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { scoutEnabled: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.scoutEnabled) return reply.code(409).send({ error: "Der Themen-Scout ist für diese Website ausgeschaltet." });
    await prisma.site.update({ where: { id: request.params.id }, data: { scoutRunRequested: true } });
    return reply.code(202).send({ ok: true });
  });

  // Gezielte Suche: Der Nutzer nennt ein Thema oder Stichworte, der Worker sucht dazu Themenideen (auch bei ausgeschaltetem Scout).
  app.post<{ Params: { id: string } }>("/api/sites/:id/scout/focus", async (request, reply) => {
    const body = z.object({ focus: z.string().trim().min(3).max(500) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Bitte ein Thema oder Stichworte angeben (mindestens 3 Zeichen)." });
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { scoutRunning: true, scoutLastRunAt: true, scoutFocus: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    const busy = site.scoutRunning && site.scoutLastRunAt && Date.now() - site.scoutLastRunAt.getTime() < 20 * 60_000;
    if (busy || site.scoutFocus) return reply.code(409).send({ error: "Es läuft bereits eine Suche. Bitte kurz warten." });
    await prisma.site.update({ where: { id: request.params.id }, data: { scoutFocus: body.data.focus } });
    return reply.code(202).send({ ok: true });
  });

  // Speichert einen eigenen Themenvorschlag direkt als Idee (ohne Suche).
  app.post<{ Params: { id: string } }>("/api/sites/:id/scout/ideas", async (request, reply) => {
    const body = z.object({ title: z.string().trim().min(3).max(200), keyword: z.string().trim().max(120).default(""), area: z.string().trim().max(80).default(""), angle: z.string().trim().max(500).default("") }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Bitte einen Titel oder ein Thema angeben (mindestens 3 Zeichen)." });
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { id: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    const idea = await prisma.topicIdea.create({ data: { siteId: site.id, origin: "own", ...body.data, whyNow: "Eigener Vorschlag" } });
    return reply.code(201).send(idea);
  });

  // --- Abgleich der Themenideen mit dem Blog ----------------------------------
  const blogCache = new Map<string, { at: number; posts: { title: string; url: string; excerpt: string }[] }>();
  app.get<{ Params: { id: string }; Querystring: { refresh?: string } }>("/api/sites/:id/ideas/similar", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { id: true, baseUrl: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.baseUrl.trim()) return { available: false, reason: "Bei der Website ist keine Adresse eingetragen.", posts: 0, checkedAt: null, matches: {} };
    let cached = blogCache.get(site.id);
    if (!cached || request.query.refresh === "1" || Date.now() - cached.at > 15 * 60_000) {
      try {
        const posts = await fetchAllSitePosts(site.baseUrl, 3, fetcher as never);
        cached = { at: Date.now(), posts: posts.map((p) => ({ title: p.title, url: p.url, excerpt: p.excerpt })) };
        blogCache.set(site.id, cached);
      } catch (error) {
        return { available: false, reason: `Der Blog konnte nicht gelesen werden: ${error instanceof Error ? error.message : String(error)}`, posts: 0, checkedAt: null, matches: {} };
      }
    }
    const ideas = await prisma.topicIdea.findMany({ where: { siteId: site.id, dismissed: false, postId: null, doneAt: null } });
    const matches: Record<string, ReturnType<typeof findSimilar>> = {};
    for (const idea of ideas) {
      const found = findSimilar({ title: idea.title, keyword: idea.keyword }, cached.posts);
      if (found.length) matches[idea.id] = found;
    }
    return { available: true, reason: "", posts: cached.posts.length, checkedAt: new Date(cached.at).toISOString(), matches };
  });

  // --- Lernen aus Korrekturen ------------------------------------------------
  const learnState = async (siteId: string) => {
    const site = await prisma.site.findUnique({ where: { id: siteId }, select: { learnProposals: true, learnInfo: true, learnAnalyzedAt: true } });
    if (!site) return undefined;
    const { corrections } = await collectCorrections(siteId, false);
    return { proposals: Array.isArray(site.learnProposals) ? site.learnProposals : [], info: site.learnInfo, analyzedAt: site.learnAnalyzedAt, newPosts: corrections.length };
  };

  /** Beitraege der Website mit Korrekturen (Endstand weicht von der KI-Fassung ab oder Nachschaerfungs-Anweisungen vorhanden), neueste zuerst. */
  async function collectCorrections(siteId: string, includeLearned: boolean) {
    const posts = await prisma.post.findMany({ where: { siteId, status: "DRAFT_READY", originalFields: { not: Prisma.DbNull }, ...(includeLearned ? {} : { learnedAt: null }) }, orderBy: { updatedAt: "desc" }, take: 25 });
    const picked: { id: string; correction: ReturnType<typeof correctionsOf> }[] = [];
    for (const p of posts) {
      const original = p.originalFields as unknown as PostSnapshot;
      const log = (Array.isArray(p.refineLog) ? p.refineLog : []).filter((x): x is string => typeof x === "string");
      const correction = correctionsOf(p.title ?? "(ohne Titel)", original, { title: p.title, metaDescription: p.metaDescription, excerpt: p.excerpt, contentHtml: p.contentHtml }, log);
      if (hasCorrections(correction)) picked.push({ id: p.id, correction });
    }
    const top = picked.slice(0, 10);
    return { corrections: top.map((x) => x.correction), postIds: top.map((x) => x.id) };
  }

  app.get<{ Params: { id: string } }>("/api/sites/:id/learn", async (request, reply) => {
    const state = await learnState(request.params.id);
    return state ?? reply.code(404).send({ error: "Website nicht gefunden" });
  });

  app.post<{ Params: { id: string } }>("/api/sites/:id/learn/analyze", async (request, reply) => {
    const body = z.object({ includeLearned: z.boolean().default(false) }).safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "Ungültige Eingabe" });
    const site = await prisma.site.findUnique({ where: { id: request.params.id } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    const { corrections, postIds } = await collectCorrections(site.id, body.data.includeLearned);
    if (corrections.length === 0) return reply.code(409).send({ error: body.data.includeLearned ? "Zu den Beiträgen dieser Website liegen keine Korrekturen vor (Entwürfe, die du nicht verändert hast, zählen nicht)." : "Keine neuen Korrekturen gefunden. Neue Beiträge müssen erst von dir bearbeitet werden; bereits ausgewertete lassen sich mit „Auch bereits ausgewertete einbeziehen“ erneut prüfen." });
    useUsageContext({ siteId: site.id });
    let result;
    try {
      result = await ai.learnFromCorrections({ site: { name: site.name, language: site.language, audience: site.audience, tone: site.tone, styleGuide: site.styleGuide }, corrections });
    } catch (error) {
      return reply.code(502).send({ error: `Die Auswertung ist fehlgeschlagen: ${explainAiError(error)}` });
    }
    const rules = result.rules.map((r) => ({ rule: r.rule.trim().slice(0, 300), example: r.example.trim().slice(0, 240), support: Math.max(1, r.support) })).filter((r) => r.rule);
    const info = `${corrections.length} Beiträge mit Korrekturen ausgewertet, ${rules.length} Regelvorschläge${rules.length === 0 ? " (keine belastbaren Muster)" : ""}.`;
    await prisma.$transaction([
      prisma.site.update({ where: { id: site.id }, data: { learnProposals: rules, learnInfo: info, learnAnalyzedAt: new Date() } }),
      prisma.post.updateMany({ where: { id: { in: postIds } }, data: { learnedAt: new Date() } }),
    ]);
    return learnState(site.id);
  });

  app.post<{ Params: { id: string } }>("/api/sites/:id/learn/dismiss", async (request, reply) => {
    const { count } = await prisma.site.updateMany({ where: { id: request.params.id }, data: { learnProposals: [] } });
    return count ? { ok: true } : reply.code(404).send({ error: "Website nicht gefunden" });
  });

  // --- Eigener Text: fertigen Text uebernehmen, KI ergaenzt nur die SEO-Angaben ------
  app.post<{ Params: { siteId: string } }>("/api/sites/:siteId/own-posts", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.siteId }, select: { id: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    let text = "";
    let title = "";
    let keyword = "";
    let file: { filename: string; data: Buffer } | undefined;
    try {
      for await (const part of request.parts()) {
        if (part.type === "field") {
          const value = typeof part.value === "string" ? part.value : "";
          if (part.fieldname === "text") text = value.slice(0, 300_000);
          else if (part.fieldname === "title") title = value.trim().slice(0, 200);
          else if (part.fieldname === "focusKeyword") keyword = value.trim().slice(0, 120);
        } else if (part.fieldname === "file") {
          file = { filename: part.filename, data: await part.toBuffer() };
        }
      }
    } catch (error) {
      if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") return reply.code(413).send({ error: "Datei ist groesser als 25 MB" });
      throw error;
    }
    if (!file && !text.trim()) return reply.code(400).send({ error: "Bitte einen Text einfügen oder eine Datei (Markdown, Word, HTML, Text) wählen." });
    const ext = (file?.filename ?? "").toLowerCase().split(".").pop() ?? "";
    if (file && !["md", "markdown", "txt", "html", "htm", "docx"].includes(ext)) return reply.code(400).send({ error: "Dateityp nicht unterstützt. Erlaubt: .md, .txt, .html, .docx." });
    let parsed;
    try {
      const raw = file && ext !== "docx" ? file.data.toString("utf8") : text;
      parsed = await ownTextToHtml({ format: ownFormat(file?.filename, raw), ...(file?.filename && ext === "docx" ? { docx: file.data } : { text: raw }) });
    } catch (error) {
      return reply.code(400).send({ error: `Der Text konnte nicht gelesen werden: ${error instanceof Error ? error.message : String(error)}` });
    }
    const plain = stripHtml(parsed.html);
    if (plain.length < 300) return reply.code(400).send({ error: "Der Text ist zu kurz für einen Beitrag (mindestens etwa 300 Zeichen)." });
    const finalTitle = (title || parsed.title || plain.slice(0, 80)).slice(0, 200);
    const post = await prisma.$transaction(async (tx) => {
      const submission = await tx.submission.create({ data: { siteId: site.id, note: `Eigener Text: ${finalTitle}`.slice(0, 300), status: "ANALYZED" } });
      await tx.document.create({
        data: { submissionId: submission.id, filename: (file?.filename ?? "Eigener Text").slice(0, 255), mimeType: "text/html", sizeBytes: Buffer.byteLength(parsed.html), storageKey: await storage.save(Buffer.from(parsed.html, "utf8")), extractedText: parsed.html },
      });
      const topic = await tx.topic.create({ data: { submissionId: submission.id, title: finalTitle, angle: "Eigener Text des Autors", summary: plain.slice(0, 600), keyFacts: [], keywords: keyword ? [keyword] : [] } });
      return tx.post.create({ data: { siteId: site.id, topicId: topic.id, source: "own", title: finalTitle } });
    });
    return reply.code(201).send({ id: post.id });
  });

  // --- Themencluster ---------------------------------------------------------
  const clusterState = async (siteId: string) => {
    const site = await prisma.site.findUnique({ where: { id: siteId }, select: { clusterAnalyzedAt: true, clusterInfo: true, baseUrl: true, portfolio: true } });
    if (!site) return undefined;
    const clusters = await prisma.topicCluster.findMany({ where: { siteId }, orderBy: { position: "asc" } });
    return { analyzedAt: site.clusterAnalyzedAt, info: site.clusterInfo, running: clusterRuns.has(siteId), canAnalyze: Boolean(site.baseUrl.trim() || site.portfolio.trim()), clusters };
  };
  const clusterRuns = new Set<string>();

  app.get<{ Params: { id: string } }>("/api/sites/:id/clusters", async (request, reply) => {
    const state = await clusterState(request.params.id);
    return state ?? reply.code(404).send({ error: "Website nicht gefunden" });
  });

  app.post<{ Params: { id: string } }>("/api/sites/:id/clusters/analyze", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { id: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (clusterRuns.has(site.id)) return reply.code(409).send({ error: "Die Analyse läuft bereits." });
    clusterRuns.add(site.id);
    try {
      await analyzeClusters({ prisma, ai, storage, fetcher, searchConsole } as never, site.id);
    } catch (error) {
      return reply.code(502).send({ error: `Die Analyse ist fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      clusterRuns.delete(site.id);
    }
    return clusterState(site.id);
  });

  // Uebernimmt ein fehlendes Unterthema (oder die fehlende Hauptseite) eines Clusters als Themenidee.
  app.post<{ Params: { id: string; index: string } }>("/api/clusters/:id/gaps/:index/idea", async (request, reply) => {
    const cluster = await prisma.topicCluster.findUnique({ where: { id: request.params.id } });
    if (!cluster) return reply.code(404).send({ error: "Themencluster nicht gefunden" });
    const gaps = (Array.isArray(cluster.gaps) ? cluster.gaps : []) as unknown as ClusterGap[];
    const index = Number(request.params.index);
    const gap = Number.isInteger(index) ? gaps[index] : undefined;
    if (!gap) return reply.code(404).send({ error: "Thema nicht gefunden" });
    if (gap.ideaId) return reply.code(409).send({ error: "Dieses Thema ist schon als Idee gemerkt." });
    const idea = await prisma.topicIdea.create({
      data: {
        siteId: cluster.siteId,
        origin: "cluster",
        title: gap.title.slice(0, 200),
        keyword: gap.keyword.slice(0, 120),
        area: (cluster.area || cluster.name).slice(0, 80),
        urgency: "medium",
        whyNow: `${gap.pillar ? "Hauptseite" : "Unterthema"} im Themencluster „${cluster.name}“${gap.why ? `: ${gap.why}` : ""}`.slice(0, 600),
        angle: gap.angle.slice(0, 500),
      },
    });
    const updated = gaps.map((g, i) => (i === index ? { ...g, ideaId: idea.id } : g));
    await prisma.topicCluster.update({ where: { id: cluster.id }, data: { gaps: updated as never } });
    return reply.code(201).send(idea);
  });

  // Auffindbarkeit fuer Suchmaschinen und KI-Crawler: liest nur oeffentliche Seiten der Website (robots.txt, Sitemap, neuester Beitrag).
  app.post<{ Params: { id: string } }>("/api/sites/:id/visibility", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { baseUrl: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.baseUrl.trim()) return reply.code(400).send({ error: "Bei der Website ist keine Adresse eingetragen." });
    try {
      return await checkSiteVisibility(site.baseUrl, fetcher);
    } catch (error) {
      return reply.code(502).send({ error: `Die Prüfung ist fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}` });
    }
  });

  // Prueft die Verbindung zur Search Console fuer die Property dieser Website.
  app.post<{ Params: { id: string } }>("/api/sites/:id/gsc/test", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { gscProperty: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.gscProperty) return reply.code(400).send({ error: "Bei der Website ist keine Search-Console-Property eingetragen (unter „Websites“)." });
    if (!searchConsole?.configured()) return reply.code(409).send({ error: "Es wurde kein Schlüssel gefunden. Lege die JSON-Datei des Dienstkontos in den Ordner „secrets“ und starte neu." });
    try {
      const periods = demandPeriods();
      const rows = await searchConsole.queries(site.gscProperty, ...periods.current);
      return { ok: true, queries: rows.length, impressions: rows.reduce((sum, r) => sum + r.impressions, 0) };
    } catch (error) {
      return reply.code(502).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/scout/ideas/:id/dismiss", async (request, reply) => {
    const { count } = await prisma.topicIdea.updateMany({ where: { id: request.params.id }, data: { dismissed: true } });
    return count ? { ok: true } : reply.code(404).send({ error: "Themenidee nicht gefunden" });
  });

  // Macht aus einer Themenidee einen Beitrag: Anlass, Blickwinkel und Quellen gehen als Ausgangsmaterial in die Recherche.
  // Markiert eine Idee als umgesetzt (z. B. weil der Beitrag ausserhalb des Tools entstanden ist) oder nimmt die Markierung zurueck.
  app.post<{ Params: { id: string } }>("/api/scout/ideas/:id/done", async (request, reply) => {
    const body = z.object({ done: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Ungültige Eingabe" });
    const { count } = await prisma.topicIdea.updateMany({ where: { id: request.params.id }, data: { doneAt: body.data.done ? new Date() : null } });
    return count ? { ok: true } : reply.code(404).send({ error: "Themenidee nicht gefunden" });
  });

  app.post<{ Params: { id: string } }>("/api/scout/ideas/:id/post", async (request, reply) => {
    const idea = await prisma.topicIdea.findUnique({ where: { id: request.params.id } });
    if (!idea) return reply.code(404).send({ error: "Themenidee nicht gefunden" });
    if (idea.postId) return reply.code(409).send({ error: "Aus dieser Idee wurde bereits ein Beitrag erstellt." });
    const sources = Array.isArray(idea.sources) ? (idea.sources as { title?: string; url?: string }[]).filter((s) => s && typeof s.url === "string") : [];
    const post = await prisma.$transaction(async (tx) => {
      const submission = await tx.submission.create({ data: { siteId: idea.siteId, note: `Themenidee: ${idea.title}`.slice(0, 300), status: "ANALYZED" } });
      const topic = await tx.topic.create({
        data: {
          submissionId: submission.id,
          title: idea.title,
          angle: idea.angle || "Aktuelles Thema verständlich einordnen und Handlungsempfehlungen geben",
          summary: [idea.origin === "own" ? "Eigener Themenvorschlag des Nutzers." : `Anlass: ${idea.whyNow}`, sources.length ? `Erste Quellen:\n${sources.map((s) => `- ${s.title || s.url}: ${s.url}`).join("\n")}` : ""].filter(Boolean).join("\n\n"),
          keyFacts: [],
          keywords: idea.keyword ? [idea.keyword] : [],
        },
      });
      const created = await tx.post.create({ data: { siteId: idea.siteId, topicId: topic.id } });
      await tx.topicIdea.update({ where: { id: idea.id }, data: { postId: created.id } });
      return created;
    });
    return reply.code(201).send(post);
  });

  // --- SEO-Potenziale (Search Console) ---------------------------------------
  app.post<{ Params: { id: string } }>("/api/sites/:id/seo-potential", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { baseUrl: true, gscProperty: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.baseUrl) return reply.code(400).send({ error: "Für die Website ist keine Adresse hinterlegt" });
    if (!site.gscProperty) return reply.code(400).send({ error: "Bei der Website ist keine Search-Console-Property eingetragen (unter „Websites“)." });
    if (!searchConsole?.configured()) return reply.code(409).send({ error: "Es wurde kein Search-Console-Schlüssel gefunden (Ordner „secrets“)." });
    try {
      const periods = demandPeriods();
      const [posts, now, previous, queries] = await Promise.all([
        fetchAllSitePosts(site.baseUrl, 10, fetcher),
        searchConsole.pageStats(site.gscProperty, ...periods.current),
        searchConsole.pageStats(site.gscProperty, ...periods.previous),
        searchConsole.pageQueries(site.gscProperty, ...periods.current),
      ]);
      const seoPosts = posts.map((p) => ({ id: p.id, title: p.title, url: p.url }));
      const items = analyzeSeoPotential({ posts: seoPosts, now, previous, queries });
      const overview = seoOverview(seoPosts, now);
      return {
        period: periods.current,
        pagesAnalyzed: now.length,
        postsKnown: posts.length,
        matchedPages: overview.matchedPages,
        unmatchedPages: overview.unmatchedPages,
        impressions: overview.impressions,
        relaxed: seoThresholds(overview.impressions).relaxed,
        overview: overview.rows.slice(0, 25),
        items,
      };
    } catch (error) {
      return reply.code(502).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // --- Rueckwaerts-Verlinkung -------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/sites/:id/backlinks", async (request, reply) => {
    const body = z.object({ wpPostId: z.number().int().positive() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Ungültige Eingabe" });
    const site = await prisma.site.findUnique({ where: { id: request.params.id } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!site.baseUrl) return reply.code(400).send({ error: "Für die Website ist keine Adresse hinterlegt" });
    useUsageContext({ siteId: site.id });
    let target;
    try {
      target = await fetchSitePost(site.baseUrl, body.data.wpPostId, fetcher);
    } catch (error) {
      return reply.code(502).send({ error: `Beitrag konnte nicht geladen werden: ${error instanceof Error ? error.message : String(error)}` });
    }
    const targetKey = urlKey(target.url);
    const words = [...new Set(target.title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 5))].slice(0, 4);
    const found = new Map<number, { id: number; title: string; url: string }>();
    for (const search of [target.title, words.join(" ")].filter((q) => q.trim())) {
      try {
        for (const p of await fetchSitePosts(site.baseUrl, { search, count: 10 }, fetcher)) if (p.url && urlKey(p.url) !== targetKey && !found.has(p.id)) found.set(p.id, p);
      } catch {
        /* Suche nicht moeglich: mit dem arbeiten, was da ist */
      }
    }
    const candidates: { id: number; title: string; url: string; html: string; text: string }[] = [];
    for (const p of [...found.values()].slice(0, 8)) {
      try {
        const full = await fetchSitePost(site.baseUrl, p.id, fetcher);
        // Beitraege, die den Zielbeitrag schon verlinken, scheiden aus.
        const links = [...full.html.matchAll(/href="([^"]+)"/g)].map((m) => urlKey((m[1] ?? "").replace(/&amp;/g, "&")));
        if (links.includes(targetKey)) continue;
        candidates.push({ id: p.id, title: p.title, url: p.url, html: full.html, text: stripHtml(full.html) });
      } catch {
        /* einzelner Beitrag nicht ladbar */
      }
    }
    if (candidates.length === 0) return { target: { title: target.title, url: target.url }, checked: 0, suggestions: [] };

    let result;
    try {
      result = await ai.suggestBacklinks({
        site: { name: site.name, language: site.language, audience: site.audience, tone: site.tone, styleGuide: site.styleGuide },
        target: { title: target.title, url: target.url, text: stripHtml(target.html) },
        candidates: candidates.map((c) => ({ title: c.title, url: c.url, text: c.text })),
      });
    } catch (error) {
      return reply.code(502).send({ error: `Vorschläge nicht möglich: ${explainAiError(error)}` });
    }
    const origin = site.baseUrl.replace(/\/+$/, "");
    const used = new Set<number>();
    const suggestions = [];
    for (const s of result.suggestions.sort((a, b) => b.relevance - a.relevance)) {
      const c = candidates[s.candidate];
      if (!c || used.has(s.candidate) || s.relevance < 6) continue;
      const sentence = sanitizePostHtml(`<p>${s.sentenceHtml}</p>`).replace(/^<p>/, "").replace(/<\/p>\s*$/, "").trim();
      const hrefs = [...sentence.matchAll(/href="([^"]+)"/g)].map((m) => urlKey((m[1] ?? "").replace(/&amp;/g, "&")));
      if (!sentence || hrefs.length !== 1 || hrefs[0] !== targetKey) continue; // genau ein Link, und zwar auf den Zielbeitrag
      used.add(s.candidate);
      const needle = s.afterText.trim().toLowerCase().slice(0, 50);
      const located = needle.length >= 12 && c.text.toLowerCase().includes(needle);
      const builder = detectPageBuilder(c.html) ?? null;
      suggestions.push({
        wpPostId: c.id,
        title: c.title,
        url: c.url,
        editUrl: `${origin}/wp-admin/post.php?post=${c.id}&action=${builder === "Elementor" ? "elementor" : "edit"}`,
        builder,
        anchor: s.anchor,
        sentenceHtml: sentence,
        placement: located ? `Nach dem Absatz, der beginnt mit „${s.afterText.trim()}“` : "Am Ende des thematisch passenden Abschnitts",
        reason: s.reason,
        relevance: s.relevance,
      });
    }
    return { target: { title: target.title, url: target.url }, checked: candidates.length, suggestions };
  });

  // --- Titelvorschlaege -------------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/posts/:id/titles", async (request, reply) => {
    const post = await prisma.post.findUnique({ where: { id: request.params.id }, include: { site: true } });
    if (!post) return reply.code(404).send({ error: "Beitrag nicht gefunden" });
    if (post.status !== "DRAFT_READY" || !post.contentHtml) return reply.code(409).send({ error: "Der Entwurf ist noch nicht fertig." });
    useUsageContext({ postId: post.id, siteId: post.siteId });
    let result;
    try {
      result = await ai.suggestTitles({
        site: { name: post.site.name, language: post.site.language, audience: post.site.audience, tone: post.site.tone, styleGuide: post.site.styleGuide },
        title: post.title ?? "",
        focusKeyword: post.focusKeyword ?? "",
        excerpt: post.excerpt ?? "",
        text: stripHtml(post.contentHtml),
      });
    } catch (error) {
      return reply.code(502).send({ error: `Titelvorschläge nicht möglich: ${explainAiError(error)}` });
    }
    const keyword = post.focusKeyword ?? "";
    return {
      titles: result.titles.map((t) => ({ title: t.title.trim().slice(0, 120), note: t.note, length: t.title.trim().length, hasKeyword: keywordInText(t.title, keyword) })),
    };
  });

  // --- Text nachschaerfen (KI nach Anweisung) ---------------------------------
  const FOOTER_RE = /\n?<p><em>Stand:[\s\S]*?<\/em><\/p>\s*$/;

  app.post<{ Params: { id: string } }>("/api/posts/:id/refine", async (request, reply) => {
    const body = z.object({ instruction: z.string().trim().min(3).max(1500) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Bitte kurz beschreiben, was geändert werden soll (mindestens 3 Zeichen)." });
    const post = await prisma.post.findUnique({ where: { id: request.params.id }, include: { site: true } });
    if (!post) return reply.code(404).send({ error: "Beitrag nicht gefunden" });
    if (post.status !== "DRAFT_READY" || !post.contentHtml) return reply.code(409).send({ error: "Der Entwurf ist noch nicht fertig." });
    useUsageContext({ postId: post.id, siteId: post.siteId });
    const footerStamp = post.contentHtml.match(FOOTER_RE)?.[0] ?? "";
    let current = post.contentHtml.replace(FOOTER_RE, "");
    // Der feste Schlussabsatz der Website gehoert nicht zum Text, den die KI sieht.
    const closing = siteClosing(post.site);
    let footer = footerStamp;
    if (closing && current.trimEnd().endsWith(closing)) {
      current = current.trimEnd().slice(0, -closing.length).trimEnd();
      footer = `\n${closing}${footerStamp}`;
    }
    // Vom Redakteur ausdruecklich genannte Adressen duerfen verlinkt werden (z. B. "Link auf beispiel-schulung.net einfuegen").
    const named = namedTargets(body.data.instruction);
    const instruction = named.urls.length ? `${body.data.instruction}\n\n[Systemhinweis: Der Redakteur nennt diese Adressen; sie dürfen im Text verlinkt werden: ${named.urls.join(", ")}]` : body.data.instruction;
    let result;
    try {
      result = await ai.refine({
        site: { name: post.site.name, language: post.site.language, audience: post.site.audience, tone: post.site.tone, styleGuide: post.site.styleGuide },
        title: post.title ?? "",
        focusKeyword: post.focusKeyword ?? "",
        contentHtml: current,
        instruction,
      });
    } catch (error) {
      return reply.code(502).send({ error: `Überarbeitung nicht möglich: ${explainAiError(error)}` });
    }
    // Es duerfen nur Links bleiben, die schon im Text standen (und die Linkregeln erfuellen).
    const existing = [...current.matchAll(/href="([^"]+)"/g)].map((m) => (m[1] ?? "").replace(/&amp;/g, "&"));
    const stored = post.competition as { pages?: { url: string }[] } | null;
    const competitorHosts = (stored?.pages ?? []).flatMap((p) => {
      try {
        return [new URL(p.url).hostname.toLowerCase().replace(/^www\./, "")];
      } catch {
        return [];
      }
    });
    const html = applyLinkPolicy(unwrapLinksNotIn(sanitizePostHtml(result.contentHtml), existing, named.hosts), post.site.baseUrl, existing, { generalAllowed: existing, allowedHosts: named.hosts, blockedHosts: competitorHosts.filter((h) => !named.hosts.includes(h)), blockedUrls: selfUrls(post.site.baseUrl, post.revisionSource as { url?: string; wpPostId?: number } | null) });
    if (html.length < current.length * 0.3) return reply.code(422).send({ error: "Die KI hat den Text stark gekürzt – die Änderung wurde nicht übernommen. Bitte die Anweisung genauer fassen." });
    const log = (Array.isArray(post.refineLog) ? post.refineLog : []).filter((x): x is string => typeof x === "string");
    await prisma.post.update({ where: { id: post.id }, data: { previousContentHtml: post.contentHtml, contentHtml: `${sanitizePostHtml(autoLinkNorms(html))}${footer}`, refineLog: [...log, body.data.instruction.slice(0, 300)].slice(-20) } });
    return { note: result.note };
  });

  app.post<{ Params: { id: string } }>("/api/posts/:id/refine/undo", async (request, reply) => {
    const post = await prisma.post.findUnique({ where: { id: request.params.id }, select: { id: true, previousContentHtml: true } });
    if (!post) return reply.code(404).send({ error: "Beitrag nicht gefunden" });
    if (!post.previousContentHtml) return reply.code(409).send({ error: "Es gibt nichts rückgängig zu machen." });
    await prisma.post.update({ where: { id: post.id }, data: { contentHtml: post.previousContentHtml, previousContentHtml: null } });
    return { ok: true };
  });

  // --- Kostenuebersicht ---------------------------------------------------------
  const round = (n: number, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;

  function summarize(rows: { step: string; inputTokens: number; outputTokens: number; webSearches: number; costUsd: number }[]) {
    const byStep = new Map<string, { step: string; label: string; calls: number; inputTokens: number; outputTokens: number; webSearches: number; costUsd: number }>();
    for (const r of rows) {
      const e = byStep.get(r.step) ?? { step: r.step, label: STEP_LABELS[r.step] ?? r.step, calls: 0, inputTokens: 0, outputTokens: 0, webSearches: 0, costUsd: 0 };
      e.calls++;
      e.inputTokens += r.inputTokens;
      e.outputTokens += r.outputTokens;
      e.webSearches += r.webSearches;
      e.costUsd += r.costUsd;
      byStep.set(r.step, e);
    }
    const steps = [...byStep.values()].sort((a, b) => b.costUsd - a.costUsd).map((e) => ({ ...e, costUsd: round(e.costUsd) }));
    return { steps, costUsd: round(rows.reduce((sum, r) => sum + r.costUsd, 0)) };
  }

  const prices = { inputPerMTok: config.AI_PRICE_INPUT_PER_MTOK, outputPerMTok: config.AI_PRICE_OUTPUT_PER_MTOK, searchPer1000: config.AI_PRICE_SEARCH_PER_1000, imageUsd: config.IMAGE_COST_USD };

  app.get<{ Querystring: { days?: string } }>("/api/usage", async (request) => {
    const days = Math.min(Math.max(Number.parseInt(request.query.days ?? "30", 10) || 0, 0), 3650);
    const since = days > 0 ? new Date(Date.now() - days * 86_400_000) : undefined;
    const rows = await prisma.aiUsage.findMany({ where: since ? { createdAt: { gte: since } } : {}, orderBy: { createdAt: "desc" } });
    const all = summarize(rows);

    const siteNames = new Map((await prisma.site.findMany({ select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    const bySiteMap = new Map<string, number>();
    for (const r of rows) bySiteMap.set(r.siteId ?? "", (bySiteMap.get(r.siteId ?? "") ?? 0) + r.costUsd);
    const bySite = [...bySiteMap.entries()].map(([id, cost]) => ({ siteId: id, name: siteNames.get(id) ?? "(gelöschte oder keine Website)", costUsd: round(cost) })).sort((a, b) => b.costUsd - a.costUsd);

    const perPost = new Map<string, { cost: number; last: Date }>();
    for (const r of rows) {
      if (!r.postId) continue;
      const e = perPost.get(r.postId) ?? { cost: 0, last: r.createdAt };
      e.cost += r.costUsd;
      if (r.createdAt > e.last) e.last = r.createdAt;
      perPost.set(r.postId, e);
    }
    const recentIds = [...perPost.entries()].sort((a, b) => b[1].last.getTime() - a[1].last.getTime()).slice(0, 20);
    const titles = new Map((await prisma.post.findMany({ where: { id: { in: recentIds.map(([id]) => id) } }, select: { id: true, title: true, topic: { select: { title: true } } } })).map((p) => [p.id, p.title ?? p.topic.title]));
    const postCosts = [...perPost.values()].map((p) => p.cost);

    return {
      days,
      prices,
      totals: {
        costUsd: all.costUsd,
        calls: rows.length,
        webSearches: rows.reduce((n, r) => n + r.webSearches, 0),
        images: rows.filter((r) => r.step === "image_generate").length,
        posts: perPost.size,
        avgPerPostUsd: postCosts.length ? round(postCosts.reduce((a, b) => a + b, 0) / postCosts.length) : 0,
      },
      steps: all.steps,
      bySite,
      recentPosts: recentIds.map(([id, v]) => ({ postId: id, title: titles.get(id) ?? "(gelöschter Beitrag)", costUsd: round(v.cost), lastAt: v.last })),
    };
  });

  app.get<{ Params: { id: string } }>("/api/posts/:id/usage", async (request) => {
    const rows = await prisma.aiUsage.findMany({ where: { postId: request.params.id } });
    return { ...summarize(rows), calls: rows.length };
  });

  app.get("/api/posts", async () =>
    prisma.post.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, status: true, title: true, error: true, createdAt: true, wpPostId: true, site: { select: { id: true, name: true } }, topic: { select: { submissionId: true } } },
    }),
  );

  app.get<{ Params: { id: string } }>("/api/posts/:id", async (request, reply) => {
    const post = await prisma.post.findUnique({
      where: { id: request.params.id },
      include: { site: { select: { id: true, name: true, baseUrl: true, labelAiImages: true } }, topic: { select: { id: true, title: true, submissionId: true } }, image: true },
    });
    if (!post) return reply.code(404).send({ error: "Beitrag nicht gefunden" });
    const seo = post.status === "DRAFT_READY"
      ? seoChecks({ title: post.title ?? "", slug: post.slug ?? "", metaDescription: post.metaDescription ?? "", focusKeyword: post.focusKeyword ?? "", contentHtml: post.contentHtml ?? "" })
      : [];
    const { image, revisionSource, previousContentHtml, ...rest } = post;
    const rev = revisionSource as { wpPostId?: number; title?: string; url?: string; instructions?: string; builder?: string; searchQueries?: number } | null;
    const revisionOf = rev ? { wpPostId: rev.wpPostId ?? 0, title: rev.title ?? "", url: rev.url ?? "", instructions: rev.instructions ?? "", builder: rev.builder ?? null, searchQueries: rev.searchQueries ?? null } : null;
    return { ...rest, revisionOf, canUndoRefine: Boolean(previousContentHtml), image: image ? publicImage(image) : null, seoChecks: seo };
  });

  app.put<{ Params: { id: string } }>("/api/posts/:id", async (request, reply) => {
    const body = postUpdateSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Ungueltige Eingabe", details: body.error.flatten() });
    const { slug, contentHtml, ...rest } = body.data;
    const existing = await prisma.post.findUnique({ where: { id: request.params.id }, select: { status: true } });
    if (!existing) return reply.code(404).send({ error: "Beitrag nicht gefunden" });
    if (existing.status !== "DRAFT_READY") return reply.code(409).send({ error: "Beitrag kann nur im Status Entwurf bearbeitet werden" });
    return prisma.post.update({
      where: { id: request.params.id },
      data: { ...rest, ...(slug !== undefined && { slug: slugify(slug) }), ...(contentHtml !== undefined && { contentHtml: sanitizePostHtml(contentHtml) }) },
    });
  });

  /**
   * Verlegt einen noch nicht an WordPress gesendeten Beitrag samt Upload (und den uebrigen Beitraegen daraus) auf eine andere Website.
   * Disclaimer, Schlussabsatz und Datum werden fuer die neue Website neu gesetzt; WordPress-Verknuepfungen (Kategorien, Mediathek) werden geleert.
   * Der Text selbst bleibt unveraendert (Stil der neuen Website: per KI-Nachschaerfung anpassen).
   */
  app.post<{ Params: { id: string } }>("/api/posts/:id/site", async (request, reply) => {
    const body = z.object({ siteId: z.string().min(1) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Bitte eine Website wählen." });
    const post = await prisma.post.findUnique({ where: { id: request.params.id }, include: { site: true, topic: { select: { submissionId: true } } } });
    if (!post) return reply.code(404).send({ error: "Beitrag nicht gefunden" });
    if (post.siteId === body.data.siteId) return reply.code(409).send({ error: "Der Beitrag gehört bereits zu dieser Website." });
    const target = await prisma.site.findUnique({ where: { id: body.data.siteId } });
    if (!target) return reply.code(404).send({ error: "Website nicht gefunden" });
    const siblings = await prisma.post.findMany({ where: { topic: { submissionId: post.topic.submissionId } }, include: { site: true } });
    const blocked = siblings.find((x) => x.wpPostId || x.revisionSource || !["DRAFT_READY", "FAILED"].includes(x.status));
    if (blocked) {
      const why = blocked.wpPostId ? "wurde schon an WordPress gesendet" : blocked.revisionSource ? "ist eine Überarbeitung (gehört zu einem Beitrag der alten Website)" : "wird gerade erstellt";
      return reply.code(409).send({ error: `Ein Beitrag aus diesem Upload (${blocked.title ?? "ohne Titel"}) ${why}. Die Website lässt sich nur wechseln, solange kein Beitrag aus dem Upload gesendet, überarbeitet oder in Arbeit ist.` });
    }
    const footerRe = /\n?<p><em>Stand:[\s\S]*?<\/em><\/p>\s*$/;
    const warnings: string[] = [];
    await prisma.$transaction(async (tx) => {
      for (const sib of siblings) {
        let html = sib.contentHtml;
        if (html) {
          const stamp = html.match(footerRe)?.[0] ?? "";
          let body = html.replace(footerRe, "").trimEnd();
          const oldClosing = siteClosing(sib.site);
          const newClosing = siteClosing(target);
          if (oldClosing && body.endsWith(oldClosing)) body = `${body.slice(0, -oldClosing.length).trimEnd()}${newClosing ? `\n${newClosing}` : ""}`;
          else if (!oldClosing && newClosing) body = `${body}\n${newClosing}`;
          else if (oldClosing) warnings.push(`„${sib.title ?? "Beitrag"}“: Der Schlussabsatz der alten Website wurde nicht gefunden (vermutlich geändert) und bleibt unverändert.`);
          const date = stamp.match(/Stand: \d{2}\.\d{2}\.\d{4}\./)?.[0];
          const note = target.disclaimer.trim();
          const noteHtml = /<\/?[a-z][^>]*>/i.test(note) ? sanitizePostHtml(`<p>${note}</p>`).replace(/^<p>/, "").replace(/<\/p>\s*$/, "") : escapeHtml(note);
          html = `${body}\n<p><em>${[date ? escapeHtml(date) : "", noteHtml].filter(Boolean).join(" ")}</em></p>`;
        }
        await tx.post.update({ where: { id: sib.id }, data: { siteId: target.id, contentHtml: html, previousContentHtml: null, wpCategoryIds: [] } });
        await tx.postImage.updateMany({ where: { postId: sib.id }, data: { wpMediaId: null } });
        await tx.aiUsage.updateMany({ where: { postId: sib.id }, data: { siteId: target.id } });
      }
      await tx.submission.update({ where: { id: post.topic.submissionId }, data: { siteId: target.id } });
    });
    return { ok: true, moved: siblings.length, site: { id: target.id, name: target.name }, warnings };
  });

  app.post<{ Params: { id: string } }>("/api/posts/:id/regenerate", async (request, reply) => {
    const { count } = await prisma.post.updateMany({
      where: { id: request.params.id, status: { in: ["DRAFT_READY", "FAILED"] } },
      data: { status: "QUEUED", error: null },
    });
    return count ? { ok: true } : reply.code(409).send({ error: "Beitrag wird gerade erstellt oder wurde nicht gefunden" });
  });

  app.delete<{ Params: { id: string } }>("/api/posts/:id", async (request, reply) => {
    const { count } = await prisma.post.deleteMany({ where: { id: request.params.id } });
    return count ? reply.code(204).send() : reply.code(404).send({ error: "Beitrag nicht gefunden" });
  });

  // --- Beitragsbild ------------------------------------------------------------
  app.get("/api/features", async () => ({ imageGeneration: images?.name ?? null }));

  const loadReadyPost = async (id: string) => {
    const post = await prisma.post.findUnique({ where: { id }, include: { site: true, image: true } });
    if (!post) throw new HttpError(404, "Beitrag nicht gefunden");
    if (post.status !== "DRAFT_READY" || !post.title || !post.contentHtml) throw new HttpError(409, "Das Beitragsbild kann erst für einen fertigen Entwurf geplant werden.");
    return post;
  };

  // Schlaegt Bild-Prompt, Alt-Text und Bildunterschrift vor (ersetzt ein vorhandenes Bild nach Rueckfrage in der Oberflaeche).
  app.post<{ Params: { id: string } }>("/api/posts/:id/image/plan", async (request) => {
    const body = z.object({ style: z.enum(["illustration", "photo"]).optional() }).safeParse(request.body ?? {});
    if (!body.success) throw new HttpError(400, "Ungültiger Stil");
    const post = await loadReadyPost(request.params.id);
    useUsageContext({ postId: post.id, siteId: post.siteId });
    let plan;
    try {
      plan = await ai.planImage({
        site: { name: post.site.name, language: post.site.language, audience: post.site.audience, tone: post.site.tone, styleGuide: post.site.styleGuide },
        post: { title: post.title ?? "", excerpt: post.excerpt ?? "", focusKeyword: post.focusKeyword ?? "", text: stripHtml(post.contentHtml ?? "") },
        style: body.data.style,
        ...(post.site.imageStyleGuide.trim() ? { imageStyleGuide: post.site.imageStyleGuide.trim() } : {}),
        promptLanguage: config.IMAGE_PROMPT_LANGUAGE,
        recentPrompts: (await prisma.postImage.findMany({ where: { post: { siteId: post.siteId }, postId: { not: post.id }, prompt: { not: "" } }, orderBy: { updatedAt: "desc" }, take: 8, select: { prompt: true } })).map((i) => i.prompt),
      });
    } catch (error) {
      throw new HttpError(502, `Bildvorschlag nicht möglich: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (post.image?.storageKey) await storage.remove(post.image.storageKey);
    const data = { status: "PLANNED" as const, origin: "AI" as const, aiGenerated: true, error: null, style: plan.style, prompt: plan.prompt, altText: plan.altText, caption: plan.caption, searchQuery: plan.searchQuery, sourceNote: "", storageKey: null, mimeType: null, wpMediaId: null };
    return publicImage(await prisma.postImage.upsert({ where: { postId: post.id }, create: { postId: post.id, ...data }, update: data }));
  });

  app.put<{ Params: { id: string } }>("/api/posts/:id/image", async (request) => {
    const body = z
      .object({
        prompt: z.string().max(2000).optional(),
        altText: z.string().max(300).optional(),
        caption: z.string().max(300).optional(),
        style: z.enum(["illustration", "photo"]).optional(),
        sourceNote: z.string().max(500).optional(),
        aiGenerated: z.boolean().optional(),
      })
      .safeParse(request.body ?? {});
    if (!body.success) throw new HttpError(400, "Ungültige Eingabe");
    const image = await prisma.postImage.findUnique({ where: { postId: request.params.id } });
    if (!image) throw new HttpError(404, "Es gibt noch kein Beitragsbild.");
    // Die KI-Kennzeichnung eines selbst erzeugten Bildes laesst sich nicht abschalten.
    const { aiGenerated, ...rest } = body.data;
    return publicImage(await prisma.postImage.update({ where: { postId: request.params.id }, data: { ...rest, ...(image.origin === "UPLOAD" && aiGenerated !== undefined ? { aiGenerated } : {}) } }));
  });

  app.post<{ Params: { id: string } }>("/api/posts/:id/image/generate", async (request) => {
    if (!images) throw new HttpError(400, "Die Bildgenerierung ist nicht eingerichtet (IMAGE_PROVIDER in der .env). Der Prompt lässt sich trotzdem in einem anderen Bilddienst verwenden; das Ergebnis kann hochgeladen werden.");
    const image = await prisma.postImage.findUnique({ where: { postId: request.params.id } });
    if (!image || !image.prompt.trim()) throw new HttpError(409, "Bitte zuerst einen Bildvorschlag erstellen.");
    if (image.status === "QUEUED" || image.status === "GENERATING") throw new HttpError(409, "Das Bild wird bereits erzeugt.");
    return publicImage(await prisma.postImage.update({ where: { postId: request.params.id }, data: { status: "QUEUED", error: null } }));
  });

  app.post<{ Params: { id: string } }>("/api/posts/:id/image/upload", async (request) => {
    const post = await loadReadyPost(request.params.id);
    const fields: Record<string, string> = {};
    let file: Buffer | undefined;
    try {
      for await (const part of request.parts()) {
        if (part.type === "field") {
          if (typeof part.value === "string") fields[part.fieldname] = part.value;
        } else {
          file = await part.toBuffer();
        }
      }
    } catch (error) {
      if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw new HttpError(413, "Das Bild ist zu groß (höchstens 10 MB).");
      throw error;
    }
    if (!file) throw new HttpError(400, "Keine Bilddatei hochgeladen.");
    if (file.length > IMAGE_MAX_BYTES) throw new HttpError(413, "Das Bild ist zu groß (höchstens 10 MB).");
    const mime = sniffImage(file);
    if (!mime) throw new HttpError(400, "Nur PNG-, JPEG- und WebP-Bilder sind erlaubt.");
    const sourceNote = (fields["sourceNote"] ?? "").trim();
    if (sourceNote.length < 3) throw new HttpError(400, "Bitte Quelle und Lizenz des Bildes angeben (z. B. „Pexels, Pexels-Lizenz, Foto: Name“ oder „Eigenes Foto“).");
    const aiGenerated = fields["aiGenerated"] === "true";
    const data = aiGenerated ? markAsAiGenerated(file, "KI-generiert") : file;
    const key = await storage.save(data);
    if (post.image?.storageKey) await storage.remove(post.image.storageKey);
    const values = {
      status: "READY" as const,
      origin: "UPLOAD" as const,
      aiGenerated,
      error: null,
      storageKey: key,
      mimeType: mime,
      wpMediaId: null,
      sourceNote,
      altText: (fields["altText"] ?? post.image?.altText ?? "").slice(0, 300),
      caption: (fields["caption"] ?? post.image?.caption ?? "").slice(0, 300),
    };
    return publicImage(await prisma.postImage.upsert({ where: { postId: post.id }, create: { postId: post.id, prompt: "", ...values }, update: values }));
  });

  // --- Bildstudio: beliebiges Foto im Bildstil der Website umgestalten -------------
  app.post<{ Params: { id: string } }>("/api/sites/:id/image-restyle", async (request, reply) => {
    const site = await prisma.site.findUnique({ where: { id: request.params.id }, select: { id: true, imageStyleGuide: true } });
    if (!site) return reply.code(404).send({ error: "Website nicht gefunden" });
    if (!images) return reply.code(409).send({ error: "Es ist kein Bildanbieter eingerichtet (IMAGE_PROVIDER in der .env)." });
    if (!images.edit) return reply.code(409).send({ error: `Der Bildanbieter „${images.name}“ kann vorhandene Fotos nicht umgestalten. Dafür ist OpenAI nötig (IMAGE_PROVIDER=openai).` });
    if (!site.imageStyleGuide.trim()) return reply.code(400).send({ error: "Für diese Website ist noch kein Bildstil hinterlegt (Websites → Bearbeiten → Bildstil für Beitragsbilder)." });

    const fields: Record<string, string> = {};
    let file: Buffer | undefined;
    try {
      for await (const part of request.parts()) {
        if (part.type === "field") {
          if (typeof part.value === "string") fields[part.fieldname] = part.value;
        } else {
          file = await part.toBuffer();
        }
      }
    } catch (error) {
      if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") return reply.code(413).send({ error: "Das Foto ist zu groß (höchstens 10 MB)." });
      throw error;
    }
    if (!file) return reply.code(400).send({ error: "Kein Foto hochgeladen." });
    if (file.length > IMAGE_MAX_BYTES) return reply.code(413).send({ error: "Das Foto ist zu groß (höchstens 10 MB)." });
    if (!sniffImage(file)) return reply.code(400).send({ error: "Nur PNG-, JPEG- und WebP-Bilder sind erlaubt." });
    if (fields["confirmRights"] !== "true") return reply.code(400).send({ error: "Bitte bestätigen, dass auf dem Foto keine erkennbaren Personen zu sehen sind oder die Rechte vorliegen." });

    useUsageContext({ siteId: site.id });
    try {
      const prepared = await prepareForRestyle(file);
      const result = await images.edit({ image: prepared.data, mimeType: prepared.mimeType, prompt: restylePrompt(site.imageStyleGuide, fields["instruction"] ?? "") });
      recordUsage({ step: "image_restyle", model: images.name, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, webSearches: 0, fixedCostUsd: config.IMAGE_COST_USD });
      const marked = markAsAiGenerated(result.data, `KI-bearbeitet (${images.name})`);
      return { mimeType: result.mimeType, dataBase64: marked.toString("base64"), provider: images.name };
    } catch (error) {
      return reply.code(502).send({ error: `Das Foto konnte nicht umgestaltet werden: ${error instanceof Error ? error.message : String(error)}` });
    }
  });

  app.get<{ Params: { id: string } }>("/api/posts/:id/image/file", async (request, reply) => {
    const image = await prisma.postImage.findUnique({ where: { postId: request.params.id } });
    if (!image?.storageKey || !image.mimeType) return reply.code(404).send({ error: "Kein Bild vorhanden" });
    const data = await storage.load(image.storageKey);
    return reply.header("content-type", image.mimeType).header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").send(data);
  });

  app.delete<{ Params: { id: string } }>("/api/posts/:id/image", async (request, reply) => {
    const image = await prisma.postImage.findUnique({ where: { postId: request.params.id } });
    if (!image) return reply.code(404).send({ error: "Kein Beitragsbild vorhanden" });
    if (image.storageKey) await storage.remove(image.storageKey);
    await prisma.postImage.delete({ where: { postId: request.params.id } });
    return reply.code(204).send();
  });

  // --- Frontend -----------------------------------------------------------
  if (webDir && existsSync(webDir)) {
    app.register(fastifyStatic, { root: path.resolve(webDir) });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "Nicht gefunden" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}

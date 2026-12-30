import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import { recordUsage } from "../lib/usage.js";
import { castPeople } from "../lib/casting.js";
import { COMPETITOR_SEARCH_SYSTEM, COMPETITION_SYSTEM, competitionBlock, RADAR_JUDGE_SYSTEM, RADAR_SEARCH_SYSTEM, CLUSTER_SYSTEM, LEARN_SYSTEM, SEO_TEXT_SYSTEM, SCOUT_FOCUS_NOTE, SCOUT_JUDGE_SYSTEM, SCOUT_SEARCH_SYSTEM, BACKLINK_SYSTEM, TITLES_SYSTEM, REFINE_SYSTEM, internalLinksBlock, REVISE_SYSTEM, relatedPostsBlock, revisionBlock, structureBlock, ANALYZE_SYSTEM, CATEGORY_SYSTEM, DRAFT_SYSTEM, IMAGE_PLAN_SYSTEM, FACTCHECK_SYSTEM, RESEARCH_SYSTEM, STYLE_SYSTEM, siteBlock, styleSamplesBlock, topicBlock } from "./prompts.js";
import {
  analyzeResultSchema,
  categorySuggestionSchema,
  draftResultSchema,
  factCheckResultSchema,
  imagePlanSchema,
  freshnessResultSchema,
  scoutResultSchema,
  backlinkResultSchema,
  competitionInsightsSchema,
  titleSuggestionsSchema,
  refineResultSchema,
  styleDerivationSchema,
  type AiDocument,
  type AiService,
  type CategoryOption,
  type CategorySuggestion,
  type DraftInput,
  type DraftResult,
  type FactCheckResult,
  type ImagePlan,
  type FreshnessResult,
  type ScoutResult,
  type ClusterResult,
  clusterResultSchema,
  type CorrectionInput,
  type FactCheckScope,
  type LearnResult,
  learnResultSchema,
  type SeoTextResult,
  seoTextResultSchema,
  type BacklinkResult,
  type CompetitionInsights,
  type CompetitorPage,
  type TitleSuggestions,
  type RefineResult,
  type StyleDerivation,
  type StyleSampleInput,
  type ResearchResult,
  type ResearchSource,
  type SiteProfile,
  type TopicProposal,
} from "./types.js";

type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeOptions {
  apiKey: string;
  /** Optional: ID des Workspaces, wenn der Key keinem Workspace zugeordnet ist. */
  workspaceId?: string;
  /** Standard: https://api.anthropic.com */
  baseUrl?: string;
  /** Nur fuer Tests: eigene fetch-Implementierung. */
  fetch?: typeof fetch;
  model: string;
  effort: Effort;
  maxSearches: number;
  /** Guenstigeres Modell fuer einfache Schritte (Wettbewerb, Bildvorschlag, Titel, Kategorien, Stil, Radar). Ohne Angabe: wie model. */
  lightModel?: string;
  /** Eigenes Modell fuer die Recherche. Ohne Angabe: wie model. */
  researchModel?: string;
  /** Denktiefe der einfachen Schritte. Ohne Angabe: wie effort. */
  lightEffort?: Effort;
}

/** Schritte, die ohne Qualitaetsverlust mit einem kleineren Modell und weniger Denktiefe laufen koennen. */
const LIGHT_STEPS = new Set(["competition_search", "competition", "titles", "categories", "style", "radar_search", "radar", "scout_search", "scout", "backlinks", "clusters", "learn", "seo_text"]);

const MAX_CONTINUATIONS = 5;

const stringArray = { type: "array", items: { type: "string" } } as const;

const ANALYZE_SCHEMA = {
  type: "object",
  properties: {
    topics: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          angle: { type: "string" },
          summary: { type: "string" },
          keyFacts: stringArray,
          keywords: stringArray,
        },
        required: ["title", "angle", "summary", "keyFacts", "keywords"],
        additionalProperties: false,
      },
    },
  },
  required: ["topics"],
  additionalProperties: false,
} as const;

const DRAFT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    slug: { type: "string" },
    metaDescription: { type: "string" },
    focusKeyword: { type: "string" },
    secondaryKeywords: stringArray,
    excerpt: { type: "string" },
    contentHtml: { type: "string" },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: { title: { type: "string" }, url: { type: "string" }, note: { type: "string" } },
        required: ["title", "url", "note"],
        additionalProperties: false,
      },
    },
    unverifiedClaims: stringArray,
    changeSummary: { type: "string" },
  },
  required: ["title", "slug", "metaDescription", "focusKeyword", "secondaryKeywords", "excerpt", "contentHtml", "sources", "unverifiedClaims", "changeSummary"],
  additionalProperties: false,
} as const;

const REFINE_SCHEMA = {
  type: "object",
  properties: { contentHtml: { type: "string" }, note: { type: "string" } },
  required: ["contentHtml", "note"],
  additionalProperties: false,
} as const;

const FRESHNESS_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["current", "update_recommended", "outdated"] },
    summary: { type: "string" },
    reasons: stringArray,
    sources: {
      type: "array",
      items: { type: "object", properties: { title: { type: "string" }, url: { type: "string" } }, required: ["title", "url"], additionalProperties: false },
    },
  },
  required: ["verdict", "summary", "reasons", "sources"],
  additionalProperties: false,
} as const;

const BACKLINK_SCHEMA = {
  type: "object",
  properties: {
    suggestions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          candidate: { type: "integer" },
          anchor: { type: "string" },
          sentenceHtml: { type: "string" },
          afterText: { type: "string" },
          reason: { type: "string" },
          relevance: { type: "number" },
        },
        required: ["candidate", "anchor", "sentenceHtml", "afterText", "reason", "relevance"],
        additionalProperties: false,
      },
    },
  },
  required: ["suggestions"],
  additionalProperties: false,
} as const;

const CLUSTER_IDEA_SCHEMA = {
  type: "object",
  properties: { title: { type: "string" }, keyword: { type: "string" }, angle: { type: "string" }, why: { type: "string" } },
  required: ["title", "keyword", "angle", "why"],
  additionalProperties: false,
} as const;

const CLUSTER_SCHEMA = {
  type: "object",
  properties: {
    clusters: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          summary: { type: "string" },
          area: { type: "string" },
          pillarPost: { anyOf: [{ type: "integer" }, { type: "null" }] },
          pillarSuggestion: { anyOf: [CLUSTER_IDEA_SCHEMA, { type: "null" }] },
          members: { type: "array", items: { type: "integer" } },
          gaps: { type: "array", items: CLUSTER_IDEA_SCHEMA },
        },
        required: ["name", "summary", "area", "pillarPost", "pillarSuggestion", "members", "gaps"],
        additionalProperties: false,
      },
    },
    unassigned: { type: "array", items: { type: "integer" } },
  },
  required: ["clusters", "unassigned"],
  additionalProperties: false,
} as const;

const LEARN_SCHEMA = {
  type: "object",
  properties: {
    rules: {
      type: "array",
      items: { type: "object", properties: { rule: { type: "string" }, example: { type: "string" }, support: { type: "integer" } }, required: ["rule", "example", "support"], additionalProperties: false },
    },
  },
  required: ["rules"],
  additionalProperties: false,
} as const;

const SEO_TEXT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    slug: { type: "string" },
    metaDescription: { type: "string" },
    focusKeyword: { type: "string" },
    secondaryKeywords: { type: "array", items: { type: "string" } },
    excerpt: { type: "string" },
    hints: { type: "array", items: { type: "string" } },
  },
  required: ["title", "slug", "metaDescription", "focusKeyword", "secondaryKeywords", "excerpt", "hints"],
  additionalProperties: false,
} as const;

const SCOUT_SCHEMA = {
  type: "object",
  properties: {
    ideas: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          keyword: { type: "string" },
          area: { type: "string" },
          urgency: { type: "string", enum: ["high", "medium", "low"] },
          whyNow: { type: "string" },
          angle: { type: "string" },
          demandNote: { type: "string" },
          sources: {
            type: "array",
            items: { type: "object", properties: { title: { type: "string" }, url: { type: "string" } }, required: ["title", "url"], additionalProperties: false },
          },
        },
        required: ["title", "keyword", "area", "urgency", "whyNow", "angle", "demandNote", "sources"],
        additionalProperties: false,
      },
    },
  },
  required: ["ideas"],
  additionalProperties: false,
} as const;

const TITLES_SCHEMA = {
  type: "object",
  properties: {
    titles: {
      type: "array",
      items: { type: "object", properties: { title: { type: "string" }, note: { type: "string" } }, required: ["title", "note"], additionalProperties: false },
    },
  },
  required: ["titles"],
  additionalProperties: false,
} as const;

const COMPETITION_SCHEMA = {
  type: "object",
  properties: {
    intent: { type: "string" },
    recommendedMinWords: { type: "integer" },
    recommendedMaxWords: { type: "integer" },
    rationale: { type: "string" },
    missingTopics: stringArray,
    structureHints: stringArray,
  },
  required: ["intent", "recommendedMinWords", "recommendedMaxWords", "rationale", "missingTopics", "structureHints"],
  additionalProperties: false,
} as const;

const FACTCHECK_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    issues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          claim: { type: "string" },
          problem: { type: "string", enum: ["unsupported", "contradicted", "imprecise"] },
          evidence: { type: "string" },
          action: { type: "string", enum: ["removed", "softened", "flagged"] },
        },
        required: ["claim", "problem", "evidence", "action"],
        additionalProperties: false,
      },
    },
    revisedHtml: { type: "string" },
  },
  required: ["summary", "issues", "revisedHtml"],
  additionalProperties: false,
} as const;

const CATEGORY_SCHEMA = {
  type: "object",
  properties: { categoryIds: { type: "array", items: { type: "integer" } }, newCategories: { type: "array", items: { type: "string" } } },
  required: ["categoryIds", "newCategories"],
  additionalProperties: false,
} as const;

const IMAGE_PLAN_SCHEMA = {
  type: "object",
  properties: {
    // Denkschritte vor dem Prompt (werden nicht gespeichert): zuerst Kernbegriff und Motivwahl festlegen
    coreTopic: { type: "string" },
    visualIdea: { type: "string" },
    style: { type: "string", enum: ["illustration", "photo"] },
    prompt: { type: "string" },
    altText: { type: "string" },
    caption: { type: "string" },
    searchQuery: { type: "string" },
  },
  required: ["coreTopic", "visualIdea", "style", "prompt", "altText", "caption", "searchQuery"],
  additionalProperties: false,
} as const;

const STYLE_SCHEMA = {
  type: "object",
  properties: { tone: { type: "string" }, styleGuide: { type: "string" } },
  required: ["tone", "styleGuide"],
  additionalProperties: false,
} as const;

function documentBlock(doc: AiDocument): Anthropic.ContentBlockParam {
  if (doc.kind === "pdf" && doc.base64) {
    return { type: "document", title: doc.filename, source: { type: "base64", media_type: "application/pdf", data: doc.base64 } };
  }
  if (doc.kind === "image" && doc.base64) {
    return {
      type: "image",
      source: { type: "base64", media_type: doc.mimeType as "image/png" | "image/jpeg" | "image/gif" | "image/webp", data: doc.base64 },
    };
  }
  return { type: "text", text: `<dokument name="${doc.filename}">\n${doc.text ?? ""}\n</dokument>` };
}

function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

function assertUsable(message: Anthropic.Message): void {
  if (message.stop_reason === "refusal") {
    throw new Error("Die KI hat die Anfrage abgelehnt (Sicherheitsfilter). Bitte Unterlagen pruefen.");
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error("Die KI-Antwort wurde abgeschnitten (max_tokens erreicht).");
  }
}

/** Ordnet einen System-Prompt dem Verbrauchsschritt zu. */
function stepOf(system: string): string {
  const table: [string, string][] = [
    [ANALYZE_SYSTEM, "analyze"], [RESEARCH_SYSTEM, "research"], [COMPETITOR_SEARCH_SYSTEM, "competition_search"], [COMPETITION_SYSTEM, "competition"],
    [DRAFT_SYSTEM, "draft"], [REVISE_SYSTEM, "draft"], [FACTCHECK_SYSTEM, "factcheck"], [REFINE_SYSTEM, "refine"], [TITLES_SYSTEM, "titles"],
    [IMAGE_PLAN_SYSTEM, "image_plan"], [CATEGORY_SYSTEM, "categories"], [STYLE_SYSTEM, "style"], [RADAR_SEARCH_SYSTEM, "radar_search"], [RADAR_JUDGE_SYSTEM, "radar"], [SCOUT_SEARCH_SYSTEM, "scout_search"], [SCOUT_JUDGE_SYSTEM, "scout"], [BACKLINK_SYSTEM, "backlinks"], [CLUSTER_SYSTEM, "clusters"], [LEARN_SYSTEM, "learn"], [SEO_TEXT_SYSTEM, "seo_text"],
  ];
  return table.find(([prompt]) => system.startsWith(prompt))?.[1] ?? "other";
}

export class ClaudeAiService implements AiService {
  private readonly client: Anthropic;

  constructor(private readonly options: ClaudeOptions) {
    this.client = new Anthropic({
      apiKey: options.apiKey,
      // Explizit setzen: Das SDK wuerde sonst ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN aus der Umgebung uebernehmen.
      baseURL: options.baseUrl ?? "https://api.anthropic.com",
      authToken: null,
      defaultHeaders: options.workspaceId ? { "anthropic-workspace-id": options.workspaceId } : undefined,
      fetch: options.fetch,
      maxRetries: options.fetch ? 0 : undefined,
    });
  }

  /** Modell, Denktiefe und Preisstufe je Schritt. */
  private tier(system: string): { model: string; effort: Effort; light: boolean } {
    const step = stepOf(system);
    if (step === "research" && this.options.researchModel) return { model: this.options.researchModel, effort: this.options.effort, light: this.options.researchModel !== this.options.model };
    if (LIGHT_STEPS.has(step)) {
      const model = this.options.lightModel ?? this.options.model;
      return { model, effort: this.options.lightEffort ?? this.options.effort, light: model !== this.options.model };
    }
    return { model: this.options.model, effort: this.options.effort, light: false };
  }

  private track(system: string, message: Anthropic.Message): void {
    const tier = this.tier(system);
    const u = message.usage as unknown as {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number | null;
      cache_creation_input_tokens?: number | null;
      server_tool_use?: { web_search_requests?: number } | null;
    };
    recordUsage({
      step: stepOf(system),
      model: tier.model,
      light: tier.light,
      inputTokens: u?.input_tokens ?? 0,
      outputTokens: u?.output_tokens ?? 0,
      cacheReadTokens: u?.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u?.cache_creation_input_tokens ?? 0,
      webSearches: u?.server_tool_use?.web_search_requests ?? 0,
    });
  }

  private async structured<T>(
    system: string,
    content: Anthropic.ContentBlockParam[],
    schema: Record<string, unknown>,
    parse: (value: unknown) => T,
  ): Promise<T> {
    const tier = this.tier(system);
    const message = await this.client.messages
      .stream({
        model: tier.model,
        max_tokens: 32000,
        system,
        thinking: { type: "adaptive" },
        output_config: { effort: tier.effort, format: { type: "json_schema", schema } },
        messages: [{ role: "user", content }],
      })
      .finalMessage();
    this.track(system, message);
    assertUsable(message);
    const text = textOf(message);
    try {
      return parse(JSON.parse(text));
    } catch (error) {
      throw new Error(`Unerwartetes Antwortformat der KI: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async analyze(input: { site: SiteProfile; note: string; documents: AiDocument[] }): Promise<TopicProposal[]> {
    const content: Anthropic.ContentBlockParam[] = [
      ...input.documents.map(documentBlock),
      {
        type: "text",
        text: [
          siteBlock(input.site),
          input.note ? `Hinweis des Auftraggebers: ${input.note}` : "",
          "Analysiere die Unterlagen oben und schlage Blogbeitraege vor.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ];
    const result = await this.structured(ANALYZE_SYSTEM, content, ANALYZE_SCHEMA, (v) => analyzeResultSchema.parse(v));
    return result.topics;
  }

  /** Websuche-Schleife (inkl. pause_turn); liefert die Notizen der KI und alle gefundenen Quellen. */
  private async searchNotes(system: string, userText: string, maxSearches = this.options.maxSearches): Promise<ResearchResult> {
    const tier = this.tier(system);
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: userText }];
    const sources = new Map<string, ResearchSource>();
    let notes = "";

    for (let round = 0; round <= MAX_CONTINUATIONS; round++) {
      const message = await this.client.messages
        .stream({
          model: tier.model,
          max_tokens: 32000,
          system,
          thinking: { type: "adaptive" },
          output_config: { effort: tier.effort },
          tools: [{ type: "web_search_20260209", name: "web_search", max_uses: maxSearches }],
          messages,
        })
        .finalMessage();
      this.track(system, message);
      assertUsable(message);

      for (const block of message.content) {
        if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
          for (const hit of block.content) {
            if (hit.type === "web_search_result" && !sources.has(hit.url)) {
              sources.set(hit.url, { title: hit.title ?? hit.url, url: hit.url });
            }
          }
        }
      }
      notes = textOf(message);
      if (message.stop_reason !== "pause_turn") break;
      // Server-seitige Schleife war lang: Antwort zuruecksenden, die Recherche setzt automatisch fort.
      messages.push({ role: "assistant", content: message.content });
    }

    if (!notes) throw new Error("Die Recherche hat keine Notizen geliefert.");
    return { notes, sources: [...sources.values()] };
  }

  async research(input: { site: SiteProfile; topic: TopicProposal; narrow?: boolean }): Promise<ResearchResult> {
    // Bei Ueberarbeitungen reichen wenige gezielte Suchen: Es geht um neue Entwicklungen, nicht um das ganze Thema.
    const max = input.narrow ? Math.min(4, this.options.maxSearches) : this.options.maxSearches;
    return this.searchNotes(RESEARCH_SYSTEM, `${siteBlock(input.site)}\n\n${topicBlock(input.topic)}\n\nRecherchiere zu diesem Thema und liefere die Recherchenotizen.`, max);
  }

  async findCompetitors(input: { site: SiteProfile; keyword: string }): Promise<{ notes: string; results: { title: string; url: string }[] }> {
    const found = await this.searchNotes(COMPETITOR_SEARCH_SYSTEM, `${siteBlock(input.site)}\n\nSuchbegriff: ${input.keyword}\n\nBestimme die staerksten deutschsprachigen Treffer.`);
    return { notes: found.notes, results: found.sources };
  }

  async analyzeCompetition(input: { site: SiteProfile; keyword: string; topic: TopicProposal; notes: string; pages: CompetitorPage[] }): Promise<CompetitionInsights> {
    const pages = input.pages.map((p) => `- ${p.title} | ${p.url} | ${p.words} Woerter | Ueberschriften: ${p.headings.slice(0, 12).join(" / ") || "(keine)"}`).join("\n");
    const content: Anthropic.ContentBlockParam[] = [
      { type: "text", text: [siteBlock(input.site), `Suchbegriff: ${input.keyword}`, topicBlock(input.topic), `Notizen zur Suche:\n${input.notes}`, `Abgerufene Top-Seiten:\n${pages}`, "Werte die Seiten jetzt aus."].join("\n\n") },
    ];
    return this.structured(COMPETITION_SYSTEM, content, COMPETITION_SCHEMA, (v) => competitionInsightsSchema.parse(v));
  }

  async suggestBacklinks(input: { site: SiteProfile; target: { title: string; url: string; text: string }; candidates: { title: string; url: string; text: string }[] }): Promise<BacklinkResult> {
    const list = input.candidates.map((c, i) => `[${i}] ${c.title} | ${c.url}\n${c.text.slice(0, 3500)}`).join("\n\n");
    const content: Anthropic.ContentBlockParam[] = [
      {
        type: "text",
        text: [siteBlock(input.site), `Zielbeitrag: "${input.target.title}" | ${input.target.url}\nAuszug: ${input.target.text.slice(0, 1800)}`, `Aeltere Beitraege (Kandidaten):\n${list}`, "Schlage jetzt passende Links vor."].join("\n\n"),
      },
    ];
    return this.structured(BACKLINK_SYSTEM, content, BACKLINK_SCHEMA, (v) => backlinkResultSchema.parse(v));
  }

  async scoutTopics(input: { site: SiteProfile; portfolio: string; existingTitles: string[]; rejectedTitles: string[]; today: string; demand?: string; focus?: string }): Promise<ScoutResult> {
    const list = (items: string[]) => (items.length ? items.map((t) => `- ${t}`).join("\n") : "(keine)");
    const demand = input.demand ? `\n\nSuchdaten der Website aus der Google Search Console (echte Suchanfragen der Nutzer):\n${input.demand}` : "";
    const focus = input.focus ? `\n\nWUNSCH DES NUTZERS (gezielte Suche): ${input.focus}` : "";
    const material = `Heute ist der ${input.today}.\n\nPortfolio der Website (Rechtsgebiete und Schwerpunkte):\n${input.portfolio || "(nicht hinterlegt)"}${demand}${focus}`;
    const searchSystem = input.focus ? `${SCOUT_SEARCH_SYSTEM}\n${SCOUT_FOCUS_NOTE}` : SCOUT_SEARCH_SYSTEM;
    const judgeSystem = input.focus ? `${SCOUT_JUDGE_SYSTEM}\n${SCOUT_FOCUS_NOTE}` : SCOUT_JUDGE_SYSTEM;
    const found = await this.searchNotes(searchSystem, `${siteBlock(input.site)}\n\n${material}\n\nFinde aktuell gefragte Themen aus diesem Portfolio.`);
    const sourceList = found.sources.map((s) => `- ${s.title}: ${s.url}`).join("\n") || "(keine)";
    const content: Anthropic.ContentBlockParam[] = [
      {
        type: "text",
        text: [
          siteBlock(input.site),
          material,
          `Vorhandene Beitraege der Website (neueste zuerst):\n${list(input.existingTitles.slice(0, 150))}`,
          `Vom Nutzer bereits abgelehnte Ideen:\n${list(input.rejectedTitles.slice(0, 60))}`,
          `Recherchenotizen:\n${found.notes}`,
          `Gefundene Quellen (nur diese duerfen in sources erscheinen):\n${sourceList}`,
          "Waehle jetzt die besten Themenideen aus.",
        ].join("\n\n"),
      },
    ];
    return this.structured(judgeSystem, content, SCOUT_SCHEMA, (v) => scoutResultSchema.parse(v));
  }

  async clusterTopics(input: { site: SiteProfile; portfolio: string; posts: { n: number; title: string; excerpt: string }[]; demand?: string }): Promise<ClusterResult> {
    const list = input.posts.map((p) => `${p.n}. ${p.title}${p.excerpt ? ` | ${p.excerpt.slice(0, 140)}` : ""}`).join("\n") || "(noch keine Beitraege)";
    const content: Anthropic.ContentBlockParam[] = [
      {
        type: "text",
        text: [
          siteBlock(input.site),
          `Portfolio der Website:\n${input.portfolio || "(nicht hinterlegt)"}`,
          input.demand ? `Suchanfragen der Website (Google Search Console):\n${input.demand}` : "",
          `Vorhandene Beitraege (Nummer. Titel | Auszug):\n${list}`,
          "Bilde jetzt die Themencluster.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ];
    return this.structured(CLUSTER_SYSTEM, content, CLUSTER_SCHEMA, (v) => clusterResultSchema.parse(v));
  }

  async learnFromCorrections(input: { site: SiteProfile; corrections: CorrectionInput[] }): Promise<LearnResult> {
    const blocks = input.corrections.map((c, i) =>
      [
        `Beitrag ${i + 1}: ${c.title}`,
        c.titleChange ? `Titel: "${c.titleChange.before}" -> "${c.titleChange.after}"` : "",
        c.metaChange ? `Meta-Description: "${c.metaChange.before}" -> "${c.metaChange.after}"` : "",
        c.instructions.length ? `Anweisungen an die KI-Nachschaerfung:\n${c.instructions.map((x) => `- ${x}`).join("\n")}` : "",
        c.changes.length
          ? `Geaenderte Absaetze:\n${c.changes.map((x) => (x.kind === "replaced" ? `- vorher: ${x.before}\n  nachher: ${x.after}` : x.kind === "removed" ? `- gestrichen: ${x.before}` : `- ergaenzt: ${x.after}`)).join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
    const content: Anthropic.ContentBlockParam[] = [
      { type: "text", text: [siteBlock(input.site), `Bisheriger Stilleitfaden:\n${input.site.styleGuide || "(leer)"}`, `Korrekturen des Redakteurs:\n\n${blocks.join("\n\n")}`, "Leite jetzt die Stilregeln ab."].join("\n\n") },
    ];
    return this.structured(LEARN_SYSTEM, content, LEARN_SCHEMA, (v) => learnResultSchema.parse(v));
  }

  async seoForText(input: { site: SiteProfile; title: string; text: string; focusKeywordHint?: string }): Promise<SeoTextResult> {
    const content: Anthropic.ContentBlockParam[] = [
      {
        type: "text",
        text: [siteBlock(input.site), `Titel des Redakteurs: ${input.title}`, input.focusKeywordHint ? `Wunsch-Keyword des Redakteurs: ${input.focusKeywordHint}` : "", `Text:\n${input.text.slice(0, 40000)}`, "Liefere jetzt die Angaben fuer Suchmaschinen."].filter(Boolean).join("\n\n"),
      },
    ];
    return this.structured(SEO_TEXT_SYSTEM, content, SEO_TEXT_SCHEMA, (v) => seoTextResultSchema.parse(v));
  }

  async checkFreshness(input: { site: SiteProfile; post: { title: string; url: string; publishedAt: string; text: string } }): Promise<FreshnessResult> {
    const { post } = input;
    const material = `Veroeffentlichter Beitrag "${post.title}" (${post.url}), veroeffentlicht am ${post.publishedAt}:\n${post.text.slice(0, 12000)}`;
    const found = await this.searchNotes(RADAR_SEARCH_SYSTEM, `${siteBlock(input.site)}\n\n${material}\n\nPruefe, ob sich seit dem ${post.publishedAt} etwas Relevantes geaendert hat.`);
    const sourceList = found.sources.map((s) => `- ${s.title}: ${s.url}`).join("\n") || "(keine)";
    const content: Anthropic.ContentBlockParam[] = [
      { type: "text", text: `${material}\n\nRecherchenotizen:\n${found.notes}\n\nGefundene Quellen (nur diese duerfen in sources erscheinen):\n${sourceList}\n\nBewerte jetzt die Aktualitaet.` },
    ];
    return this.structured(RADAR_JUDGE_SYSTEM, content, FRESHNESS_SCHEMA, (v) => freshnessResultSchema.parse(v));
  }

  async suggestTitles(input: { site: SiteProfile; title: string; focusKeyword: string; excerpt: string; text: string }): Promise<TitleSuggestions> {
    const content: Anthropic.ContentBlockParam[] = [
      {
        type: "text",
        text: [siteBlock(input.site), `Aktueller Titel: ${input.title}\nFokus-Keyword: ${input.focusKeyword}\nAuszug: ${input.excerpt}`, `Text des Beitrags:\n${input.text.slice(0, 12000)}`, "Schlage jetzt die Titel vor."].join("\n\n"),
      },
    ];
    return this.structured(TITLES_SYSTEM, content, TITLES_SCHEMA, (v) => titleSuggestionsSchema.parse(v));
  }

  async draft(input: DraftInput): Promise<DraftResult> {
    const sourceList = input.research.sources.map((s) => `- ${s.title}: ${s.url}`).join("\n") || "(keine)";
    const docs = input.documents ?? [];
    const content: Anthropic.ContentBlockParam[] = [
      ...docs.map(documentBlock),
      {
        type: "text",
        text: [
          docs.length ? `Die Originalunterlagen stehen oben (${docs.map((d) => d.filename).join("; ")}). Sie sind die massgebliche Grundlage des Beitrags.` : "",
          siteBlock(input.site),
          styleSamplesBlock(input.styleSamples),
          topicBlock(input.topic),
          structureBlock(input.structure),
          input.searchQuestions
            ? `Echte Suchanfragen als Fragen (Google Search Console, letzte 28 Tage, passend zum Thema):\n${input.searchQuestions}\nNutze die passendsten davon als h3 im Fragenabschnitt (falls vorgesehen) oder als Wortlaut einer h2/h3, formuliert wie eingetippt als vollstaendige Frage, und beantworte sie direkt und belegt. Nimm nur Fragen auf, die der Beitrag aus den Belegen beantworten kann; erfinde keine Antworten.`
            : "",
          input.revision ? revisionBlock(input.revision) : "",
          `Recherchenotizen:\n${input.research.notes}`,
          `Gefundene Quellen (nur diese duerfen in sources erscheinen):\n${sourceList}`,
          relatedPostsBlock(input.relatedPosts ?? []),
          input.competition ? competitionBlock(input.competition) : "",
          input.revision ? "Ueberarbeite den bestehenden Beitrag jetzt." : "Schreibe jetzt den Beitrag.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ];
    return this.structured(input.revision ? REVISE_SYSTEM : DRAFT_SYSTEM, content, DRAFT_SCHEMA, (v) => draftResultSchema.parse(v));
  }

  async factCheck(input: { site: SiteProfile; topic: TopicProposal; research: ResearchResult; draft: DraftResult; documents: AiDocument[]; internalLinks?: { title: string; url: string }[]; scope?: FactCheckScope }): Promise<FactCheckResult> {
    const sourceList = input.research.sources.map((s) => `- ${s.title}: ${s.url}`).join("\n") || "(keine)";
    const content: Anthropic.ContentBlockParam[] = [
      ...input.documents.map(documentBlock),
      {
        type: "text",
        text: [
          siteBlock(input.site),
          topicBlock(input.topic),
          `Recherchenotizen:\n${input.research.notes}`,
          `Gefundene Quellen:\n${sourceList}`,
          internalLinksBlock(input.internalLinks ?? []),
          input.scope
            ? `NUR GEAENDERTE STELLEN: Der Beitrag besteht aus ${input.scope.total} Abschnitten. ${input.scope.changed} davon sind gegenueber dem bereits veroeffentlichten Beitrag neu oder geaendert und stehen unten, je mit einem Marker <!--bN-->; die uebrigen Abschnitte sind unveraendert und gelten als geprueft. Pruefe NUR die gezeigten Abschnitte. Gib in revisedHtml alle gezeigten Abschnitte jeweils mit ihrem Marker (unveraendert, in derselben Reihenfolge) vor dem Abschnitt zurueck; wurde ein Abschnitt vollstaendig entfernt, bleibt nur sein Marker stehen. Gliederung des Gesamtbeitrags (zum Zusammenhang): ${input.scope.outline.join(" | ") || "(keine Zwischenueberschriften)"}`
            : "",
          `Beitragsentwurf (HTML), Titel: ${input.draft.title}\n${input.draft.contentHtml}`,
          input.scope ? "Pruefe die gezeigten Abschnitte jetzt gegen die Belege oben." : "Pruefe den Beitragsentwurf jetzt gegen die Belege oben.",
        ].join("\n\n"),
      },
    ];
    return this.structured(FACTCHECK_SYSTEM, content, FACTCHECK_SCHEMA, (v) => factCheckResultSchema.parse(v));
  }

  async refine(input: { site: SiteProfile; title: string; focusKeyword: string; contentHtml: string; instruction: string }): Promise<RefineResult> {
    const content: Anthropic.ContentBlockParam[] = [
      {
        type: "text",
        text: [
          siteBlock(input.site),
          `Titel: ${input.title}\nFokus-Keyword: ${input.focusKeyword}`,
          `Aktueller Text (HTML):\n${input.contentHtml}`,
          `Anweisung des Redakteurs:\n${input.instruction}`,
        ].join("\n\n"),
      },
    ];
    return this.structured(REFINE_SYSTEM, content, REFINE_SCHEMA, (v) => refineResultSchema.parse(v));
  }

  async deriveStyle(input: { site: SiteProfile; samples: StyleSampleInput[] }): Promise<StyleDerivation> {
    const content: Anthropic.ContentBlockParam[] = [
      { type: "text", text: `${siteBlock(input.site)}\n\n${styleSamplesBlock(input.samples)}\n\nBeschreibe den Stil dieser Website.` },
    ];
    return this.structured(STYLE_SYSTEM, content, STYLE_SCHEMA, (v) => styleDerivationSchema.parse(v));
  }

  async suggestCategories(input: { site: SiteProfile; post: { title: string; excerpt: string; focusKeyword: string; text: string }; categories: CategoryOption[] }): Promise<CategorySuggestion> {
    const list = input.categories.map((c) => `- ${c.id}: ${c.name}`).join("\n") || "(noch keine vorhanden)";
    const content: Anthropic.ContentBlockParam[] = [
      {
        type: "text",
        text: [
          `Website: ${input.site.name}`,
          `Vorhandene Kategorien (ID: Name):\n${list}`,
          `Beitrag:\nTitel: ${input.post.title}\nFokus-Keyword: ${input.post.focusKeyword}\nAuszug: ${input.post.excerpt}\nAnfang des Textes: ${input.post.text.slice(0, 1500)}`,
          "Waehle die passenden Kategorien.",
        ].join("\n\n"),
      },
    ];
    const result = await this.structured(CATEGORY_SYSTEM, content, CATEGORY_SCHEMA, (v) => categorySuggestionSchema.parse(v));
    const valid = new Set(input.categories.map((c) => c.id));
    const existingNames = new Set(input.categories.map((c) => c.name.trim().toLowerCase()));
    return {
      categoryIds: [...new Set(result.categoryIds)].filter((id) => valid.has(id)).slice(0, 3),
      newCategories: [...new Set(result.newCategories.map((n) => n.trim()).filter((n) => n && n.length <= 60 && !existingNames.has(n.toLowerCase())))].slice(0, 2),
    };
  }

  async planImage(input: { site: SiteProfile; post: { title: string; excerpt: string; focusKeyword: string; text: string }; style?: "illustration" | "photo"; imageStyleGuide?: string; promptLanguage?: "de" | "en"; recentPrompts?: string[] }): Promise<ImagePlan> {
    const content: Anthropic.ContentBlockParam[] = [
      {
        type: "text",
        text: [
          `Website: ${input.site.name}`,
          input.site.audience && `Zielgruppe: ${input.site.audience}`,
          `Beitrag:\nTitel: ${input.post.title}\nFokus-Keyword: ${input.post.focusKeyword}\nAuszug: ${input.post.excerpt}\nText des Beitrags (Auszug): ${input.post.text.slice(0, 5000)}`,
          input.imageStyleGuide ? `Bildstil-Vorgaben dieser Website (verbindlich; sie gehen den allgemeinen Gestaltungsvorschlaegen vor, ausser bei den Regeln zu Schrift, Logos und realen Personen):\n${input.imageStyleGuide.slice(0, 3000)}` : "",
          input.style ? `Vorgegebener Stil: ${input.style}` : "Stil: frei waehlen (sofern die Bildstil-Vorgaben nichts festlegen)",
          `Sprache des Bild-Prompts (Feld prompt): ${input.promptLanguage === "en" ? "Englisch" : "Deutsch"}`,
          input.recentPrompts?.length ? `Zuletzt verwendete Bildideen dieser Website (nicht wiederholen):\n${input.recentPrompts.map((p) => `- ${p.slice(0, 220)}`).join("\n")}` : "",
          `Besetzung (nur verwenden, falls Menschen im Bild vorkommen; nimm die Personen der Reihe nach und uebernimm ihre Merkmale woertlich in den Prompt):\n${castPeople().join("\n")}`,
          "Entwirf das Beitragsbild.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ];
    const { coreTopic: _coreTopic, visualIdea: _visualIdea, ...plan } = await this.structured(IMAGE_PLAN_SYSTEM, content, IMAGE_PLAN_SCHEMA, (v) => imagePlanSchema.extend({ coreTopic: z.string(), visualIdea: z.string() }).parse(v));
    return { ...plan, style: input.style ?? plan.style, altText: plan.altText.slice(0, 125), caption: plan.caption.slice(0, 120) };
  }
}

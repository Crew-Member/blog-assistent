import { marked } from "marked";
import mammoth from "mammoth";
import { stripHtml } from "./extract.js";
import { sanitizePostHtml } from "./html.js";

export type OwnFormat = "markdown" | "html" | "docx" | "text";

/** Format nach Dateiname (bzw. Inhalt bei eingefuegtem Text) bestimmen. */
export function ownFormat(filename: string | undefined, text: string): OwnFormat {
  const ext = (filename ?? "").toLowerCase().split(".").pop() ?? "";
  if (ext === "docx") return "docx";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "txt") return "text";
  if (/^\s*<(p|h[1-6]|ul|ol|div|blockquote)\b/i.test(text)) return "html";
  return /(^|\n)\s{0,3}(#{1,6}\s|[-*]\s|\d+\.\s)|\*\*[^*]+\*\*/.test(text) ? "markdown" : "text";
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Wandelt den Text des Nutzers in bereinigtes Beitrags-HTML um; Aufbau und Wortlaut bleiben unveraendert. Gibt Titel (erste H1 bzw. erste Zeile) und Text getrennt zurueck. */
export async function ownTextToHtml(input: { text?: string; docx?: Buffer; format: OwnFormat }): Promise<{ title: string; html: string }> {
  let raw: string;
  if (input.format === "docx") raw = (await mammoth.convertToHtml({ buffer: input.docx ?? Buffer.alloc(0) })).value;
  else if (input.format === "html") raw = input.text ?? "";
  else if (input.format === "markdown") raw = await marked.parse(input.text ?? "", { gfm: true, breaks: false, async: true });
  else raw = (input.text ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${escape(p).replace(/\n/g, " ")}</p>`).join("\n");

  // Erste H1 ist der Titel; weitere Ueberschriften auf h2/h3 abbilden (h1 -> h2, h4 und tiefer -> h3).
  let title = "";
  let html = raw.replace(/<hr\s*\/?>/gi, "");
  const first = /^\s*<h1[^>]*>([\s\S]*?)<\/h1>\s*/i.exec(html);
  if (first) {
    title = stripHtml(first[1] ?? "").trim();
    html = html.slice(first[0].length);
  }
  html = html.replace(/<(\/?)h1\b/gi, "<$1h2").replace(/<(\/?)h[4-6]\b/gi, "<$1h3");
  html = sanitizePostHtml(html);
  if (!title) {
    // Ohne H1: kurze erste Zeile als Titel, wenn sie wie eine Ueberschrift aussieht (Absatz in <strong> oder sehr kurz, ohne Satzende)
    const lead = /^\s*<p>([\s\S]*?)<\/p>\s*/i.exec(html);
    const text = lead ? stripHtml(lead[1] ?? "").trim() : "";
    if (lead && text.length > 0 && text.length <= 110 && !/[.!?:]$/.test(text)) {
      title = text;
      html = html.slice(lead[0].length);
    }
  }
  return { title, html };
}

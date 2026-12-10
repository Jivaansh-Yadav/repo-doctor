/**
 * The analysis as a document: A4, one accent, tabular numbers.
 *
 * The dashboard is a reading surface; this is the print of it. Everything is
 * laid out here rather than rendered from the DOM, so the PDF stays crisp at
 * any zoom, paginates at row boundaries instead of slicing a table in half,
 * and carries the same numbers the screen shows - both come from `Report`.
 */
import { LineCapStyle, PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import type { Severity } from "../api.js";
import type { Panel, Report } from "../model.js";
import { PANEL_STATUS_LABEL, SEVERITY_LABEL, SEVERITY_WEIGHT } from "../model.js";
import { fullDate, monthDay, relativeTime, shortSha } from "../format.js";
import { chartSlot } from "../chart.js";

const PAGE_W = 595.28; // A4 portrait, points
const PAGE_H = 841.89;
const MARGIN = 46;
const CONTENT_W = PAGE_W - MARGIN * 2;
const HEAD_RULE = PAGE_H - 54;
const TOP = HEAD_RULE - 20;
const FLOOR = 66;

const INK = rgb(0.082, 0.098, 0.11);
const INK_2 = rgb(0.294, 0.329, 0.365);
const MUTED = rgb(0.482, 0.51, 0.545);
const LINE = rgb(0.898, 0.875, 0.824);
const LINE_SOFT = rgb(0.945, 0.929, 0.898);
const ACCENT = rgb(0.114, 0.294, 0.251);
const GOOD = rgb(0.047, 0.42, 0.31);
const WARN = rgb(0.612, 0.349, 0.024);
const BAD = rgb(0.627, 0.122, 0.09);
const ACCENT_SOFT = rgb(0.91, 0.945, 0.925);
const WHITE = rgb(1, 1, 1);

/* The brand pair, the same two values as the app icon: the tile is yellow, the mark is ink. */
const BRAND = rgb(0.984, 0.757, 0.224);
const BRAND_INK = rgb(0.078, 0.082, 0.094);

/* The mark in its own path data — a shield with a heartbeat, 48x48, y down. One source for the
   browser tile and the cover, so the document and the tab are the same object. */
const MARK_SHIELD =
  "M11.8 24Q11.8 31.7 18.8 38.3L24 42.4 29.2 38.3Q36.2 31.7 36.2 24V13.4a3.1 3.1 0 0 0-3.1-3.1H14.9a3.1 3.1 0 0 0-3.1 3.1Z";
const MARK_PULSE = "M14.1 26.4h4.5l3-5.8 2.1 9.5 3.2-9.2 2.5 5.5h3.4";
const MARK_STROKE = 2.06;

const TONE: Readonly<Record<Panel["status"], RGB>> = {
  normal: GOOD,
  watch: WARN,
  attention: WARN,
  critical: BAD,
};

const SEVERITY_COLOR: Readonly<Record<Severity, RGB>> = {
  critical: BAD,
  high: WARN,
  medium: rgb(0.78, 0.5, 0.18),
  low: rgb(0.6, 0.56, 0.5),
  info: MUTED,
};

const severityColor = (severity: Severity): RGB => SEVERITY_COLOR[severity] ?? MUTED;

const PRIORITY_LABEL = { now: "NOW", week: "THIS WEEK", sprint: "THIS SPRINT", backlog: "BACKLOG" } as const;

interface Fonts {
  body: PDFFont;
  bodyBold: PDFFont;
  italic: PDFFont;
  head: PDFFont;
  headBold: PDFFont;
  micro: PDFFont;
  num: PDFFont;
  mono: PDFFont;
}

/**
 * pdf-lib's standard fonts are WinAnsi, so text is folded into that range on the way to a page.
 *
 * Two things matter here. The dashes have to become something, not nothing: `sanitize` used to drop
 * everything above U+00FF, which welded "3 panels — 1 critical" into "3 panels 1 critical". And the
 * minus sign matters for more than copy: `formatGrade` writes "B−" with U+2212, so the cover's
 * `Grade B−` line threw `WinAnsi cannot encode "−"` and took the whole download with it.
 */
function sanitize(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u2192\u21D2]/g, "->")
    .replace(/[\u2264]/g, "<=")
    .replace(/[\u2265]/g, ">=")
    .replace(/[\u2022\u25AA\u25CF]/g, "-")
    .replace(/[^\u0020-\u007E\u00A0-\u00FF]/g, "");
}

/**
 * The only path from a string to a page. One unencodable character anywhere — a rule title, a
 * finding's fix text, a grade — would otherwise throw out of the single async call behind the
 * export button and fail the whole document, so sanitising here means no call site can forget.
 */
function write(page: PDFPage, text: string, options: Parameters<PDFPage["drawText"]>[1]): void {
  page.drawText(sanitize(text), options);
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = sanitize(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let line = "";

  for (const word of words) {
    const candidate = line === "" ? word : `${line} ${word}`;
    if (font.widthOfTextAtSize(candidate, size) <= width) {
      line = candidate;
      continue;
    }
    if (line !== "") lines.push(line);
    if (font.widthOfTextAtSize(word, size) <= width) {
      line = word;
      continue;
    }
    let chunk = "";
    for (const character of word) {
      if (chunk !== "" && font.widthOfTextAtSize(chunk + character, size) > width) {
        lines.push(chunk);
        chunk = character;
      } else {
        chunk += character;
      }
    }
    line = chunk;
  }
  if (line !== "") lines.push(line);
  return lines;
}

function fit(text: string, font: PDFFont, size: number, width: number): string {
  const clean = sanitize(text);
  if (font.widthOfTextAtSize(clean, size) <= width) return clean;
  let out = clean;
  while (out.length > 1 && font.widthOfTextAtSize(`${out}\u2026`, size) > width) out = out.slice(0, -1);
  return `${out.trimEnd()}\u2026`;
}

/** Shrinks a heading until it fits, rather than clipping a repository name. */
function sizeToFit(text: string, font: PDFFont, width: number, start: number, floor: number): number {
  let size = start;
  while (size > floor && font.widthOfTextAtSize(sanitize(text), size) > width) size -= 1;
  return size;
}

interface TextOptions {
  font?: PDFFont;
  size?: number;
  color?: RGB;
  leading?: number;
  indent?: number;
  width?: number;
  opacity?: number;
}

class Sheet {
  readonly pages: PDFPage[] = [];
  readonly marks: Array<{ index: string; title: string; page: number }> = [];
  page!: PDFPage;
  y = TOP;

  constructor(
    private readonly doc: PDFDocument,
    readonly font: Fonts,
  ) {}

  begin(startY = TOP): void {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.pages.push(this.page);
    this.y = startY;
  }

  ensure(height: number): void {
    if (this.y - height < FLOOR) this.begin();
  }

  /** Records where a section starts, for the contents block on the cover. */
  mark(index: string, title: string): void {
    this.marks.push({ index, title, page: this.pages.length });
  }

  /** The cover's contents, drawn last so the page numbers exist. */
  contents(top: number): void {
    const cover = this.pages[0];
    if (!cover || this.marks.length === 0) return;
    const rowH = 17;
    const height = 34 + this.marks.length * rowH;
    if (top - height < FLOOR) return;

    let y = top;
    cover.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.8, color: LINE });
    y -= 13;
    write(cover, "CONTENTS", { x: MARGIN, y, size: 6.4, font: this.font.micro, color: MUTED });
    y -= 6;

    for (const mark of this.marks) {
      y -= rowH;
      const baseline = y + 5;
      write(cover, mark.index, { x: MARGIN, y: baseline, size: 7, font: this.font.mono, color: MUTED });
      write(cover, mark.title, { x: MARGIN + 20, y: baseline, size: 9, font: this.font.head, color: INK });

      const number = String(mark.page);
      const numberW = this.font.mono.widthOfTextAtSize(number, 7.5);
      write(cover, number, { x: PAGE_W - MARGIN - numberW, y: baseline, size: 7.5, font: this.font.mono, color: INK_2 });

      const from = MARGIN + 24 + this.font.head.widthOfTextAtSize(mark.title, 9);
      const to = PAGE_W - MARGIN - numberW - 10;
      for (let x = from + 4; x < to; x += 4.2) {
        cover.drawCircle({ x, y: baseline + 1.8, size: 0.34, color: rgb(0.72, 0.7, 0.66) });
      }
    }
  }

  space(height: number): void {
    this.y -= height;
  }

  /** One line, clipped rather than wrapped. */
  textAt(text: string, x: number, baseline: number, opts: TextOptions & { right?: number } = {}): void {
    const font = opts.font ?? this.font.body;
    const size = opts.size ?? 9.2;
    const clean = fit(text, font, size, opts.width ?? CONTENT_W);
    const drawX = opts.right === undefined ? x : opts.right - font.widthOfTextAtSize(clean, size);
    write(this.page, clean, { x: drawX, y: baseline, size, font, color: opts.color ?? INK, opacity: opts.opacity });
  }

  line(text: string, opts: TextOptions & { right?: number } = {}): void {
    const size = opts.size ?? 9.2;
    const leading = opts.leading ?? size * 1.45;
    this.ensure(leading);
    this.textAt(text, MARGIN + (opts.indent ?? 0), this.y - size, {
      ...opts,
      width: opts.width ?? CONTENT_W - (opts.indent ?? 0),
    });
    this.y -= leading;
  }

  para(text: string, opts: TextOptions & { gap?: number } = {}): void {
    const font = opts.font ?? this.font.body;
    const size = opts.size ?? 9.2;
    const leading = opts.leading ?? size * 1.5;
    const width = opts.width ?? CONTENT_W - (opts.indent ?? 0);
    for (const row of wrap(text, font, size, width)) {
      this.ensure(leading);
      write(this.page, row, {
        x: MARGIN + (opts.indent ?? 0),
        y: this.y - size,
        size,
        font,
        color: opts.color ?? INK,
        opacity: opts.opacity,
      });
      this.y -= leading;
    }
    if (opts.gap) this.y -= opts.gap;
  }

  micro(text: string, opts: { indent?: number; color?: RGB; right?: number } = {}): void {
    this.ensure(11);
    const font = this.font.micro;
    const size = 6.8;
    const x = MARGIN + (opts.indent ?? 0);
    const drawX = opts.right === undefined ? x : opts.right - font.widthOfTextAtSize(sanitize(text), size);
    write(this.page, text, { x: drawX, y: this.y - size, size, font, color: opts.color ?? MUTED });
    this.y -= 11;
  }

  rule(y = this.y, color = LINE, thickness = 0.6, x1 = MARGIN, x2 = MARGIN + CONTENT_W): void {
    this.page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness, color });
  }

  section(title: string, kicker?: string): void {
    this.ensure(78);
    this.space(10);
    if (kicker) this.micro(kicker);
    this.line(title, { font: this.font.headBold, size: 15, leading: 19 });
    this.space(5);
    this.rule();
    this.space(13);
  }

  /** A tinted callout with a coloured rail. */
  callout(label: string, body: string[]): void {
    const font = this.font.body;
    const size = 8.8;
    const leading = 12.4;
    const inner = CONTENT_W - 30;
    const lines = body.flatMap((part) => wrap(part, font, size, inner));
    const height = 16 + 10 + lines.length * leading + 8;
    this.ensure(height + 6);
    const top = this.y;
    this.page.drawRectangle({ x: MARGIN, y: top - height, width: CONTENT_W, height, color: ACCENT_SOFT });
    this.page.drawRectangle({ x: MARGIN, y: top - height, width: 2.5, height, color: ACCENT });
    write(this.page, label, {
      x: MARGIN + 14,
      y: top - 15,
      size: 6.4,
      font: this.font.micro,
      color: ACCENT,
    });
    lines.forEach((row, index) => {
      write(this.page, row, {
        x: MARGIN + 14,
        y: top - 29 - index * leading,
        size,
        font,
        color: INK,
      });
    });
    this.y = top - height;
  }

  /** Four bordered cells, the estate in one glance. */
  kpis(items: Array<{ label: string; value: string; foot: string }>): void {
    const gap = 7;
    const height = 58;
    const width = (CONTENT_W - gap * (items.length - 1)) / items.length;
    this.ensure(height + 4);
    const top = this.y;
    items.forEach((item, index) => {
      const x = MARGIN + index * (width + gap);
      this.page.drawRectangle({ x, y: top - height, width, height, borderColor: LINE, borderWidth: 0.7 });
      write(this.page, item.label, { x: x + 9, y: top - 14, size: 6.2, font: this.font.micro, color: MUTED });
      write(this.page, item.value, { x: x + 9, y: top - 34, size: 16, font: this.font.num, color: INK });
      write(this.page, fit(item.foot, this.font.body, 6.8, width - 18), {
        x: x + 9,
        y: top - 47,
        size: 6.8,
        font: this.font.body,
        color: MUTED,
      });
    });
    this.y = top - height;
  }

  finish(headRight: string, footLeft: string): void {
    const total = this.pages.length;
    this.pages.forEach((page, index) => {
      if (index > 0) {
        write(page, headRight, {
          x: MARGIN,
          y: HEAD_RULE + 10,
          size: 6.6,
          font: this.font.micro,
          color: MUTED,
        });
        const label = "REPOSITORY ANALYSIS";
        write(page, label, {
          x: PAGE_W - MARGIN - this.font.micro.widthOfTextAtSize(label, 6.6),
          y: HEAD_RULE + 10,
          size: 6.6,
          font: this.font.micro,
          color: MUTED,
        });
        page.drawLine({
          start: { x: MARGIN, y: HEAD_RULE },
          end: { x: PAGE_W - MARGIN, y: HEAD_RULE },
          thickness: 0.6,
          color: LINE,
        });
      }

      page.drawLine({
        start: { x: MARGIN, y: 52 },
        end: { x: PAGE_W - MARGIN, y: 52 },
        thickness: 0.6,
        color: LINE,
      });
      write(page, footLeft, { x: MARGIN, y: 40, size: 6.6, font: this.font.micro, color: MUTED });
      const label = `PAGE ${index + 1} OF ${total}`;
      write(page, label, {
        x: PAGE_W - MARGIN - this.font.micro.widthOfTextAtSize(label, 6.6),
        y: 40,
        size: 6.6,
        font: this.font.micro,
        color: MUTED,
      });
    });
  }
}

function scoreTone(report: Report): RGB {
  return report.tone === "good" ? GOOD : report.tone === "warn" ? WARN : BAD;
}

function verdictLabel(report: Report): string {
  return report.verdict === "healthy"
    ? "HEALTHY"
    : report.verdict === "watch"
      ? "ON WATCH"
      : report.verdict === "at-risk"
        ? "AT RISK"
        : "ACTION NEEDED";
}

async function buildDocument(report: Report, options: { sample?: boolean } = {}): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${report.fullName} - repository analysis`);
  doc.setAuthor("repo-doctor analytics");
  doc.setSubject("Repository health, treatment and findings ledger");
  doc.setCreator("repo-doctor analytics");
  doc.setProducer("repo-doctor analytics");
  doc.setCreationDate(new Date(report.generatedAt));

  const font: Fonts = {
    body: await doc.embedFont(StandardFonts.Helvetica),
    bodyBold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    head: await doc.embedFont(StandardFonts.TimesRoman),
    headBold: await doc.embedFont(StandardFonts.TimesRomanBold),
    micro: await doc.embedFont(StandardFonts.HelveticaBold),
    num: await doc.embedFont(StandardFonts.TimesRomanBold),
    mono: await doc.embedFont(StandardFonts.CourierBold),
  };

  const sheet = new Sheet(doc, font);
  const tone = scoreTone(report);
  const latest = report.latest;
  const scan = report.scan;
  const previous = report.previous;

  // ---------------------------------------------------------------- cover
  sheet.begin(PAGE_H - 92);
  const cover = sheet.page;
  cover.drawRectangle({ x: 0, y: PAGE_H - 6, width: PAGE_W, height: 6, color: BRAND });

  // Letterhead: the tile, the mark inside it, then the wordmark. 24pt tall, so the stroke keeps the
  // icon's own proportion (2.06 of 48) instead of turning into a hairline.
  const markTop = PAGE_H - 54;
  const markSize = 24;
  cover.drawRectangle({ x: MARGIN, y: markTop - markSize, width: markSize, height: markSize, color: BRAND });
  for (const path of [MARK_SHIELD, MARK_PULSE]) {
    cover.drawSvgPath(path, {
      x: MARGIN,
      y: markTop,
      scale: markSize / 48,
      borderColor: BRAND_INK,
      borderWidth: MARK_STROKE,
      borderLineCap: LineCapStyle.Round,
    });
  }

  const WORDMARK_X = MARGIN + markSize + 9;
  write(cover, "repo-doctor", { x: WORDMARK_X, y: PAGE_H - 62, size: 15, font: font.headBold, color: INK });
  write(cover, "ANALYTICS", { x: WORDMARK_X, y: PAGE_H - 74, size: 6, font: font.micro, color: MUTED });
  sheet.textAt("REPOSITORY ANALYSIS", 0, PAGE_H - 62, { font: font.micro, size: 7.2, color: MUTED, right: PAGE_W - MARGIN });
  sheet.textAt(fullDate(report.generatedAt), 0, PAGE_H - 74, {
    font: font.body,
    size: 7.4,
    color: MUTED,
    right: PAGE_W - MARGIN,
  });
  cover.drawLine({
    start: { x: MARGIN, y: PAGE_H - 88 },
    end: { x: PAGE_W - MARGIN, y: PAGE_H - 88 },
    thickness: 0.8,
    color: LINE,
  });

  sheet.y = PAGE_H - 128;
  sheet.line(report.repository.owner, { font: font.head, size: 20, leading: 24, color: MUTED });
  const titleSize = sizeToFit(report.repository.name, font.headBold, CONTENT_W, 32, 17);
  const titleBaseline = sheet.y - titleSize;
  sheet.line(report.repository.name, { font: font.headBold, size: titleSize, leading: titleSize + 4 });

  // Verdict pill, eight points under the name's descenders. It used to be placed at a fixed offset
  // from the top of the block, which put it straight through the tail of a "y" or a "p" whenever the
  // name was one line long.
  const pillLabel = verdictLabel(report);
  const pillWidth = font.micro.widthOfTextAtSize(pillLabel, 6.8) + 18;
  const pillTop = titleBaseline - titleSize * 0.26 - 16 - 12;
  cover.drawRectangle({
    x: MARGIN,
    y: pillTop,
    width: pillWidth,
    height: 16,
    borderColor: tone,
    borderWidth: 0.8,
    color: WHITE,
  });
  cover.drawCircle({ x: MARGIN + 8, y: pillTop + 8, size: 2, color: tone });
  write(cover, pillLabel, { x: MARGIN + 14, y: pillTop + 5.2, size: 6.8, font: font.micro, color: tone });
  sheet.y = pillTop - 18;

  const metaBits = [
    options.sample ? "Synthetic sample data" : null,
    report.repository.isPrivate ? "Private repository" : "Public repository",
    latest ? `last review ${fullDate(latest.createdAt)}` : "no reviews yet",
    scan ? `last full scan ${fullDate(scan.createdAt)} on ${shortSha(scan.commitSha)}` : "no full scan",
  ];
  sheet.para(metaBits.filter(Boolean).join("  \u00b7  "), { size: 8.4, color: MUTED, gap: 20 });

  // ------------------------------------------------------------ score band
  const bandHeight = 76;
  const bandTop = sheet.y;
  sheet.ensure(bandHeight + 10);
  cover.drawRectangle({ x: MARGIN, y: bandTop - bandHeight, width: CONTENT_W, height: bandHeight, borderColor: LINE, borderWidth: 0.8 });
  const scoreSize = 38;
  write(cover, "HEALTH SCORE", { x: MARGIN + 14, y: bandTop - 16, size: 6.4, font: font.micro, color: MUTED });
  const scoreText = String(report.score);
  write(cover, scoreText, { x: MARGIN + 14, y: bandTop - 56, size: scoreSize, font: font.num, color: tone });
  write(cover, "/100", {
    x: MARGIN + 14 + font.num.widthOfTextAtSize(scoreText, scoreSize) + 5,
    y: bandTop - 56,
    size: 10,
    font: font.body,
    color: MUTED,
  });
  write(cover, `Grade ${report.grade}`, {
    x: MARGIN + 14,
    y: bandTop - 68,
    size: 8,
    font: font.body,
    color: INK_2,
  });

  const moveX = MARGIN + 150;
  cover.drawLine({
    start: { x: moveX, y: bandTop - 12 },
    end: { x: moveX, y: bandTop - bandHeight + 12 },
    thickness: 0.6,
    color: LINE,
  });
  write(cover, "MOVEMENT", { x: moveX + 16, y: bandTop - 16, size: 6.4, font: font.micro, color: MUTED });
  const deltaText = report.delta === 0 ? "Unchanged" : `${report.delta > 0 ? "+" : ""}${report.delta} points`;
  write(cover, deltaText, {
    x: moveX + 16,
    y: bandTop - 34,
    size: 13,
    font: font.num,
    color: report.delta > 0 ? GOOD : report.delta < 0 ? BAD : INK_2,
  });
  write(cover, "since the previous full scan", {
    x: moveX + 16,
    y: bandTop - 45,
    size: 7.2,
    font: font.body,
    color: MUTED,
  });
  const meterX = moveX + 16;
  const meterW = 150;
  const meterY = bandTop - 60;
  cover.drawRectangle({ x: meterX, y: meterY, width: meterW, height: 5, color: LINE_SOFT });
  cover.drawRectangle({ x: meterX, y: meterY, width: (meterW * report.score) / 100, height: 5, color: tone });
  if (previous) {
    const markX = meterX + (meterW * previous.score) / 100;
    cover.drawLine({ start: { x: markX, y: meterY - 2 }, end: { x: markX, y: meterY + 7 }, thickness: 1, color: INK });
  }

  const windowX = MARGIN + 380;
  write(cover, "WINDOW", { x: windowX, y: bandTop - 16, size: 6.4, font: font.micro, color: MUTED });
  write(cover, String(report.stats.reviews), { x: windowX, y: bandTop - 36, size: 15, font: font.num, color: INK });
  write(cover, "reviews", { x: windowX, y: bandTop - 47, size: 7.2, font: font.body, color: MUTED });
  write(cover, `${report.stats.fullScans} full scans`, { x: windowX, y: bandTop - 58, size: 7.2, font: font.body, color: MUTED });

  sheet.y = bandTop - bandHeight - 16;

  sheet.kpis([
    { label: "OPEN FINDINGS", value: String(report.openFindings), foot: "open on the last full scan" },
    { label: "CRITICAL / HIGH", value: `${report.counts.critical} / ${report.counts.high}`, foot: "open on the last scan" },
    { label: "RISK EXPOSURE", value: String(report.exposure), foot: "lower is better" },
    { label: "CLEAN REVIEWS", value: String(report.stats.cleanReviews), foot: `of ${report.stats.reviews} reviews` },
  ]);

  sheet.space(22);
  // The summary on the cover is the diagnosis, so it is labelled the way the dashboard's diagnosis
  // card is: the slot code first, the word second. Without the code the document reads as three
  // labelled slots (Hx, Tx, Sx) and one unlabelled summary, which is exactly the gap that made the
  // exported PDF look like it was missing Dx.
  sheet.micro(`${chartSlot("dx").code} · ${chartSlot("dx").term.toUpperCase()}`);
  sheet.mark(chartSlot("dx").code, chartSlot("dx").term);
  sheet.space(4);
  sheet.para(report.headline, { font: font.head, size: 13.5, leading: 18, color: INK });
  sheet.space(6);
  for (const item of report.diagnosis) {
    sheet.ensure(14);
    const color = item.tone === "good" ? GOOD : item.tone === "bad" ? BAD : item.tone === "warn" ? WARN : MUTED;
    sheet.page.drawCircle({ x: MARGIN + 3, y: sheet.y - 6.6, size: 1.8, color });
    sheet.para(item.text, { size: 9, color: INK_2, indent: 14, width: CONTENT_W - 14, leading: 12.6 });
    sheet.space(1.5);
  }

  if (report.nextAction) {
    sheet.space(12);
    sheet.callout("START HERE", [report.nextAction]);
  }

  if (options.sample) {
    sheet.space(8);
    sheet.para(
      "Sample data: the dashboard could not reach the review API, so this document describes a deterministic demo estate rather than a real repository.",
      { size: 7.4, color: MUTED, font: font.italic, leading: 10.2 },
    );
  }

  const coverEnd = sheet.y;

  // ------------------------------------------------------------- panels
  sheet.begin();
  sheet.section("Test panels", "SECTION 1");
  sheet.mark("1", "Test panels");
  sheet.para(
    "Each rule family is one panel. A panel within range has nothing open; the bars at the foot of this page show what each week added.",
    { size: 8.8, color: INK_2, gap: 14 },
  );

  const colTitle = MARGIN;
  const colStatus = MARGIN + 168;
  const colOpen = MARGIN + 300;
  const colScore = MARGIN + 352;
  const colBar = MARGIN + 392;
  const barWidth = CONTENT_W - 392;

  sheet.micro("PANEL", { indent: 0 });
  write(sheet.page, "STATUS", { x: colStatus, y: sheet.y + 11, size: 6.8, font: font.micro, color: MUTED });
  write(sheet.page, "OPEN", {
    x: colOpen + 30 - font.micro.widthOfTextAtSize("OPEN", 6.8),
    y: sheet.y + 11,
    size: 6.8,
    font: font.micro,
    color: MUTED,
  });
  write(sheet.page, "SCORE", {
    x: colScore + 30 - font.micro.widthOfTextAtSize("SCORE", 6.8),
    y: sheet.y + 11,
    size: 6.8,
    font: font.micro,
    color: MUTED,
  });
  sheet.space(2);
  sheet.rule();

  for (const panel of report.panels) {
    sheet.ensure(24);
    const top = sheet.y;
    const color = TONE[panel.status];
    write(sheet.page, fit(panel.label, font.bodyBold, 8.8, 150), {
      x: colTitle,
      y: top - 14,
      size: 8.8,
      font: font.bodyBold,
      color: INK,
    });
    sheet.page.drawCircle({ x: colStatus + 2.4, y: top - 11, size: 1.9, color });
    write(sheet.page, PANEL_STATUS_LABEL[panel.status], {
      x: colStatus + 8,
      y: top - 14,
      size: 7.6,
      font: font.body,
      color: INK_2,
    });
    const open = String(panel.findings);
    write(sheet.page, open, {
      x: colOpen + font.mono.widthOfTextAtSize("OPEN", 8) - font.mono.widthOfTextAtSize(open, 8),
      y: top - 14,
      size: 8,
      font: font.mono,
      color: panel.findings === 0 ? MUTED : INK,
    });
    const score = String(panel.score);
    write(sheet.page, score, {
      x: colScore + 30 - font.mono.widthOfTextAtSize(score, 8),
      y: top - 14,
      size: 8,
      font: font.mono,
      color: panel.score >= 90 ? INK_2 : color,
    });
    sheet.page.drawRectangle({ x: colBar, y: top - 12.5, width: barWidth, height: 3.4, color: LINE_SOFT });
    sheet.page.drawRectangle({ x: colBar, y: top - 12.5, width: (barWidth * panel.score) / 100, height: 3.4, color });
    sheet.page.drawLine({
      start: { x: MARGIN, y: top - 20 },
      end: { x: MARGIN + CONTENT_W, y: top - 20 },
      thickness: 0.5,
      color: LINE_SOFT,
    });
    sheet.space(16);
  }

  // --------------------------------------------------------------- chart
  sheet.space(14);
  sheet.section("Score and intake", `SECTION 2 · ${chartSlot("hx").code}`);
  sheet.mark("2", "Score and intake");
  sheet.para(
    "The line is every full scan of the branch. Pull requests and commit passes are left out on purpose: they score a diff, not the branch.",
    { size: 8.8, color: INK_2, gap: 12 },
  );

  const points = report.series.points;
  if (points.length >= 2) {
    const chartH = 118;
    const chartTop = sheet.y;
    sheet.ensure(chartH + 26);
    const left = MARGIN + 24;
    const width = CONTENT_W - 24;
    const yFor = (score: number) => chartTop - chartH + (Math.max(0, Math.min(100, score)) / 100) * chartH;

    for (const value of [0, 25, 50, 75, 100]) {
      const y = yFor(value);
      sheet.page.drawLine({
        start: { x: left, y },
        end: { x: left + width, y },
        thickness: 0.5,
        color: value === 0 ? LINE : LINE_SOFT,
      });
      write(sheet.page, String(value), {
        x: left - 7 - font.body.widthOfTextAtSize(String(value), 6.4),
        y: y - 2.2,
        size: 6.4,
        font: font.body,
        color: MUTED,
      });
    }

    const times = points.map((point) => Date.parse(point.at));
    const start = Math.min(...times);
    const end = Math.max(...times);
    const span = Math.max(1, end - start);
    const xFor = (time: number) => left + ((time - start) / span) * width;

    const scans = points.filter((point) => point.pass !== "pr" && point.pass !== "commit");
    for (let index = 1; index < scans.length; index += 1) {
      const from = scans[index - 1]!;
      const to = scans[index]!;
      sheet.page.drawLine({
        start: { x: xFor(Date.parse(from.at)), y: yFor(from.score) },
        end: { x: xFor(Date.parse(to.at)), y: yFor(to.score) },
        thickness: 1.3,
        color: ACCENT,
      });
    }
    for (const point of scans) {
      const x = xFor(Date.parse(point.at));
      const y = yFor(point.score);
      sheet.page.drawCircle({ x, y, size: 2.4, color: WHITE });
      sheet.page.drawCircle({ x, y, size: 2.4, borderColor: ACCENT, borderWidth: 0.9 });
    }

    // The newest point, labelled: the one number a reader looks for first.
    const last = scans[scans.length - 1];
    if (last) {
      const x = xFor(Date.parse(last.at));
      const y = yFor(last.score);
      const label = String(last.score);
      const labelW = font.num.widthOfTextAtSize(label, 9);
      const labelX = x + 8 + labelW > left + width ? x - labelW - 8 : x + 8;
      write(sheet.page, label, { x: labelX, y: y + 8, size: 9, font: font.num, color: ACCENT });
    }

    const weeks = report.series.weeks;
    if (weeks.length > 0) {
      write(sheet.page, monthDay(weeks[0]!.start), { x: left, y: chartTop - chartH - 11, size: 6.2, font: font.body, color: MUTED });
      const lastLabel = monthDay(weeks[weeks.length - 1]!.start);
      write(sheet.page, lastLabel, {
        x: left + width - font.body.widthOfTextAtSize(lastLabel, 6.2),
        y: chartTop - chartH - 11,
        size: 6.2,
        font: font.body,
        color: MUTED,
      });
    }

    sheet.y = chartTop - chartH - 24;
  } else {
    sheet.para("Not enough reviews in the window to draw a trend.", { size: 8.4, color: MUTED, gap: 10 });
  }

  sheet.micro("FINDINGS INTRODUCED PER WEEK");
  sheet.space(6);
  const weeks = report.series.weeks;
  if (weeks.length > 0) {
    const barMax = Math.max(1, ...weeks.map((week) => week.introduced));
    const barH = 66;
    const barTop = sheet.y;
    sheet.ensure(barH + 22);
    const slot = CONTENT_W / weeks.length;
    const barW = Math.min(26, slot * 0.52);
    sheet.page.drawLine({
      start: { x: MARGIN, y: barTop - barH },
      end: { x: MARGIN + CONTENT_W, y: barTop - barH },
      thickness: 0.6,
      color: LINE,
    });
    weeks.forEach((week, index) => {
      const x = MARGIN + index * slot + (slot - barW) / 2;
      let y = barTop - barH;
      const stack: Array<[number, RGB]> = [
        [week.findings.low, severityColor("low")],
        [week.findings.medium, severityColor("medium")],
        [week.findings.high, severityColor("high")],
        [week.findings.critical, severityColor("critical")],
      ];
      const total = stack.reduce((sum, [count]) => sum + count, 0) || 1;
      for (const [count, color] of stack) {
        if (count === 0) continue;
        const height = Math.max(1.2, (count / Math.max(barMax, total)) * barH);
        sheet.page.drawRectangle({ x, y, width: barW, height, color });
        y += height;
      }
      if (total === 0) {
        sheet.page.drawRectangle({ x, y, width: barW, height: 1, color: LINE });
      }
      if (index === 0 || index === weeks.length - 1) {
        const label = monthDay(week.start);
        write(sheet.page, label, {
          x: index === 0 ? x : x + barW - font.body.widthOfTextAtSize(label, 6.2),
          y: barTop - barH - 11,
          size: 6.2,
          font: font.body,
          color: MUTED,
        });
      }
    });
    sheet.y = barTop - barH - 22;

    const legend = [
      ["Critical", severityColor("critical")],
      ["High", severityColor("high")],
      ["Medium", severityColor("medium")],
      ["Low", severityColor("low")],
    ] as const;
    let legendX = MARGIN;
    sheet.ensure(12);
    for (const [label, color] of legend) {
      sheet.page.drawRectangle({ x: legendX, y: sheet.y - 7.2, width: 6, height: 6, color });
      write(sheet.page, label, { x: legendX + 9, y: sheet.y - 7, size: 6.8, font: font.body, color: INK_2 });
      legendX += 9 + font.body.widthOfTextAtSize(label, 6.8) + 16;
    }
    sheet.space(12);
  }

  const worstFiles = [...report.files]
    .filter((file) => file.findings > 0)
    .sort((a, b) => b.findings - a.findings || a.path.localeCompare(b.path))
    .slice(0, 5);
  if (worstFiles.length > 0) {
    const rowH = 14;
    const blockH = 18 + worstFiles.length * rowH;
    if (sheet.y - blockH >= FLOOR) {
      sheet.space(14);
      sheet.micro("FILES WITH THE MOST OPEN FINDINGS");
      sheet.space(4);
      for (const file of worstFiles) {
        const top = sheet.y;
        write(sheet.page, fit(file.path, font.mono, 7.2, CONTENT_W - 170), {
          x: MARGIN,
          y: top - 10,
          size: 7.2,
          font: font.mono,
          color: INK_2,
        });
        const detail = [
          `${file.findings} ${file.findings === 1 ? "finding" : "findings"}`,
          file.counts.critical > 0 ? `${file.counts.critical} critical` : null,
          file.counts.high > 0 ? `${file.counts.high} high` : null,
        ]
          .filter(Boolean)
          .join("  \u00b7  ");
        write(sheet.page, detail, {
          x: MARGIN + CONTENT_W - font.body.widthOfTextAtSize(detail, 7.2),
          y: top - 10,
          size: 7.2,
          font: font.body,
          color: MUTED,
        });
        sheet.page.drawLine({
          start: { x: MARGIN, y: top - rowH + 2 },
          end: { x: MARGIN + CONTENT_W, y: top - rowH + 2 },
          thickness: 0.5,
          color: LINE_SOFT,
        });
        sheet.space(rowH);
      }
    }
  }

  // ------------------------------------------------------------ treatment
  if (report.prescriptions.length > 0) {
    sheet.begin();
    sheet.section("Treatment", `SECTION 3 · ${chartSlot("tx").code}`);
    sheet.mark("3", "Treatment");
    sheet.para(
      "Ranked by severity and spread. Each line is one rule, one fix, and every place in the repository it was found.",
      { size: 8.8, color: INK_2, gap: 14 },
    );

    for (const item of report.prescriptions) {
      sheet.ensure(86);
      const top = sheet.y;
      const severity = severityColor(item.severity);
      const chipLabel = PRIORITY_LABEL[item.priority];
      const chipW = font.micro.widthOfTextAtSize(chipLabel, 6) + 12;
      sheet.page.drawRectangle({ x: MARGIN, y: top - 12, width: chipW, height: 12, color: severity });
      write(sheet.page, chipLabel, { x: MARGIN + 6, y: top - 9.2, size: 6, font: font.micro, color: WHITE });

      const textX = MARGIN + Math.max(chipW + 12, 64);
      write(sheet.page, item.rule, { x: textX, y: top - 10, size: 7.6, font: font.mono, color: severity });
      const countLabel = item.count === 1 ? "1 place" : `${item.count} places`;
      write(sheet.page, countLabel, {
        x: MARGIN + CONTENT_W - font.body.widthOfTextAtSize(countLabel, 7),
        y: top - 10,
        size: 7,
        font: font.body,
        color: MUTED,
      });
      write(sheet.page, fit(item.ruleTitle, font.bodyBold, 10.4, CONTENT_W - (textX - MARGIN) - 60), {
        x: textX,
        y: top - 26,
        size: 10.4,
        font: font.bodyBold,
        color: INK,
      });

      sheet.y = top - 34;
      sheet.para(item.fix, { size: 8.6, color: INK_2, indent: textX - MARGIN, width: MARGIN + CONTENT_W - textX, leading: 11.8 });
      sheet.space(2);

      const places = item.files
        .slice(0, 3)
        .map((file) => `${file.path}:${file.line}`)
        .join("   ");
      const rest = item.files.length > 3 ? `   +${item.files.length - 3} more` : "";
      sheet.ensure(12);
      write(sheet.page, "Where", { x: textX, y: sheet.y - 7, size: 6.4, font: font.micro, color: MUTED });
      write(sheet.page, fit(`${places}${rest}`, font.mono, 6.8, MARGIN + CONTENT_W - textX - 34), {
        x: textX + 34,
        y: sheet.y - 7,
        size: 6.8,
        font: font.mono,
        color: INK_2,
      });
      sheet.space(10);

      const seen = relativeTime(item.firstSeen, new Date(report.generatedAt).getTime());
      sheet.ensure(12);
      write(sheet.page, "First seen", { x: textX, y: sheet.y - 7, size: 6.4, font: font.micro, color: MUTED });
      write(sheet.page, seen, {
        x: textX + 34,
        y: sheet.y - 7,
        size: 7,
        font: font.body,
        color: INK_2,
      });
      sheet.space(14);

      sheet.rule(sheet.y, LINE_SOFT, 0.5);
      sheet.space(12);
    }
  }

  // -------------------------------------------------------------- ledger
  if (report.ledger.length > 0) {
    sheet.begin();
    sheet.section("Findings ledger", `APPENDIX A · ${chartSlot("sx").code}`);
    sheet.mark("A", "Findings ledger");
    const severityLine = (["critical", "high", "medium", "low"] as const)
      .map((severity) => [severity, report.counts[severity]] as const)
      .filter(([, count]) => count > 0)
      .map(([severity, count]) => `${count} ${SEVERITY_LABEL[severity].toLowerCase()}`)
      .join(", ");
    sheet.para(
      `Everything open on the last full scan${scan ? ` (${fullDate(scan.createdAt)})` : ""}: ${report.ledger.length} findings across ${report.panels.filter((panel) => panel.findings > 0).length} panels${severityLine === "" ? "" : ` \u2014 ${severityLine}`}.`,
      { size: 8.8, color: INK_2, gap: 12 },
    );

    const columns = { severity: MARGIN, rule: MARGIN + 58, location: MARGIN + 100, finding: MARGIN + 292, age: MARGIN + CONTENT_W };

    const header = () => {
      sheet.ensure(24);
      const y = sheet.y;
      write(sheet.page, "SEVERITY", { x: columns.severity, y: y - 8, size: 6.4, font: font.micro, color: MUTED });
      write(sheet.page, "RULE", { x: columns.rule, y: y - 8, size: 6.4, font: font.micro, color: MUTED });
      write(sheet.page, "LOCATION", { x: columns.location, y: y - 8, size: 6.4, font: font.micro, color: MUTED });
      write(sheet.page, "FINDING", { x: columns.finding, y: y - 8, size: 6.4, font: font.micro, color: MUTED });
      write(sheet.page, "AGE", { x: columns.age - font.micro.widthOfTextAtSize("AGE", 6.4), y: y - 8, size: 6.4, font: font.micro, color: MUTED });
      sheet.rule(y - 13);
      sheet.y = y - 18;
    };

    header();

    const ledger = [...report.ledger].sort(
      (a, b) => SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity] || b.ageDays - a.ageDays,
    );
    for (const finding of ledger) {
      const titleLines = wrap(finding.title, font.body, 8.2, columns.finding - columns.location - 16);
      const rowH = Math.max(22, 13 + (Math.min(2, titleLines.length) - 1) * 10.4);
      if (sheet.y - rowH < FLOOR) {
        sheet.begin();
        header();
      }
      const top = sheet.y;
      const color = severityColor(finding.severity);
      sheet.page.drawCircle({ x: columns.severity + 2.4, y: top - 7.4, size: 1.9, color });
      write(sheet.page, SEVERITY_LABEL[finding.severity], {
        x: columns.severity + 8,
        y: top - 10,
        size: 7.6,
        font: font.body,
        color: INK_2,
      });
      write(sheet.page, finding.rule, { x: columns.rule, y: top - 10, size: 7, font: font.mono, color: INK_2 });
      write(sheet.page, fit(finding.path, font.mono, 6.6, columns.finding - columns.location - 10), {
        x: columns.location,
        y: top - 10,
        size: 7,
        font: font.mono,
        color: ACCENT,
      });
      titleLines.slice(0, 2).forEach((row, index) => {
        write(sheet.page, row, { x: columns.finding, y: top - 10 - index * 10.2, size: 8.2, font: font.body, color: INK });
      });
      const age = `${finding.ageDays}d`;
      write(sheet.page, age, {
        x: columns.age - font.body.widthOfTextAtSize(age, 7),
        y: top - 10,
        size: 7,
        font: font.body,
        color: MUTED,
      });
      sheet.page.drawLine({
        start: { x: MARGIN, y: top - rowH + 2 },
        end: { x: MARGIN + CONTENT_W, y: top - rowH + 2 },
        thickness: 0.5,
        color: LINE_SOFT,
      });
      sheet.space(rowH);
    }
  }

  // -------------------------------------------------------------- method
  sheet.space(20);
  sheet.ensure(150);
  sheet.section("How this report was made", "APPENDIX B");
  sheet.mark("B", "How this report was made");
  sheet.para(
    "A repository is scored by its last full scan, never by a pull request: a diff can be clean while the branch it lands on is not. The score starts at 100 and subtracts 25 per critical finding, 10 per high, 3 per medium and 1 per low, floored at 0. Movement is measured against the previous full scan.",
    { size: 8.6, color: INK_2, leading: 12.4, gap: 6 },
  );
  sheet.para(
    `The window holds the most recent reviews the API returns (${report.stats.reviews} here, ${report.stats.fullScans} of them full scans). Findings are read from the newest full scan, and each one keeps the commit and file it came from. Only public review data is used \u2014 the dashboard never reads repository contents, and private repositories are never served.`,
    { size: 8.6, color: INK_2, leading: 12.4, gap: 10 },
  );
  sheet.space(10);
  sheet.rule(sheet.y, LINE_SOFT, 0.5);
  sheet.space(14);
  sheet.micro("REFERENCES");
  sheet.space(6);

  const references: Array<[string, string]> = [
    ["Repository", `github.com/${report.fullName}`],
    [
      "Last full scan",
      scan ? `${shortSha(scan.commitSha)}  \u00b7  ${fullDate(scan.createdAt)}  \u00b7  ${scan.pass} pass` : "no full scan stored",
    ],
    ["Rule catalogue", "docs/Rules.md in the repository"],
    ["Generated", fullDate(report.generatedAt)],
  ];
  for (const [label, value] of references) {
    sheet.ensure(18);
    const top = sheet.y;
    write(sheet.page, label, { x: MARGIN, y: top - 8, size: 6.4, font: font.micro, color: MUTED });
    const text = fit(value, font.body, 7.8, 330);
    write(sheet.page, text, {
      x: MARGIN + CONTENT_W - font.body.widthOfTextAtSize(text, 7.8),
      y: top - 8,
      size: 7.8,
      font: font.body,
      color: INK_2,
    });
    sheet.page.drawLine({
      start: { x: MARGIN, y: top - 14 },
      end: { x: MARGIN + CONTENT_W, y: top - 14 },
      thickness: 0.5,
      color: LINE_SOFT,
    });
    sheet.space(16);
  }

  sheet.space(10);
  sheet.para(
    "Prepared by repo-doctor analytics. The score, the ledger and the treatment steps all come from the same review payload the dashboard reads.",
    { size: 7.4, color: MUTED, font: font.italic, leading: 10.4 },
  );

  sheet.contents(coverEnd - 24);

  sheet.finish(
    `${report.fullName}${options.sample ? "  \u00b7  synthetic sample data" : ""}`,
    options.sample ? "repo-doctor  \u00b7  synthetic sample data" : "repo-doctor  \u00b7  analytics",
  );

  return doc;
}

/** The bytes of the analysis, for tests and for anything that wants to store it. */
export async function buildReportPdf(report: Report, options: { sample?: boolean } = {}): Promise<Uint8Array> {
  const doc = await buildDocument(report, options);
  return doc.save();
}

export function pdfFileName(report: Report): string {
  const day = new Date(report.generatedAt).toISOString().slice(0, 10);
  // The owner's casing belongs to the owner: `Jivaansh-Yadav`, never `jivaansh-yadav`. Only the
  // characters a file name cannot carry are folded, so the download reads like the repository does.
  const slug = `${report.repository.owner}-${report.repository.name}`.replace(/[^A-Za-z0-9-]+/g, "-");
  return `repo-doctor-${slug}-${day}.pdf`;
}

/** Builds the document and hands it to the browser as a download. */
export async function downloadReportPdf(report: Report, options: { sample?: boolean } = {}): Promise<void> {
  const bytes = await buildReportPdf(report, options);
  const blob = new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = pdfFileName(report);
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

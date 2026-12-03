import { DAYS, meetingKind, meetingTypeLabel, type Offering, type Section } from './schedule';
import { blockLayout, meetingTypeShort, timeRange, visibleRange, type TimeRange } from './scheduleBlock';
import { assignColors, blockPaint, SCHEDULE_PALETTE } from './scheduleColors';

/**
 * Exportar el horario armado: copiar los NRC para la toma de ramos real,
 * descargar un .ics para importarlo al calendario, o una imagen para
 * compartirlo. Todo se genera en el navegador, sin librerías externas.
 */

export interface ScheduleItem {
  /** Código del ramo en el horario (ICC5105). */
  code: string;
  /** Nombre legible, sin «ELECTIVO N ICC:». */
  title: string;
  credits: number;
  section: Section;
  /** «Electivo ICC» cuando el ramo es un electivo. */
  badge?: string | null;
  /** Clave de color: la misma que usa la grilla. Por defecto, el código. */
  colorKey?: string;
}

// ─── Copiar NRC ───────────────────────────────────────────────────

/** Lista de NRC uno por línea, con el ramo al lado, lista para pegar/leer. */
export function buildNrcList(items: ScheduleItem[]): string {
  return items
    .filter((it) => it.section.hasNrc)
    .map(
      (it) =>
        `${[it.section.nrc, ...it.section.extraNrcs].join(', ')}  ·  ${it.title} (Sección ${it.section.section})`,
    )
    .join('\n');
}

/** Solo los números de NRC, separados por coma (para pegar en Banner). */
export function buildNrcCsv(items: ScheduleItem[]): string {
  return items
    .filter((it) => it.section.hasNrc)
    .flatMap((it) => [it.section.nrc, ...it.section.extraNrcs])
    .join(', ');
}

export async function copyToClipboard(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

// ─── Exportar a calendario (.ics) ─────────────────────────────────

const ICS_DOW = ['MO', 'TU', 'WE', 'TH', 'FR'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Escapa texto para un campo ICS (coma, punto y coma, backslash, saltos de línea). */
function escapeIcs(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/;/g, '\\;').replace(/\n/g, '\\n');
}

/** Pliega una línea a <=74 caracteres por línea física, como exige RFC 5545. */
function foldLine(line: string): string {
  if (line.length <= 74) return line;
  let out = line.slice(0, 74);
  let rest = line.slice(74);
  while (rest.length > 0) {
    out += '\r\n ' + rest.slice(0, 73);
    rest = rest.slice(73);
  }
  return out;
}

/** Primera fecha >= startDate cuyo día de semana coincide con `dayIndex` (0=lun). */
function firstOccurrence(startDateISO: string, dayIndex: number): Date {
  const d = new Date(`${startDateISO}T00:00:00`);
  const targetDow = dayIndex + 1; // JS: lunes=1 … viernes=5
  const diff = (targetDow - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + diff);
  return d;
}

/** Fecha+hora local en formato ICS "flotante" (sin Z ni TZID): YYYYMMDDTHHMMSS. */
function icsLocalDateTime(date: Date, minutesFromMidnight: number): string {
  const y = date.getFullYear();
  const mo = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const h = pad2(Math.floor(minutesFromMidnight / 60));
  const mi = pad2(minutesFromMidnight % 60);
  return `${y}${mo}${d}T${h}${mi}00`;
}

function icsStamp(date: Date): string {
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(
    date.getUTCHours(),
  )}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
}

/**
 * Genera un calendario .ics con un evento recurrente semanal por cada bloque
 * (clase, ayudantía, laboratorio) de los ramos elegidos, en horario local
 * flotante (sin zona horaria: se interpreta con la del dispositivo).
 */
export function buildIcs(items: ScheduleItem[], offering: Offering): string {
  const now = new Date();
  const stamp = icsStamp(now);
  const lines: (string | null)[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Pistachio//Toma de ramos//ES',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcs(`Horario — ${offering.label}`)}`,
  ];

  let n = 0;
  for (const item of items) {
    for (const m of item.section.meetings) {
      if (!m.startDate || !m.endDate) continue;
      n += 1;
      const first = firstOccurrence(m.startDate, m.day);
      const dtstart = icsLocalDateTime(first, m.start);
      const dtend = icsLocalDateTime(first, m.end);
      const until = m.endDate.replace(/-/g, '') + 'T235959';
      const summary = `${item.code} — ${item.title} (${meetingTypeLabel(m.type)})`;
      // Salto de línea real: escapeIcs() lo convierte a la secuencia "\n"
      // literal que exige el formato ICS (si se pre-escapara aquí, quedaría
      // doblemente escapado al pasar por escapeIcs más abajo).
      const description = [
        `Sección ${item.section.section} · NRC ${item.section.nrc}`,
        item.section.professor ? `Profesor: ${item.section.professor}` : null,
      ]
        .filter(Boolean)
        .join('\n');

      lines.push(
        'BEGIN:VEVENT',
        `UID:${item.section.nrc}-${n}@pistachio-app`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${dtstart}`,
        `DTEND:${dtend}`,
        `RRULE:FREQ=WEEKLY;BYDAY=${ICS_DOW[m.day]};UNTIL=${until}`,
        `SUMMARY:${escapeIcs(summary)}`,
        `DESCRIPTION:${escapeIcs(description)}`,
        m.room ? `LOCATION:${escapeIcs(m.room)}` : null,
        'END:VEVENT',
      );
    }
  }

  lines.push('END:VCALENDAR');
  return lines.filter((l): l is string => l !== null).map(foldLine).join('\r\n');
}

export function downloadText(filename: string, content: string, mime = 'text/plain'): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ─── Exportar como imagen (PNG) ────────────────────────────────────

/** Lienzo lógico 16:9; se dibuja a 2x para que se vea nítido. */
export const EXPORT_WIDTH = 1600;
export const EXPORT_HEIGHT = 900;
export const EXPORT_SCALE = 2;

const PAD = 32;
const HEADER_H = 64;
const DAY_H = 30;
const HOUR_COL = 56;
const LEGEND_W = 420;
const GAP = 28;
/** Las tipografías del lienzo son ~1,3 veces las de la grilla en pantalla. */
const TYPE_SCALE = 1.3;

export interface ExportLegendRow {
  key: string;
  name: string;
  code: string;
  nrc: string;
  badge: string | null;
}

export interface ExportLayout {
  width: number;
  height: number;
  /** Rango horario recortado: primer bloque − 30 min … último bloque + 30 min. */
  range: TimeRange;
  grid: { left: number; top: number; width: number; height: number; dayWidth: number; pxPerMin: number };
  legend: ExportLegendRow[];
}

/** Geometría de la imagen: es pura, así que se prueba sin canvas. */
export function computeExportLayout(items: ScheduleItem[]): ExportLayout {
  const range = visibleRange(
    items.flatMap((it) => it.section.meetings),
    { pad: 30, snap: 10, minSpan: 240 },
  );
  const left = PAD + HOUR_COL;
  const width = EXPORT_WIDTH - PAD - LEGEND_W - GAP - left;
  const top = HEADER_H + DAY_H;
  const height = EXPORT_HEIGHT - PAD - top;
  const seen = new Set<string>();
  const legend: ExportLegendRow[] = [];
  for (const it of items) {
    const key = it.colorKey ?? it.code;
    if (seen.has(key)) continue;
    seen.add(key);
    legend.push({
      key,
      name: it.title,
      code: it.code,
      nrc: it.section.hasNrc ? [it.section.nrc, ...it.section.extraNrcs].join(', ') : 'sin NRC',
      badge: it.badge ?? null,
    });
  }
  return {
    width: EXPORT_WIDTH,
    height: EXPORT_HEIGHT,
    range,
    grid: { left, top, width, height, dayWidth: width / 5, pxPerMin: height / (range.end - range.start) },
    legend,
  };
}

const FONT = (weight: number, px: number) => `${weight} ${px}px Inter, -apple-system, 'Segoe UI', sans-serif`;

/** Carga las tipografías antes de dibujar: un canvas con la fuente sin cargar sale con la de respaldo. */
export async function ensureFontsLoaded(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  await Promise.all(
    [400, 500, 600, 700].map((w) => document.fonts.load(`${w} 14px Inter`, 'AÁÉÍÓÚÑaeiou0123456789')),
  );
  await document.fonts.ready;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Recorta `text` con «…» para que quepa en `maxWidth` (con la fuente ya fijada en el contexto). */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s.trimEnd()}…`).width > maxWidth) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

/** Parte `text` en hasta `maxLines` líneas; la última lleva «…» si se corta. */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i];
    if (ctx.measureText(next).width <= maxWidth || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = words[i];
      if (lines.length === maxLines - 1) {
        cur = words.slice(i).join(' ');
        break;
      }
    }
  }
  lines.push(cur);
  return lines.slice(0, maxLines).map((l, i, arr) => (i === arr.length - 1 ? fitText(ctx, l, maxWidth) : l));
}

function drawStripes(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, k: number) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = 5.5 * k;
  const step = 11 * k * Math.SQRT2;
  for (let d = -h; d < w + h; d += step) {
    ctx.beginPath();
    ctx.moveTo(x + d, y + h);
    ctx.lineTo(x + d + h, y);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Dibuja el horario en un canvas 16:9 a 2x. Mismos colores, tratamientos por
 * tipo y jerarquía (nombre > horario > código/tipo) que la grilla, con el rango
 * horario recortado y una leyenda ramo → código → NRC. Espera a las fuentes.
 */
export async function renderScheduleCanvas(
  items: ScheduleItem[],
  offeringLabel: string,
): Promise<HTMLCanvasElement> {
  await ensureFontsLoaded();
  const L = computeExportLayout(items);
  const { grid, range } = L;
  const colorByCode = assignColors(items.map((it) => it.colorKey ?? it.code));

  const canvas = document.createElement('canvas');
  canvas.width = L.width * EXPORT_SCALE;
  canvas.height = L.height * EXPORT_SCALE;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(EXPORT_SCALE, EXPORT_SCALE);
  ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, L.width, L.height);

  // Encabezado
  const totalSct = items.reduce((s, it) => s + (it.credits || 0), 0);
  ctx.fillStyle = '#191917';
  ctx.font = FONT(700, 26);
  ctx.fillText('Mi horario', PAD, 44);
  ctx.fillStyle = '#6B6B66';
  ctx.font = FONT(400, 15);
  ctx.fillText(`${offeringLabel} · ${items.length} ramos · ${totalSct} SCT`, PAD + 148, 44);

  // Días y líneas de hora
  ctx.textAlign = 'center';
  ctx.fillStyle = '#191917';
  ctx.font = FONT(600, 14);
  DAYS.forEach((day, d) => ctx.fillText(day, grid.left + d * grid.dayWidth + grid.dayWidth / 2, HEADER_H + 20));
  ctx.textAlign = 'left';

  ctx.strokeStyle = '#ECEBE8';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#9C9C96';
  ctx.font = FONT(400, 12);
  for (let t = Math.ceil(range.start / 60) * 60; t <= range.end; t += 60) {
    const y = grid.top + (t - range.start) * grid.pxPerMin;
    ctx.fillText(`${t / 60}:00`, PAD, y + 4);
    ctx.beginPath();
    ctx.moveTo(grid.left, y);
    ctx.lineTo(grid.left + grid.width, y);
    ctx.stroke();
  }
  ctx.strokeStyle = '#DEDCD7';
  for (let d = 0; d <= 5; d++) {
    const x = grid.left + d * grid.dayWidth;
    ctx.beginPath();
    ctx.moveTo(x, grid.top);
    ctx.lineTo(x, grid.top + grid.height);
    ctx.stroke();
  }
  ctx.strokeStyle = '#DEDCD7';
  roundRectPath(ctx, grid.left, grid.top, grid.width, grid.height, 6);
  ctx.stroke();

  // Bloques
  const k = TYPE_SCALE;
  for (const item of items) {
    const color = SCHEDULE_PALETTE[colorByCode.get(item.colorKey ?? item.code) ?? 0];
    for (const m of item.section.meetings) {
      const paint = blockPaint(color, meetingKind(m.type));
      const x = grid.left + m.day * grid.dayWidth + 3;
      const y = grid.top + (m.start - range.start) * grid.pxPerMin + 1;
      const w = grid.dayWidth - 6;
      const h = (m.end - m.start) * grid.pxPerMin - 2;

      ctx.save();
      roundRectPath(ctx, x, y, w, h, 7);
      ctx.fillStyle = paint.fill;
      ctx.fill();
      ctx.clip();
      if (paint.stripes) drawStripes(ctx, x, y, w, h, paint.stripes, k);
      ctx.restore();
      ctx.strokeStyle = paint.border;
      ctx.lineWidth = paint.borderWidth;
      roundRectPath(ctx, x + paint.borderWidth / 2, y + paint.borderWidth / 2, w - paint.borderWidth, h - paint.borderWidth, 7);
      ctx.stroke();

      // Contenido: misma prioridad y mismas reglas que la grilla.
      const layout = blockLayout(h, Boolean(item.badge), k);
      const px = x + paint.borderWidth + 7;
      const innerW = w - 2 * (paint.borderWidth + 7);
      let cy = y + paint.borderWidth + 4 * k;
      ctx.fillStyle = paint.text;
      if (layout.showBadge && item.badge) {
        ctx.font = FONT(700, 8 * k);
        ctx.fillText(fitText(ctx, item.badge.toUpperCase(), innerW), px, cy + 8 * k);
        cy += 10 * k;
      }
      ctx.font = FONT(600, 10 * k);
      for (const line of wrapText(ctx, item.title, innerW, layout.nameLines)) {
        ctx.fillText(line, px, cy + 9 * k);
        cy += 11 * k;
      }
      if (layout.showTime) {
        ctx.font = FONT(400, 9 * k);
        ctx.fillText(timeRange(m.start, m.end), px, cy + 9 * k);
        cy += 11 * k;
      }
      if (layout.showFooter) {
        const chip = meetingTypeShort(m.type).toUpperCase();
        ctx.font = FONT(700, 8 * k);
        const chipW = ctx.measureText(chip).width + 10;
        const baseY = y + h - paint.borderWidth - 4 * k;
        ctx.fillStyle = paint.chipFill;
        roundRectPath(ctx, x + w - paint.borderWidth - 7 - chipW, baseY - 11 * k, chipW, 12 * k, 3);
        ctx.fill();
        ctx.fillStyle = paint.chipText;
        ctx.fillText(chip, x + w - paint.borderWidth - 7 - chipW + 5, baseY - 2 * k);
        ctx.fillStyle = paint.text;
        ctx.font = FONT(400, 9 * k);
        ctx.fillText(fitText(ctx, item.code, innerW - chipW - 6), px, baseY - 2 * k);
      }
    }
  }

  // Leyenda: ramo → código → NRC
  const lx = L.width - PAD - LEGEND_W;
  ctx.fillStyle = '#191917';
  ctx.font = FONT(700, 15);
  ctx.fillText('Ramos y NRC', lx, grid.top - 8);
  const keyH = 74;
  const availH = grid.height - keyH;
  const rowH = Math.min(58, availH / Math.max(L.legend.length, 1));
  L.legend.forEach((row, i) => {
    const ry = grid.top + i * rowH;
    const color = SCHEDULE_PALETTE[colorByCode.get(row.key) ?? 0];
    ctx.fillStyle = color.solid;
    roundRectPath(ctx, lx, ry + 4, 14, 14, 4);
    ctx.fill();
    ctx.fillStyle = '#191917';
    ctx.font = FONT(600, 14);
    ctx.fillText(fitText(ctx, row.name, LEGEND_W - 26), lx + 26, ry + 17);
    ctx.fillStyle = '#6B6B66';
    ctx.font = FONT(400, 12);
    const sub = `${row.badge ? `${row.badge} · ` : ''}${row.code} · NRC ${row.nrc}`;
    ctx.fillText(fitText(ctx, sub, LEGEND_W - 26), lx + 26, ry + 35);
  });

  // Clave de tratamientos por tipo
  const ky = grid.top + grid.height - keyH + 18;
  ctx.fillStyle = '#9C9C96';
  ctx.font = FONT(600, 11);
  ctx.fillText('TIPO DE REUNIÓN', lx, ky);
  const sample = SCHEDULE_PALETTE[0];
  (['class', 'ayud', 'lab'] as const).forEach((kind, i) => {
    const p = blockPaint(sample, kind);
    const sx = lx + i * 134;
    ctx.save();
    roundRectPath(ctx, sx, ky + 10, 22, 16, 4);
    ctx.fillStyle = p.fill;
    ctx.fill();
    ctx.clip();
    if (p.stripes) drawStripes(ctx, sx, ky + 10, 22, 16, p.stripes, 0.8);
    ctx.restore();
    ctx.strokeStyle = p.border;
    ctx.lineWidth = Math.min(p.borderWidth, 2);
    roundRectPath(ctx, sx, ky + 10, 22, 16, 4);
    ctx.stroke();
    ctx.fillStyle = '#6B6B66';
    ctx.font = FONT(400, 12);
    ctx.fillText(kind === 'class' ? 'Clase' : kind === 'ayud' ? 'Ayudantía' : 'Laboratorio', sx + 30, ky + 23);
  });

  return canvas;
}

export function downloadCanvasPng(canvas: HTMLCanvasElement, filename: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }, 'image/png');
}

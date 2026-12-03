import { meetingKind, meetingTypeLabel, minutesToHHMM, type Section } from './schedule';

/**
 * Qué muestra un bloque del horario y cómo se recorta. La grilla en pantalla y
 * la imagen exportada usan estas mismas reglas, así que tienen la misma
 * jerarquía: nombre del ramo > horario > código y tipo.
 */

/** Chip corto del tipo de reunión (el nombre completo va en el tooltip). */
export function meetingTypeShort(type: string): string {
  const kind = meetingKind(type);
  return kind === 'class' ? 'Clase' : kind === 'ayud' ? 'Ayud.' : 'Lab';
}

export const timeRange = (start: number, end: number) => `${minutesToHHMM(start)}–${minutesToHHMM(end)}`;

export interface BlockLayout {
  /** Líneas disponibles para el nombre (1–3); el resto se corta con «…». */
  nameLines: number;
  showTime: boolean;
  /** Fila con el código y el chip del tipo. */
  showFooter: boolean;
  /** Etiqueta del electivo («Electivo ICC»), solo si sobra espacio. */
  showBadge: boolean;
}

// Alturas de cada fila en px a escala 1 (tipografía de 9–10 px).
const ROW_NAME = 11;
const ROW_TIME = 11;
const ROW_FOOTER = 14;
const ROW_BADGE = 10;
const PADDING = 6;

/**
 * Decide qué entra según el alto del bloque, por prioridad: el nombre siempre
 * (aunque sea cortado), luego el horario, luego código + tipo, luego más líneas
 * de nombre y por último la etiqueta de electivo. Nunca se desborda: lo que no
 * cabe simplemente no se dibuja.
 */
export function blockLayout(heightPx: number, hasBadge: boolean, scale = 1): BlockLayout {
  let rem = heightPx / scale - PADDING - ROW_NAME;
  const showTime = rem >= ROW_TIME;
  if (showTime) rem -= ROW_TIME;
  const showFooter = rem >= ROW_FOOTER;
  if (showFooter) rem -= ROW_FOOTER;
  const extra = Math.max(0, Math.min(2, Math.floor(rem / ROW_NAME)));
  rem -= extra * ROW_NAME;
  const showBadge = hasBadge && rem >= ROW_BADGE;
  return { nameLines: 1 + extra, showTime, showFooter, showBadge };
}

export interface BlockInfo {
  title: string;
  badge: string | null;
  /** Código del ramo en el horario (ICC5105). */
  code: string;
  type: string;
  start: number;
  end: number;
  room: string;
  section: Section;
}

/**
 * Detalle completo para el tooltip. El NRC solo aparece aquí (y en la lista de
 * ramos), nunca dentro del bloque.
 */
export function blockTooltip(b: BlockInfo): string {
  const lines = [
    b.badge ? `${b.title} (${b.badge})` : b.title,
    `${meetingTypeLabel(b.type)} · ${timeRange(b.start, b.end)}`,
    `${b.code} · Sección ${b.section.section}${b.section.hasNrc ? ` · NRC ${b.section.nrc}` : ''}`,
  ];
  if (b.room) lines.push(`Sala ${b.room}`);
  if (b.section.professor) lines.push(b.section.professor);
  return lines.join('\n');
}

export interface TimeRange {
  start: number;
  end: number;
}

/**
 * Rango horario a dibujar: del primer al último bloque con `pad` minutos de
 * margen, ajustado hacia afuera a múltiplos de `snap`. Evita las grillas altas
 * y vacías de 8:00 a 21:00 cuando el horario ocupa media jornada.
 */
export function visibleRange(
  blocks: TimeRange[],
  { pad = 30, snap = 30, minSpan = 240, floor = 7 * 60, ceil = 22 * 60 } = {},
): TimeRange {
  if (blocks.length === 0) return { start: 8 * 60, end: 14 * 60 };
  let start = Math.floor((Math.min(...blocks.map((b) => b.start)) - pad) / snap) * snap;
  let end = Math.ceil((Math.max(...blocks.map((b) => b.end)) + pad) / snap) * snap;
  start = Math.max(floor, start);
  end = Math.min(ceil, end);
  if (end - start < minSpan) end = Math.min(ceil, start + minSpan);
  if (end - start < minSpan) start = Math.max(floor, end - minSpan);
  return { start, end };
}

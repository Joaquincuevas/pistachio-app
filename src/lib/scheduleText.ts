/**
 * Utilidades de texto del horario: normalizar títulos para compararlos, mostrar
 * nombres legibles (el Excel viene en MAYÚSCULAS, sin tildes ni ñ) y medir la
 * similitud entre títulos para sugerir coincidencias dudosas.
 */

export const stripAccents = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

// ─── Electivos ───────────────────────────────────────────────────

export interface ElectiveInfo {
  /** El título empieza con "ELECTIVO …:". */
  isElective: boolean;
  /** Especialidad explícita del prefijo ("ELECTIVO 2 ICC: …" → "ICC"), si trae una. */
  tag: string | null;
  /** Título sin el prefijo. */
  rest: string;
}

/**
 * Los electivos vienen como "ELECTIVO 2 ICC: RECONOCIMIENTO VISUAL…",
 * "ELECTIVO 5: REINFORCEMENT LEARNING", "ELECTIVO INDUSTRIAL 1: …" o "ELECTIVO: …".
 */
export function parseElective(rawTitle: string): ElectiveInfo {
  const t = stripAccents(rawTitle).toUpperCase().trim();
  const m = t.match(/^ELECTIVO\b([^:]{0,30}):\s*(.*)$/);
  if (!m) return { isElective: false, tag: null, rest: t };
  const tag = m[1].match(/\b[A-Z]{3}\b/)?.[0] ?? null;
  return { isElective: true, tag, rest: m[2] };
}

/** Etiqueta corta del electivo para un badge: "Electivo ICC", "Electivo industrial" o "Electivo". */
export function electiveBadge(rawTitle: string): string | null {
  const t = stripAccents(rawTitle).toUpperCase().trim();
  const m = t.match(/^ELECTIVO\b([^:]{0,30}):/);
  if (!m) return null;
  const tag = m[1].match(/\b[A-Z]{3}\b/)?.[0];
  if (tag) return `Electivo ${tag}`;
  if (/INDUSTRIAL/.test(m[1])) return 'Electivo industrial';
  return 'Electivo';
}

// ─── Normalización para comparar ─────────────────────────────────

/**
 * Forma canónica de un título para compararlo: mayúsculas, sin tildes, sin el
 * prefijo "ELECTIVO…:", sin paréntesis ("(IOC/ICQ/HI)") y sin puntuación.
 */
export function normalizeTitle(raw: string): string {
  return parseElective(raw)
    .rest.replace(/\([^)]*\)/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

// ─── Similitud (token-set ratio) ─────────────────────────────────

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Similitud 0–1 entre dos cadenas (1 = idénticas). */
function ratio(a: string, b: string): number {
  const len = Math.max(a.length, b.length);
  return len === 0 ? 1 : 1 - levenshtein(a, b) / len;
}

const isNumeral = (tok: string) => /^(\d+|[IVX]+)$/.test(tok);

/**
 * Token-set ratio entre dos títulos ya normalizados: ignora el orden de las
 * palabras y las repetidas, y compara "lo común + lo propio" de cada lado. A
 * diferencia del token-set clásico NO da 100 % cuando un título está contenido
 * en el otro: "SISTEMAS ELECTRONICOS" y "SISTEMAS ELECTRONICOS AVANZADOS" son
 * ramos distintos. Devuelve 0 cuando solo se distinguen por un numeral
 * ("CALCULO I" vs "CALCULO II").
 */
export function tokenSetRatio(a: string, b: string): number {
  const ta = new Set(a.split(' ').filter(Boolean));
  const tb = new Set(b.split(' ').filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return 0;
  const inter = [...ta].filter((t) => tb.has(t)).sort();
  const onlyA = [...ta].filter((t) => !tb.has(t)).sort();
  const onlyB = [...tb].filter((t) => !ta.has(t)).sort();
  if ([...onlyA, ...onlyB].some(isNumeral)) return 0;
  const s1 = [...inter, ...onlyA].join(' ');
  const s2 = [...inter, ...onlyB].join(' ');
  return ratio(s1, s2);
}

// ─── Nombres legibles ────────────────────────────────────────────

const SMALL_WORDS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'E', 'O', 'U', 'EN', 'A', 'AL', 'CON', 'PARA', 'POR', 'SIN', 'SU', 'UN', 'UNA', 'AND', 'OF', 'THE', 'IN', 'FOR', 'TO', 'ON']);
const ACRONYMS = new Set(['ICC', 'IOC', 'ICI', 'ICE', 'ICA', 'ICQ', 'IA', 'TI', 'IOT', 'CAD', 'BIM', 'SQL', 'UML', 'AI', 'ML', 'HI', 'SCT', 'PLC', 'DSP', 'VLSI', 'CPU', 'GPU', 'API', 'WEB']);

/** "ALGEBRA LINEAL" → "Algebra Lineal"; respeta numerales romanos, siglas y conectores. */
export function titleCase(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w, i) => {
      const bare = w.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]/g, '');
      const up = bare.toUpperCase();
      if (!bare) return w;
      if (/^[IVX]+$/.test(up) && up.length <= 4) return w.toUpperCase();
      if (ACRONYMS.has(up)) return w.toUpperCase();
      if (/\d/.test(bare)) return w.toUpperCase();
      if (i > 0 && SMALL_WORDS.has(up)) return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    })
    .join(' ');
}

export interface DisplayTitle {
  /** Nombre legible del ramo, sin "ELECTIVO N ICC:". */
  name: string;
  /** "Electivo ICC" cuando el título era un electivo; va aparte, como badge. */
  badge: string | null;
}

/** Título de pantalla a partir del título crudo del Excel. */
export function displayTitle(rawTitle: string): DisplayTitle {
  const badge = electiveBadge(rawTitle);
  const body = parseElective(rawTitle).rest.replace(/\s*\([^)]*\)\s*$/, '');
  return { name: titleCase(body), badge };
}

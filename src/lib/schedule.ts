import type { CourseStatus, Plan } from '@/types';
import { analyzePlan, eligibleCourses, type Term } from './advisor';

/**
 * Horario oficial del próximo semestre (el Excel que la Facultad sube a Canvas).
 * Se parsea en el navegador: el alumno sube su archivo y todo se maneja local,
 * sin servidor ni API. El cruce con la malla vive en `scheduleMatch.ts` y el
 * armado sin topes en `scheduleSolver.ts`.
 */

export const DAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'] as const;
export const DAYS_SHORT = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie'] as const;

/**
 * Tipos de reunión que ocupan un bloque semanal recurrente: clases, ayudantías
 * y laboratorios/talleres (presencial u online). PRBA (pruebas) y EXAM son
 * fechas puntuales, no bloques semanales, y se excluyen a propósito.
 *
 * La leyenda del Excel dice "LABT" pero la columna trae "LAB/TALLER": se
 * aceptan ambos (y "LAB" por si la Facultad lo abrevia).
 */
const WEEKLY_TYPES = new Set(['CLAS', 'OLIN', 'AYUD', 'AYON', 'LAB/TALLER', 'LABT', 'LAB']);

/** Nombre legible por tipo de reunión, para mostrar en la grilla y el .ics. */
export const MEETING_TYPE_LABELS: Record<string, string> = {
  CLAS: 'Clase',
  OLIN: 'Clase online',
  AYUD: 'Ayudantía',
  AYON: 'Ayudantía online',
  'LAB/TALLER': 'Laboratorio',
  LABT: 'Laboratorio',
  LAB: 'Laboratorio',
};

export const meetingTypeLabel = (type: string): string => MEETING_TYPE_LABELS[type] ?? type;

/** Familia visual de una reunión: define el tratamiento (relleno / claro / rayado). */
export type MeetingKind = 'class' | 'ayud' | 'lab';

export function meetingKind(type: string): MeetingKind {
  if (type === 'CLAS' || type === 'OLIN') return 'class';
  if (type === 'AYUD' || type === 'AYON') return 'ayud';
  return 'lab';
}

export interface Meeting {
  /** 0 = lunes … 4 = viernes. */
  day: number;
  /** Minutos desde medianoche. */
  start: number;
  end: number;
  type: string;
  room: string;
  /** Rango de fechas del semestre en que se repite este bloque (ISO yyyy-mm-dd). */
  startDate: string | null;
  endDate: string | null;
}

export interface Section {
  /**
   * Identificador de la sección: el NRC del sistema (Banner) o, si el Excel
   * trae "sin NRC asociado"/"CREAR", un id sintético `CÓDIGO-SECC`.
   */
  nrc: string;
  /** ¿`nrc` es un NRC real (numérico) que se pueda inscribir? */
  hasNrc: boolean;
  /** Otros NRC con el mismo (código, sección), p. ej. un laboratorio con NRC aparte. */
  extraNrcs: string[];
  /** Código del ramo, ej. "IOC5206" (coincide con el id del catálogo). */
  code: string;
  title: string;
  section: string;
  professor: string;
  /** Código de liga (LC): agrupa secciones cruzadas entre planes, ej. "IN00". */
  lc: string | null;
  /** Años de plan de estudios a los que aplica (vacío = todos). Ej. ["2026","2023"]. */
  plans: string[];
  /** Solo CLAS/AYUD/LAB semanales; PRBA y EXAM no entran. */
  meetings: Meeting[];
}

export interface Offering {
  /** Código del período, ej. "202620". */
  term: string;
  label: string;
  uploadedAt: string;
  fileName: string;
  sections: Section[];
  /** Secciones agrupadas por código de ramo. */
  byCourse: Record<string, Section[]>;
}

const norm = (v: unknown) => (v == null ? '' : String(v).trim());

/** Mayúsculas y sin tildes: para comparar encabezados y títulos. */
export const stripAccents = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

const headerKey = (v: unknown) => stripAccents(norm(v)).toUpperCase();

/** "8:30-10:20" → { start: 510, end: 620 }. Devuelve null si no calza. */
function parseTimeRange(raw: string): { start: number; end: number } | null {
  const m = raw.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  return end > start ? { start, end } : null;
}

export function minutesToHHMM(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** "03/08/2026" (DD/MM/YYYY, como lo exporta la Facultad) → "2026-08-03". */
function parseDDMMYYYY(raw: string): string | null {
  const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [, d, mo, y] = m;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

/** Etiqueta legible del período a partir del código Banner (202620 → 2.º sem 2026). */
function termLabel(term: string): string {
  const m = term.match(/(\d{4})(\d{2})/);
  if (!m) return term;
  const half = m[2] === '20' ? '2.º' : m[2] === '10' ? '1.er' : m[2];
  return `${half} semestre ${m[1]}`;
}

/**
 * Convierte la columna PLAN DE ESTUDIO a un conjunto de años. El Excel la trae
 * sucia: "2027", "PE2027", "PE2026-PE2023", "PE2026, PE2023", "PE2027-PE2026-PE2023"
 * o vacía. Vacía → conjunto vacío, que significa "aplica a todos los planes".
 */
export function parsePlanSet(raw: unknown): string[] {
  const years = new Set<string>();
  for (const m of norm(raw).toUpperCase().matchAll(/(?:PE)?\s*(\d{4})/g)) years.add(m[1]);
  return [...years];
}

/**
 * Años de plan que cubren el plan activo del alumno (`ici-pe2026-datos` → 2026).
 * El PE 2022 se revisó en 2023 y el Excel lo rotula "PE2023", así que ambos valen.
 * Devuelve [] si no se reconoce el año (= no filtrar).
 */
export function userPlanYears(planId: string | undefined | null): string[] {
  const m = planId?.match(/pe(\d{4})/i);
  if (!m) return [];
  return m[1] === '2022' ? ['2022', '2023'] : [m[1]];
}

/** ¿La sección aplica al plan del alumno? Sin dato de plan en alguno de los lados = sí. */
export function sectionAppliesToPlan(section: Pick<Section, 'plans'>, years: string[]): boolean {
  const plans = section.plans ?? [];
  if (plans.length === 0 || years.length === 0) return true;
  return plans.some((p) => years.includes(p));
}

const isNumericNrc = (nrc: string) => /^\d+$/.test(nrc);

/**
 * Convierte las filas crudas de la hoja HORARIO en un `Offering`. Una fila es
 * una reunión de un día; varias filas comparten NRC. Se agrupa por (código,
 * sección) para que CLAS + AYUD + LAB de una misma sección viajen juntos: al
 * elegir una sección se toman todas sus reuniones.
 */
export function parseHorarioRows(rows: unknown[][], fileName: string): Offering {
  const headerRow = rows.findIndex((r) => {
    if (!Array.isArray(r)) return false;
    const keys = r.map(headerKey);
    return keys.includes('NRC') && keys.includes('MATERIA') && keys.includes('SECC.');
  });
  if (headerRow < 0) {
    throw new Error('No reconozco este archivo. Sube el Excel de horario oficial de la Facultad.');
  }
  const col: Record<string, number> = {};
  (rows[headerRow] as unknown[]).forEach((c, i) => {
    if (c != null) col[headerKey(c)] = i;
  });
  for (const k of ['NRC', 'MATERIA', 'CURSO', 'SECC.', 'TITULO', 'TIPO DE REUNION']) {
    if (col[k] == null) throw new Error('El archivo no tiene el formato esperado del horario.');
  }
  const cell = (row: unknown[], key: string) => (col[key] != null ? norm(row[col[key]]) : '');
  const dayCols = ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES'].map((d) => col[d]);

  interface Draft {
    section: Section;
    nrcs: string[];
    classNrc: string | null;
  }
  const drafts = new Map<string, Draft>();

  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const nrc = cell(row, 'NRC');
    if (!nrc) continue;
    // Los códigos de curso traen ceros a la izquierda ("0031"); si Excel los
    // entregó como número, se restituyen.
    const curso = cell(row, 'CURSO');
    const code = (cell(row, 'MATERIA') + (/^\d{1,3}$/.test(curso) ? curso.padStart(4, '0') : curso)).toUpperCase();
    const secc = cell(row, 'SECC.');
    // Con NRC real, (código, sección) identifica la sección. Los pseudo-NRC
    // ("CREAR", "sin NRC asociado") no identifican nada: "DOCIXXX" sección 1
    // agrupa varios ramos de postgrado distintos, así que ahí también cuenta el título.
    const key = isNumericNrc(nrc) ? `${code}#${secc}` : `${code}#${secc}#${cell(row, 'TITULO')}`;

    let d = drafts.get(key);
    if (!d) {
      d = {
        section: {
          nrc: '',
          hasNrc: false,
          extraNrcs: [],
          code,
          title: cell(row, 'TITULO'),
          section: secc,
          professor: '',
          lc: null,
          plans: [],
          meetings: [],
        },
        nrcs: [],
        classNrc: null,
      };
      drafts.set(key, d);
    }
    const s = d.section;
    if (isNumericNrc(nrc) && !d.nrcs.includes(nrc)) d.nrcs.push(nrc);
    s.lc ??= cell(row, 'LC') || null;
    for (const p of parsePlanSet(cell(row, 'PLAN DE ESTUDIO'))) if (!s.plans.includes(p)) s.plans.push(p);
    const prof = cell(row, 'PROFESOR');
    if (!s.professor && prof) s.professor = prof;

    const type = cell(row, 'TIPO DE REUNION').toUpperCase();
    if (!WEEKLY_TYPES.has(type)) continue;
    if (meetingKind(type) === 'class' && isNumericNrc(nrc)) d.classNrc ??= nrc;
    const room = cell(row, 'SALA');
    const startDate = parseDDMMYYYY(cell(row, 'INICIO'));
    const endDate = parseDDMMYYYY(cell(row, 'FIN'));
    for (let day = 0; day < 5; day++) {
      const ci = dayCols[day];
      if (ci == null) continue;
      const range = parseTimeRange(norm(row[ci]));
      if (range) s.meetings.push({ day, ...range, type, room, startDate, endDate });
    }
  }

  const list: Section[] = [];
  const syntheticUsed = new Map<string, number>();
  for (const d of drafts.values()) {
    const s = d.section;
    // NRC principal: el de la clase, si existe; si no, el primero real. Sin NRC
    // real ("sin NRC asociado", "CREAR") se usa un id sintético estable.
    const main = d.classNrc ?? d.nrcs[0] ?? null;
    s.hasNrc = main != null;
    if (main) {
      s.nrc = main;
    } else {
      const base = `${s.code}-${s.section}`;
      const n = syntheticUsed.get(base) ?? 0;
      syntheticUsed.set(base, n + 1);
      s.nrc = n === 0 ? base : `${base}~${n + 1}`;
    }
    s.extraNrcs = d.nrcs.filter((n) => n !== main);
    s.meetings.sort((a, b) => a.day - b.day || a.start - b.start);
    list.push(s);
  }

  const byCourse: Record<string, Section[]> = {};
  for (const s of list) (byCourse[s.code] ??= []).push(s);
  for (const secs of Object.values(byCourse)) {
    secs.sort((a, b) => Number(a.section) - Number(b.section) || a.section.localeCompare(b.section));
  }

  const term = fileName.match(/(\d{6})/)?.[1] ?? '';
  return {
    term,
    label: term ? termLabel(term) : 'Próximo semestre',
    uploadedAt: new Date().toISOString(),
    fileName,
    sections: list,
    byCourse,
  };
}

/**
 * Parsea el Excel de horario (hoja "HORARIO") en el navegador. Carga SheetJS de
 * forma diferida para no engordar el bundle inicial.
 */
export async function parseHorario(data: ArrayBuffer, fileName: string): Promise<Offering> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(data, { type: 'array' });
  const sheetName = wb.SheetNames.find((n) => n.toUpperCase().includes('HORARIO')) ?? wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], {
    header: 1,
    defval: null,
    raw: false,
  });
  return parseHorarioRows(rows, fileName);
}

/**
 * Normaliza un horario guardado por una versión anterior (sin `plans`, `lc`,
 * `hasNrc`…) para que el resto del código pueda asumir el modelo actual.
 */
export function upgradeOffering(offering: Offering): Offering {
  const fix = (s: Section): Section => ({
    ...s,
    hasNrc: s.hasNrc ?? isNumericNrc(s.nrc),
    extraNrcs: s.extraNrcs ?? [],
    lc: s.lc ?? null,
    plans: s.plans ?? [],
  });
  const sections = offering.sections.map(fix);
  const byCourse: Record<string, Section[]> = {};
  for (const s of sections) (byCourse[s.code] ??= []).push(s);
  return { ...offering, sections, byCourse };
}

// ─── Detección de topes ─────────────────────────────────────────

const overlap = (a: Meeting, b: Meeting) => a.day === b.day && a.start < b.end && b.start < a.end;

/** ¿Dos secciones chocan en algún bloque semanal? */
export function sectionsConflict(a: Section, b: Section): boolean {
  return a.meetings.some((m) => b.meetings.some((n) => overlap(m, n)));
}

/** ¿La sección `s` choca con alguna de las ya elegidas? */
export function conflictsWith(s: Section, chosen: Section[]): boolean {
  return chosen.some((c) => c.nrc !== s.nrc && sectionsConflict(s, c));
}

/** ¿La sección trae clase (CLAS/OLIN)? Hay ramos que solo publican LAB/TALLER. */
export function sectionHasClass(s: Section): boolean {
  return s.meetings.some((m) => meetingKind(m.type) === 'class');
}

export interface OfferedCourse {
  code: string;
  title: string;
}

/**
 * Todos los ramos que aparecen en el horario subido (un registro por código),
 * sin filtrar por la malla del alumno. Sirve para la búsqueda libre: minors y
 * otros cupos "slot" se satisfacen con un ramo real cuyo código no calza con el
 * id del slot (ELE1, MINOR2…).
 */
export function listOfferedCourses(offering: Offering): OfferedCourse[] {
  return Object.entries(offering.byCourse)
    .map(([code, sections]) => ({ code, title: sections[0]?.title ?? code }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

// ─── Legado (se retira en los commits siguientes) ──────────────────

export interface ScheduledCourse {
  code: string;
  title: string;
  credits: number;
  section: Section;
  /** Otras secciones del mismo ramo, para poder cambiar. */
  options: Section[];
}

export interface AutoSchedule {
  courses: ScheduledCourse[];
  totalSct: number;
  /** Ramos elegibles y ofrecidos que no cupieron sin tope de horario. */
  unschedulable: { code: string; title: string }[];
}

/**
 * Arma automáticamente un horario sin topes: toma los ramos que el alumno puede
 * y que de verdad se dictan (según el Excel), priorizados por cuánto desbloquean,
 * y elige para cada uno una sección que no choque con las ya agregadas.
 */
export function buildAutoSchedule(
  plan: Plan,
  statuses: Record<string, CourseStatus>,
  offering: Offering,
  term: Term,
  maxSct = 30,
): AutoSchedule {
  const advice = eligibleCourses(analyzePlan(plan, statuses, term));
  const courses: ScheduledCourse[] = [];
  const unschedulable: { code: string; title: string }[] = [];
  const chosen: Section[] = [];
  let totalSct = 0;

  for (const a of advice) {
    const options = offering.byCourse[a.course.id];
    if (!options || options.length === 0) continue; // no se dicta el próximo semestre
    if (totalSct + a.course.credits > maxSct) continue;

    const withMeetings = options.filter((s) => s.meetings.length > 0);
    const pool = withMeetings.length > 0 ? withMeetings : options;
    const pick = pool.find((s) => !conflictsWith(s, chosen));
    if (!pick) {
      unschedulable.push({ code: a.course.id, title: a.course.name });
      continue;
    }
    courses.push({
      code: a.course.id,
      title: a.course.name,
      credits: a.course.credits,
      section: pick,
      options: pool,
    });
    chosen.push(pick);
    totalSct += a.course.credits;
  }

  return { courses, totalSct, unschedulable };
}

/** Cuántos ramos del plan del alumno se dictan el próximo semestre. */
export function offeredCountForPlan(plan: Plan, offering: Offering): number {
  return plan.courses.filter((c) => !c.isSlot && offering.byCourse[c.id]?.length).length;
}

// ─── Colores compartidos (grilla e imagen exportada) ─────────────

/** Paleta suave por ramo (bg / borde / texto), en el lenguaje de la app. */
export const SCHEDULE_PALETTE = [
  { bg: '#EAF2ED', bd: '#4A7C59', tx: '#2F5A3F' },
  { bg: '#E6F0FB', bd: '#4A90E2', tx: '#245B8F' },
  { bg: '#F5EFE3', bd: '#C9A24B', tx: '#7A5F1E' },
  { bg: '#F3E9F7', bd: '#9B6DC0', tx: '#5F3D7A' },
  { bg: '#FBEEE9', bd: '#D8814F', tx: '#8A4A2A' },
  { bg: '#E7F4F0', bd: '#2FA98A', tx: '#1C6B57' },
];

/** Asigna un color estable por código de ramo, en orden de aparición. */
export function buildColorMap(codes: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const code of codes) {
    if (!map.has(code)) map.set(code, map.size % SCHEDULE_PALETTE.length);
  }
  return map;
}

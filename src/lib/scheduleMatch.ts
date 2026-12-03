import type { Course, CourseStatus, Plan, Specialty } from '@/types';
import {
  sectionAppliesToPlan,
  sectionHasClass,
  userPlanYears,
  type Offering,
  type Section,
} from './schedule';
import { normalizeTitle, parseElective, tokenSetRatio } from './scheduleText';

/**
 * Cruce entre la malla del alumno y el Excel de horario. Un mismo ramo existe
 * con códigos distintos según el plan (ING1201/ING1205 "Álgebra Lineal"), los
 * electivos vienen como "ELECTIVO 2 ICC: …" y hay títulos en inglés, así que el
 * código exacto no alcanza. Se prueba, en orden de prioridad:
 *
 *   a) código exacto
 *   b) equivalencia de código (títulos idénticos en el Excel + ramos de igual
 *      nombre en distintos planes del catálogo)
 *   c) título normalizado
 *   d) similitud difusa (token-set ≥ 0.85): solo SUGERENCIA, nunca se agrega sola
 *
 * Los cupos de electivo de la malla se emparejan con cualquier "ELECTIVO …" de
 * la especialidad del alumno.
 */

export const FUZZY_THRESHOLD = 0.85;

export type MatchKind = 'exact' | 'equivalent' | 'title' | 'elective' | 'fuzzy' | 'none';

export interface FuzzySuggestion {
  code: string;
  title: string;
  /** Similitud 0–1. */
  score: number;
}

export interface CourseMatch {
  course: Course;
  kind: MatchKind;
  /** Códigos del horario que cubren este ramo (vacío si no hubo match). */
  codes: string[];
  /** Secciones de esos códigos que aplican al plan del alumno. */
  sections: Section[];
  /** Solo en `fuzzy`: candidatos a revisar a mano. */
  suggestions: FuzzySuggestion[];
  /** true = hay que revisarlo antes de usarlo (coincidencia difusa). */
  review: boolean;
  /** Por qué no hubo match (o por qué es dudoso). */
  reason: string | null;
  /** Se dicta, pero ninguna sección publica clase (p. ej. ICC4101 solo trae LAB). */
  noClass: boolean;
}

export interface MatchResult {
  matches: CourseMatch[];
  byCourseId: Map<string, CourseMatch>;
  /** Secciones visibles (ya filtradas por plan) agrupadas por código del horario. */
  byCode: Record<string, Section[]>;
  /** NRC (o id sintético) → sección. */
  byNrc: Map<string, Section>;
  /** Ramo de la malla que cubre un código del horario (para créditos y nombre). */
  courseForCode: (code: string) => Course | undefined;
  /** Cuántos ramos de la malla (no cupos) se dictan según el horario. */
  offeredCount: number;
}

// ─── Equivalencias ───────────────────────────────────────────────

/** Union-find sobre códigos: dos códigos son equivalentes si están en el mismo grupo. */
export class EquivalenceTable {
  private parent = new Map<string, string>();

  private find(x: string): string {
    let p = this.parent.get(x);
    if (p === undefined) {
      this.parent.set(x, x);
      return x;
    }
    while (p !== this.parent.get(p)) p = this.parent.get(p)!;
    this.parent.set(x, p);
    return p;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }

  /** Todos los códigos equivalentes a `code` (sin incluirlo). */
  equivalentsOf(code: string): string[] {
    if (!this.parent.has(code)) return [];
    const root = this.find(code);
    return [...this.parent.keys()].filter((k) => k !== code && this.find(k) === root);
  }
}

/**
 * Grupos de ramos del catálogo que se llaman igual en distintos planes y
 * especialidades (ING1201 y ING1205, "Álgebra Lineal"). Es la tabla de
 * equivalencias que ya existe en las mallas.
 */
export function catalogEquivalences(specialties: Specialty[]): string[][] {
  const byName = new Map<string, Set<string>>();
  for (const sp of specialties) {
    for (const plan of sp.plans) {
      for (const c of plan.courses) {
        if (c.isSlot) continue;
        const key = normalizeTitle(c.name);
        if (!key) continue;
        (byName.get(key) ?? byName.set(key, new Set()).get(key)!).add(c.id);
      }
    }
  }
  return [...byName.values()].filter((s) => s.size > 1).map((s) => [...s]);
}

/**
 * Tabla de equivalencias del horario: junta los códigos con título idéntico y
 * los grupos del catálogo. Un código con varios títulos distintos (el comodín
 * "DOCIXXX" de postgrado agrupa ramos que no tienen nada que ver) no entra por
 * título: uniría ramos sin relación.
 */
export function buildEquivalences(
  byCode: Record<string, Section[]>,
  catalogGroups: string[][] = [],
): EquivalenceTable {
  const table = new EquivalenceTable();
  const byTitle = new Map<string, string[]>();
  for (const [code, sections] of Object.entries(byCode)) {
    const titles = new Set(sections.map((s) => normalizeTitle(s.title)));
    if (titles.size !== 1) continue;
    const t = [...titles][0];
    if (t) (byTitle.get(t) ?? byTitle.set(t, []).get(t)!).push(code);
  }
  for (const codes of byTitle.values()) for (let i = 1; i < codes.length; i++) table.union(codes[0], codes[i]);
  for (const group of catalogGroups) for (let i = 1; i < group.length; i++) table.union(group[0], group[i]);
  return table;
}

// ─── Matching ────────────────────────────────────────────────────

export interface MatchOptions {
  /** Grupos de códigos equivalentes del catálogo (ver `catalogEquivalences`). */
  equivalences?: string[][];
}

const materiaOf = (code: string) => code.replace(/[0-9X]+$/, '');
const fmtPlans = (plans: string[]) => plans.map((p) => `PE${p}`).join(', ');

/** Especialidad del plan: "ici-pe2026-datos" → "ICI". */
export const specialtyCodeOf = (planId: string) => planId.split('-')[0].toUpperCase();

/** ¿El electivo es de la especialidad? Por el prefijo ("ELECTIVO 2 ICC") o por la materia del código. */
function electiveBelongsTo(code: string, sections: Section[], specialty: string): boolean {
  return sections.some((s) => {
    const e = parseElective(s.title);
    return e.isElective && (e.tag ? e.tag === specialty : materiaOf(code) === specialty);
  });
}

export function matchPlan(plan: Plan, offering: Offering, opts: MatchOptions = {}): MatchResult {
  const years = userPlanYears(plan.id);
  const specialty = specialtyCodeOf(plan.id);

  // Solo las secciones que aplican al plan del alumno; recuerda qué se ocultó para explicarlo.
  const byCode: Record<string, Section[]> = {};
  const hiddenPlans = new Map<string, Set<string>>();
  for (const s of offering.sections) {
    if (sectionAppliesToPlan(s, years)) (byCode[s.code] ??= []).push(s);
    else for (const p of s.plans) (hiddenPlans.get(s.code) ?? hiddenPlans.set(s.code, new Set()).get(s.code)!).add(p);
  }
  const byNrc = new Map<string, Section>();
  for (const secs of Object.values(byCode)) for (const s of secs) byNrc.set(s.nrc, s);

  const equiv = buildEquivalences(byCode, opts.equivalences);

  // Índice de títulos normalizados → códigos (solo códigos de título único).
  const titleIndex = new Map<string, string[]>();
  const titleOfCode = new Map<string, string>();
  for (const [code, secs] of Object.entries(byCode)) {
    const titles = new Set(secs.map((s) => normalizeTitle(s.title)));
    if (titles.size !== 1) continue;
    const t = [...titles][0];
    if (!t) continue;
    titleOfCode.set(code, secs[0].title);
    (titleIndex.get(t) ?? titleIndex.set(t, []).get(t)!).push(code);
  }

  const sectionsOf = (codes: string[]) => codes.flatMap((c) => byCode[c] ?? []);
  const mk = (course: Course, kind: MatchKind, codes: string[], extra: Partial<CourseMatch> = {}): CourseMatch => {
    const sections = kind === 'fuzzy' || kind === 'none' ? [] : sectionsOf(codes);
    return {
      course,
      kind,
      codes,
      sections,
      suggestions: [],
      review: false,
      reason: null,
      noClass: sections.length > 0 && sections.every((s) => !sectionHasClass(s)),
      ...extra,
    };
  };

  const matches: CourseMatch[] = plan.courses.map((course) => {
    // Cupos de la malla (Electivo, Minor, Mención…).
    if (course.isSlot) {
      if (course.slotCategory === 'Electivo') {
        const pool = Object.entries(byCode)
          .filter(([code, secs]) => electiveBelongsTo(code, secs, specialty))
          .map(([code]) => code)
          .sort();
        if (pool.length > 0) return mk(course, 'elective', pool);
        return mk(course, 'none', [], { reason: `No hay electivos de ${specialty} en el horario de este semestre.` });
      }
      return mk(course, 'none', [], {
        reason: 'Cupo genérico de la malla: se elige a mano con “Agregar ramo”.',
      });
    }

    // a) código exacto
    if (byCode[course.id]?.length) return mk(course, 'exact', [course.id]);

    // b) equivalencia de código
    const eq = equiv.equivalentsOf(course.id).filter((c) => byCode[c]?.length);
    if (eq.length) return mk(course, 'equivalent', eq.sort());

    // c) título normalizado
    const norm = normalizeTitle(course.name);
    const byTitle = titleIndex.get(norm);
    if (norm && byTitle?.length) return mk(course, 'title', [...byTitle].sort());

    // d) difuso: solo sugerencia
    const suggestions: FuzzySuggestion[] = [];
    if (norm) {
      for (const [code, raw] of titleOfCode) {
        const score = tokenSetRatio(norm, normalizeTitle(raw));
        if (score >= FUZZY_THRESHOLD) suggestions.push({ code, title: raw, score });
      }
    }
    if (suggestions.length) {
      suggestions.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
      const best = suggestions[0];
      return mk(course, 'fuzzy', suggestions.slice(0, 3).map((s) => s.code), {
        suggestions: suggestions.slice(0, 3),
        review: true,
        reason: `Posible coincidencia: ${best.code} «${best.title}» (${Math.round(best.score * 100)} % de similitud). Revísala antes de agregarla.`,
      });
    }

    const hidden = hiddenPlans.get(course.id);
    if (hidden?.size) {
      return mk(course, 'none', [], {
        reason: `El horario lo trae solo para ${fmtPlans([...hidden].sort())}, no para tu plan.`,
      });
    }
    return mk(course, 'none', [], {
      reason: 'No aparece en el horario (ni por código, equivalencia ni título).',
    });
  });

  const byCourseId = new Map(matches.map((m) => [m.course.id, m]));

  // Código del horario → ramo de la malla (para créditos y nombre). Los códigos
  // de electivo se asignan al primer cupo de electivo.
  const codeToCourse = new Map<string, Course>();
  for (const m of matches) {
    if (m.kind === 'fuzzy' || m.kind === 'none') continue;
    for (const code of m.codes) if (!codeToCourse.has(code)) codeToCourse.set(code, m.course);
  }

  return {
    matches,
    byCourseId,
    byCode,
    byNrc,
    courseForCode: (code) => codeToCourse.get(code),
    offeredCount: matches.filter((m) => !m.course.isSlot && m.sections.length > 0).length,
  };
}

// ─── Reporte de no-match ─────────────────────────────────────────

export interface NoMatchEntry {
  course: Course;
  kind: 'none' | 'fuzzy';
  reason: string;
  suggestions: FuzzySuggestion[];
}

export interface NoMatchReport {
  /** Ramos pendientes de la malla que se dictan este semestre pero no se encontraron en el Excel. */
  missing: NoMatchEntry[];
  /** Cupos genéricos (Minor, Mención…) que no se asignan solos. */
  genericSlots: Course[];
}

/**
 * Ramos de la malla que no se pudieron emparejar con el horario, con su razón.
 * Se omiten los ya cursados y los que, según el catálogo, no se dictan en este
 * semestre (no tiene sentido buscarlos).
 */
export function buildNoMatchReport(
  result: MatchResult,
  statuses: Record<string, CourseStatus>,
  term: 1 | 2,
): NoMatchReport {
  const missing: NoMatchEntry[] = [];
  const genericSlots: Course[] = [];
  for (const m of result.matches) {
    if (m.kind !== 'none' && m.kind !== 'fuzzy') continue;
    const status = statuses[m.course.id] ?? 'pending';
    if (status !== 'pending') continue;
    if (m.course.isSlot && m.course.slotCategory !== 'Electivo') {
      genericSlots.push(m.course);
      continue;
    }
    if (m.course.offered?.length && !m.course.offered.includes(term)) continue;
    missing.push({
      course: m.course,
      kind: m.kind,
      reason: m.reason ?? 'No se encontró en el horario.',
      suggestions: m.suggestions,
    });
  }
  missing.sort((a, b) => a.course.semester - b.course.semester || a.course.id.localeCompare(b.course.id));
  return { missing, genericSlots };
}

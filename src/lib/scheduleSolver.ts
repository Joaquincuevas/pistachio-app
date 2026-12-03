import type { CourseStatus, Plan } from '@/types';
import { analyzePlan, eligibleCourses, type Term } from './advisor';
import { conflictsWith, type Section } from './schedule';
import type { MatchResult } from './scheduleMatch';
import { displayTitle } from './scheduleText';

/**
 * Armado de horario sin topes por backtracking sobre secciones.
 *
 * Cada ramo candidato es una variable cuyo dominio son sus secciones (una
 * sección = CLAS + AYUD + LAB juntos). Se recorre con los ramos de menos
 * opciones primero (fallan antes y podan más) y se devuelven las mejores
 * soluciones distintas, ordenadas por:
 *   1. más SCT (hasta el tope),
 *   2. menos ventanas (minutos muertos entre bloques de un mismo día),
 *   3. menos días con clases,
 *   4. más ramos desbloqueados (desempate: ruta crítica de la malla).
 *
 * Que devuelva varias soluciones es lo que permite que «Rearmar» rote entre
 * horarios distintos en vez de repetir siempre el mismo.
 */

export interface SolverCourse {
  /** Clave de selección: id del ramo en la malla (o código, si es un cupo). */
  key: string;
  title: string;
  credits: number;
  /** Secciones candidatas. Una sección con reuniones nunca se elige si choca. */
  options: Section[];
  /** Cupo de electivo: la clave de selección pasa a ser el código de la sección elegida. */
  slot?: boolean;
  /** Los cupos de un mismo grupo son intercambiables (se rompe la simetría). */
  group?: string;
  /** Cuántos ramos desbloquea; solo desempata. */
  unlocks?: number;
}

export interface SolverPick {
  course: SolverCourse;
  section: Section;
  /** Clave bajo la que se guarda en la selección del alumno. */
  key: string;
}

export interface ScheduleSolution {
  picks: SolverPick[];
  totalSct: number;
  /** Minutos muertos entre bloques de un mismo día (huecos de más de 10 min). */
  gapMinutes: number;
  /** Días de la semana con al menos una reunión. */
  activeDays: number;
  unlocks: number;
  /** Identidad estable de la combinación (independiente del orden). */
  signature: string;
}

export interface SolveOptions {
  maxSct?: number;
  /** Cuántas soluciones distintas conservar. */
  maxSolutions?: number;
  /** Tope de nodos explorados, para no colgar el navegador con mallas enormes. */
  nodeBudget?: number;
}

export interface SolveResult {
  solutions: ScheduleSolution[];
  /** true si se cortó por `nodeBudget` antes de agotar el espacio de búsqueda. */
  truncated: boolean;
  /** Candidatos que no caben en la mejor solución sin chocar. */
  unschedulable: SolverCourse[];
}

const BREAK_MINUTES = 10;

/** Huecos y días de un conjunto de secciones. */
export function scheduleMetrics(sections: Section[]): { gapMinutes: number; activeDays: number } {
  const byDay: { start: number; end: number }[][] = [[], [], [], [], []];
  for (const s of sections) for (const m of s.meetings) byDay[m.day]?.push({ start: m.start, end: m.end });
  let gapMinutes = 0;
  let activeDays = 0;
  for (const blocks of byDay) {
    if (blocks.length === 0) continue;
    activeDays += 1;
    blocks.sort((a, b) => a.start - b.start);
    let end = blocks[0].end;
    for (let i = 1; i < blocks.length; i++) {
      const gap = blocks[i].start - end;
      if (gap > BREAK_MINUTES) gapMinutes += gap;
      end = Math.max(end, blocks[i].end);
    }
  }
  return { gapMinutes, activeDays };
}

/** Orden de calidad: «menor» es mejor. */
export function compareSolutions(a: ScheduleSolution, b: ScheduleSolution): number {
  return (
    b.totalSct - a.totalSct ||
    a.gapMinutes - b.gapMinutes ||
    a.activeDays - b.activeDays ||
    b.unlocks - a.unlocks ||
    a.signature.localeCompare(b.signature)
  );
}

export function solveSchedule(courses: SolverCourse[], opts: SolveOptions = {}): SolveResult {
  const maxSct = opts.maxSct ?? 30;
  const maxSolutions = opts.maxSolutions ?? 12;
  const nodeBudget = opts.nodeBudget ?? 250_000;

  // Menos opciones primero; los cupos de un mismo grupo quedan contiguos.
  const vars = courses
    .filter((c) => c.options.length > 0)
    .sort(
      (a, b) =>
        a.options.length - b.options.length ||
        (a.group ?? a.key).localeCompare(b.group ?? b.key) ||
        (b.unlocks ?? 0) - (a.unlocks ?? 0) ||
        b.credits - a.credits ||
        a.key.localeCompare(b.key),
    );
  const n = vars.length;

  // Créditos que aún se podrían sumar desde la variable i en adelante (cota superior).
  const restCredits = new Array<number>(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) restCredits[i] = restCredits[i + 1] + vars[i].credits;

  const solutions: ScheduleSolution[] = [];
  const chosen: { v: SolverCourse; s: Section }[] = [];
  const usedCodes = new Set<string>();
  const choiceIdx = new Array<number>(n).fill(-1);
  let nodes = 0;
  let truncated = false;

  const record = (sct: number) => {
    if (chosen.length === 0) return;
    const sections = chosen.map((c) => c.s);
    const { gapMinutes, activeDays } = scheduleMetrics(sections);
    const picks: SolverPick[] = chosen.map((c) => ({
      course: c.v,
      section: c.s,
      key: c.v.slot ? c.s.code : c.v.key,
    }));
    const signature = picks
      .map((p) => `${p.key}:${p.section.nrc}`)
      .sort()
      .join('|');
    const sol: ScheduleSolution = {
      picks,
      totalSct: sct,
      gapMinutes,
      activeDays,
      unlocks: chosen.reduce((sum, c) => sum + (c.v.unlocks ?? 0), 0),
      signature,
    };
    if (solutions.some((x) => x.signature === signature)) return;
    // Inserción ordenada; se conservan solo las `maxSolutions` mejores.
    let at = solutions.findIndex((x) => compareSolutions(sol, x) < 0);
    if (at < 0) at = solutions.length;
    if (at >= maxSolutions) return;
    solutions.splice(at, 0, sol);
    if (solutions.length > maxSolutions) solutions.pop();
  };

  const dfs = (i: number, sct: number): void => {
    if (truncated) return;
    if (++nodes > nodeBudget) {
      truncated = true;
      return;
    }
    if (i === n) {
      record(sct);
      return;
    }
    // Poda: ni sumando todo lo que queda se alcanza a la peor solución guardada.
    if (solutions.length >= maxSolutions && Math.min(maxSct, sct + restCredits[i]) < solutions[solutions.length - 1].totalSct) {
      return;
    }

    const v = vars[i];
    const prevInGroup = v.group && i > 0 && vars[i - 1].group === v.group ? choiceIdx[i - 1] : null;
    // Simetría entre cupos intercambiables: se eligen en orden creciente de opción,
    // y un cupo vacío no puede ir antes de uno lleno.
    const firstAllowed = prevInGroup === null ? 0 : prevInGroup + 1;
    const mayPick = prevInGroup === null || prevInGroup >= 0;

    if (mayPick && sct + v.credits <= maxSct) {
      for (let k = firstAllowed; k < v.options.length; k++) {
        const s = v.options[k];
        if (usedCodes.has(s.code)) continue;
        if (conflictsWith(s, chosen.map((c) => c.s))) continue;
        chosen.push({ v, s });
        usedCodes.add(s.code);
        choiceIdx[i] = k;
        dfs(i + 1, sct + v.credits);
        choiceIdx[i] = -1;
        usedCodes.delete(s.code);
        chosen.pop();
        if (truncated) return;
      }
    }
    // Saltar este ramo.
    choiceIdx[i] = -1;
    dfs(i + 1, sct);
  };

  dfs(0, 0);

  // Candidatos que quedaron fuera de la mejor solución por topes (no por créditos).
  const best = solutions[0];
  const unschedulable: SolverCourse[] = [];
  if (best) {
    const taken = new Set(best.picks.map((p) => p.course));
    const bestSections = best.picks.map((p) => p.section);
    for (const v of vars) {
      if (taken.has(v)) continue;
      if (best.totalSct + v.credits > maxSct) continue;
      if (v.options.every((s) => conflictsWith(s, bestSections))) unschedulable.push(v);
    }
  }
  return { solutions, truncated, unschedulable };
}

/**
 * Siguiente solución para «Rearmar»: avanza el cursor y salta la combinación
 * que el alumno ya tiene en pantalla. Con 2 o más soluciones, dos llamadas
 * seguidas nunca devuelven la misma.
 */
export function nextSolution(
  solutions: ScheduleSolution[],
  cursor: number,
  currentSignature: string | null,
): { index: number; solution: ScheduleSolution } | null {
  if (solutions.length === 0) return null;
  let index = (cursor + 1) % solutions.length;
  if (solutions.length > 1 && solutions[index].signature === currentSignature) {
    index = (index + 1) % solutions.length;
  }
  return { index, solution: solutions[index] };
}

/** Firma de la selección actual del alumno (misma forma que `ScheduleSolution.signature`). */
export function selectionSignature(selection: Record<string, string>): string {
  return Object.entries(selection)
    .map(([key, nrc]) => `${key}:${nrc}`)
    .sort()
    .join('|');
}

// ─── Candidatos desde la malla ───────────────────────────────────

/**
 * Ramos que el alumno puede tomar y que de verdad se dictan: elegibles según la
 * malla (prerrequisitos, créditos, semestre) con match en el horario. Los cupos
 * de electivo entran como variables intercambiables.
 */
export function buildSolverCourses(
  plan: Plan,
  statuses: Record<string, CourseStatus>,
  match: MatchResult,
  term: Term,
): SolverCourse[] {
  const out: SolverCourse[] = [];
  for (const a of eligibleCourses(analyzePlan(plan, statuses, term))) {
    const m = match.byCourseId.get(a.course.id);
    if (!m || m.sections.length === 0) continue; // none/fuzzy: no se agregan solos
    // Si hay secciones con horario publicado, las demás (sin reuniones) no sirven para armar.
    const withMeetings = m.sections.filter((s) => s.meetings.length > 0);
    const options = withMeetings.length > 0 ? withMeetings : m.sections;
    const slot = m.kind === 'elective';
    out.push({
      key: a.course.id,
      title: a.course.name,
      credits: a.course.credits,
      options,
      slot,
      group: slot ? `slot:${a.course.slotCategory ?? ''}` : undefined,
      unlocks: a.unlocks,
    });
  }
  return out;
}

/** Selección `{ clave → NRC }` de una solución, lista para el store. */
export function solutionToSelection(solution: ScheduleSolution): Record<string, string> {
  return Object.fromEntries(solution.picks.map((p) => [p.key, p.section.nrc]));
}

// ─── Armado completo desde la malla ──────────────────────────────

export interface ScheduledCourse {
  /** Clave de selección (id del ramo, o código del electivo elegido). */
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
  /** Todas las combinaciones sin topes encontradas, de mejor a peor. */
  solutions: ScheduleSolution[];
}

/**
 * Arma el horario del próximo semestre cruzando malla y Excel: toma los ramos
 * elegibles que de verdad se dictan y elige la mejor combinación sin topes.
 * `pick` escoge cuál de las soluciones usar (0 = la mejor).
 */
export function buildAutoSchedule(
  plan: Plan,
  statuses: Record<string, CourseStatus>,
  match: MatchResult,
  term: Term,
  maxSct = 30,
  pick = 0,
): AutoSchedule {
  const candidates = buildSolverCourses(plan, statuses, match, term);
  const { solutions, unschedulable } = solveSchedule(candidates, { maxSct });
  const best = solutions[pick % Math.max(solutions.length, 1)];
  const courses: ScheduledCourse[] = (best?.picks ?? []).map((p) => ({
    code: p.key,
    title: p.course.slot ? displayTitle(p.section.title).name : p.course.title,
    credits: p.course.credits,
    section: p.section,
    options: p.course.options,
  }));
  return {
    courses,
    totalSct: best?.totalSct ?? 0,
    unschedulable: unschedulable.map((u) => ({ code: u.key, title: u.title })),
    solutions,
  };
}

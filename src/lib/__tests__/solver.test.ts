import { beforeAll, describe, expect, it } from 'vitest';
import type { Course, Plan } from '@/types';
import { sectionsConflict, type Offering, type Section } from '../schedule';
import { matchPlan } from '../scheduleMatch';
import {
  buildSolverCourses,
  nextSolution,
  scheduleMetrics,
  selectionSignature,
  solutionToSelection,
  solveSchedule,
  type ScheduleSolution,
  type SolverCourse,
} from '../scheduleSolver';
import { parseRows } from './helpers';

type Slot = [day: number, start: number, end: number];

/** Sección sintética: horas como "h" decimales (8.5 = 8:30). */
function sec(code: string, nrc: string, ...slots: Slot[]): Section {
  return {
    nrc,
    hasNrc: true,
    extraNrcs: [],
    code,
    title: code,
    section: nrc,
    professor: '',
    lc: null,
    plans: [],
    meetings: slots.map(([day, start, end]) => ({
      day,
      start: start * 60,
      end: end * 60,
      type: 'CLAS',
      room: '',
      startDate: null,
      endDate: null,
    })),
  };
}
const vc = (key: string, credits: number, ...options: Section[]): SolverCourse => ({
  key,
  title: key,
  credits,
  options,
});

/** Ninguna pareja de secciones de la solución se pisa. */
const conflictFree = (s: ScheduleSolution) => {
  const secs = s.picks.map((p) => p.section);
  for (let i = 0; i < secs.length; i++) {
    for (let j = i + 1; j < secs.length; j++) expect(sectionsConflict(secs[i], secs[j])).toBe(false);
  }
};

describe('solveSchedule: sin topes', () => {
  it('descarta una sección que choca y elige la que cabe', () => {
    const a = vc('A', 6, sec('A', 'a1', [0, 8, 10]));
    const b = vc('B', 6, sec('B', 'b1', [0, 9, 11]), sec('B', 'b2', [0, 10, 12]));
    const { solutions } = solveSchedule([a, b]);
    expect(solutions.length).toBeGreaterThan(0);
    for (const s of solutions) conflictFree(s);
    const full = solutions.find((s) => s.picks.length === 2)!;
    expect(full.picks.find((p) => p.course.key === 'B')!.section.nrc).toBe('b2');
  });

  it('prefiere más SCT aunque deje fuera un ramo', () => {
    // C (10 SCT) choca con A y B (6 + 6): A+B suman 12 > 10.
    const a = vc('A', 6, sec('A', 'a1', [0, 8, 10]));
    const b = vc('B', 6, sec('B', 'b1', [0, 12, 14]));
    const c = vc('C', 10, sec('C', 'c1', [0, 8, 14]));
    const { solutions } = solveSchedule([a, b, c]);
    expect(solutions[0].picks.map((p) => p.key).sort()).toEqual(['A', 'B']);
    expect(solutions[0].totalSct).toBe(12);
  });

  it('respeta el tope de SCT', () => {
    const cs = ['A', 'B', 'C', 'D'].map((k, i) => vc(k, 10, sec(k, k + '1', [i, 8, 10])));
    const { solutions } = solveSchedule(cs, { maxSct: 30 });
    for (const s of solutions) expect(s.totalSct).toBeLessThanOrEqual(30);
    expect(solutions[0].totalSct).toBe(30);
  });

  it('con igual SCT, minimiza ventanas y luego días con clases', () => {
    const a = vc('A', 6, sec('A', 'a1', [0, 8, 10]));
    // b1 deja una ventana de 4 h el lunes; b2 queda pegada a A (10 min de recreo);
    // b3 va el martes (sin ventana, pero suma un día con clases).
    const b = vc('B', 6, sec('B', 'b1', [0, 14, 16]), sec('B', 'b2', [0, 10 + 10 / 60, 12]), sec('B', 'b3', [1, 8, 10]));
    const { solutions } = solveSchedule([a, b]);
    const full = solutions.filter((s) => s.picks.length === 2);
    const order = full.map((s) => s.picks.find((p) => p.course.key === 'B')!.section.nrc);
    expect(order).toEqual(['b2', 'b3', 'b1']);
    expect(full.map((s) => s.gapMinutes)).toEqual([0, 0, 240]);
    expect(full.map((s) => s.activeDays)).toEqual([1, 2, 1]);
  });

  it('un hueco de 10 min entre bloques consecutivos no cuenta como ventana', () => {
    const m = scheduleMetrics([sec('A', 'a', [0, 8.5, 10 + 20 / 60]), sec('B', 'b', [0, 10.5, 12])]);
    expect(m.gapMinutes).toBe(0);
    expect(m.activeDays).toBe(1);
  });
});

describe('solveSchedule: optimalidad frente a fuerza bruta', () => {
  // PRNG determinista (mulberry32) para que el test sea reproducible.
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  function randomInstance(r: () => number): SolverCourse[] {
    const nCourses = 3 + Math.floor(r() * 3);
    return Array.from({ length: nCourses }, (_, i) => {
      const nOpts = 1 + Math.floor(r() * 3);
      const opts = Array.from({ length: nOpts }, (_, j) => {
        const nBlocks = 1 + Math.floor(r() * 2);
        const slots: Slot[] = Array.from({ length: nBlocks }, () => {
          const start = 8 + Math.floor(r() * 8);
          return [Math.floor(r() * 3), start, start + 1 + Math.floor(r() * 2)] as Slot;
        });
        return sec(`C${i}`, `n${i}_${j}`, ...slots);
      });
      return vc(`C${i}`, 3 + Math.floor(r() * 5), ...opts);
    });
  }

  function bruteBest(courses: SolverCourse[], maxSct: number) {
    let best: [number, number, number] | null = null;
    const rec = (i: number, chosen: Section[], sct: number) => {
      if (i === courses.length) {
        if (chosen.length === 0) return;
        const { gapMinutes, activeDays } = scheduleMetrics(chosen);
        const cand: [number, number, number] = [-sct, gapMinutes, activeDays];
        if (!best || cand[0] < best[0] || (cand[0] === best[0] && (cand[1] < best[1] || (cand[1] === best[1] && cand[2] < best[2])))) {
          best = cand;
        }
        return;
      }
      rec(i + 1, chosen, sct);
      if (sct + courses[i].credits > maxSct) return;
      for (const s of courses[i].options) {
        if (chosen.some((c) => sectionsConflict(c, s))) continue;
        rec(i + 1, [...chosen, s], sct + courses[i].credits);
      }
    };
    rec(0, [], 0);
    return best;
  }

  it('en 60 instancias aleatorias, la mejor solución iguala al óptimo y ninguna tiene topes', () => {
    const r = rng(20270301);
    for (let t = 0; t < 60; t++) {
      const courses = randomInstance(r);
      const maxSct = 12 + Math.floor(r() * 12);
      const { solutions, truncated } = solveSchedule(courses, { maxSct, maxSolutions: 8 });
      expect(truncated).toBe(false);
      for (const s of solutions) conflictFree(s);
      const want = bruteBest(courses, maxSct);
      if (!want) {
        expect(solutions).toEqual([]);
      } else {
        const got = solutions[0];
        expect([-got.totalSct, got.gapMinutes, got.activeDays]).toEqual(want);
      }
    }
  });
});

describe('Rearmar: rotación entre soluciones distintas', () => {
  const courses = [
    vc('A', 6, sec('A', 'a1', [0, 8, 10]), sec('A', 'a2', [1, 8, 10]), sec('A', 'a3', [2, 8, 10])),
    vc('B', 6, sec('B', 'b1', [0, 10.5, 12.5]), sec('B', 'b2', [1, 10.5, 12.5])),
  ];

  it('devuelve varias soluciones, todas distintas', () => {
    const { solutions } = solveSchedule(courses, { maxSolutions: 12 });
    expect(solutions.length).toBeGreaterThan(2);
    expect(new Set(solutions.map((s) => s.signature)).size).toBe(solutions.length);
  });

  it('dos «Rearmar» seguidos dan soluciones distintas (y distintas de la actual)', () => {
    const { solutions } = solveSchedule(courses, { maxSolutions: 12 });
    let cursor = 0;
    let current: string = solutions[0].signature;
    const seen: string[] = [current];
    for (let i = 0; i < 6; i++) {
      const next: { index: number; solution: ScheduleSolution } = nextSolution(solutions, cursor, current)!;
      expect(next.solution.signature).not.toBe(current);
      conflictFree(next.solution);
      cursor = next.index;
      current = next.solution.signature;
      seen.push(current);
    }
    // Entre dos rearmados consecutivos nunca se repite.
    for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1]);
  });

  it('si el alumno ya tiene en pantalla la siguiente, la salta', () => {
    const { solutions } = solveSchedule(courses, { maxSolutions: 12 });
    const next = nextSolution(solutions, 0, solutions[1].signature)!;
    expect(next.index).toBe(2);
  });

  it('con una única solución posible no hay otra que mostrar', () => {
    const { solutions } = solveSchedule([vc('A', 6, sec('A', 'a1', [0, 8, 10]))]);
    const only = solutions.filter((s) => s.picks.length === 1);
    expect(only).toHaveLength(1);
    expect(nextSolution(only, 0, only[0].signature)!.index).toBe(0);
  });

  it('la selección se corresponde con la firma de la solución', () => {
    const { solutions } = solveSchedule(courses);
    const sel = solutionToSelection(solutions[0]);
    expect(selectionSignature(sel)).toBe(solutions[0].signature);
  });
});

describe('solver con el horario real', () => {
  let offering: Offering;
  beforeAll(async () => {
    offering = await parseRows();
  });

  const c = (id: string, name: string, extra: Partial<Course> = {}): Course => ({
    id,
    name,
    credits: 6,
    semester: 1,
    prerequisites: [],
    creditReq: null,
    hours: null,
    reqText: null,
    skills: null,
    offered: [1, 2],
    isSlot: false,
    slotCategory: null,
    ...extra,
  });
  const slot = (id: string): Course =>
    c(id, `Electivo de Especialidad ${id}`, { isSlot: true, slotCategory: 'Electivo', credits: 6 });

  it('nunca devuelve topes y rota entre soluciones distintas con ramos y electivos reales', () => {
    const plan: Plan = {
      id: 'icc-pe2026',
      name: 'x',
      courses: [
        c('ING1201', 'Álgebra Lineal'),
        c('ING1202', 'Cálculo I'),
        c('ICE5204', 'Artificial Intelligence'),
        c('ICC5105', 'Software Design'),
        slot('ELE1'),
        slot('ELE2'),
      ],
    };
    const match = matchPlan(plan, offering);
    const cands = buildSolverCourses(plan, {}, match, 1);
    expect(cands.map((x) => x.key)).toEqual(expect.arrayContaining(['ING1201', 'ICE5204', 'ELE1', 'ELE2']));

    const { solutions } = solveSchedule(cands, { maxSct: 30, maxSolutions: 10 });
    expect(solutions.length).toBeGreaterThan(1);
    for (const s of solutions) {
      conflictFree(s);
      // Los dos cupos de electivo nunca toman el mismo ramo.
      const codes = s.picks.map((p) => p.section.code);
      expect(new Set(codes).size).toBe(codes.length);
    }
    expect(new Set(solutions.map((s) => s.signature)).size).toBe(solutions.length);

    let cursor = 0;
    let current = solutions[0].signature;
    for (let i = 0; i < 4; i++) {
      const next = nextSolution(solutions, cursor, current)!;
      expect(next.solution.signature).not.toBe(current);
      cursor = next.index;
      current = next.solution.signature;
    }
  });

  it('la selección de un electivo se guarda bajo el código real, no bajo el cupo', () => {
    const plan: Plan = { id: 'icc-pe2026', name: 'x', courses: [slot('ELE1')] };
    const cands = buildSolverCourses(plan, {}, matchPlan(plan, offering), 1);
    const { solutions } = solveSchedule(cands);
    const sel = solutionToSelection(solutions[0]);
    expect(Object.keys(sel)[0]).toMatch(/^ICC00\d\d$/);
  });

  it('el tope de nodos corta la búsqueda pero no rompe la garantía de no-topes', () => {
    const cs = Array.from({ length: 10 }, (_, i) =>
      vc(`C${i}`, 3, sec(`C${i}`, `a${i}`, [i % 5, 8, 10]), sec(`C${i}`, `b${i}`, [(i + 1) % 5, 10, 12]), sec(`C${i}`, `c${i}`, [(i + 2) % 5, 14, 16])),
    );
    const { solutions, truncated } = solveSchedule(cs, { maxSct: 30, nodeBudget: 500 });
    expect(truncated).toBe(true);
    for (const s of solutions) conflictFree(s);
  });
});

import { beforeAll, describe, expect, it } from 'vitest';
import catalog from '../../../server/data/catalog.json';
import type { Course, Plan, Specialty } from '@/types';
import type { Offering } from '../schedule';
import {
  buildNoMatchReport,
  catalogEquivalences,
  matchPlan,
  specialtyCodeOf,
} from '../scheduleMatch';
import { displayTitle, normalizeTitle, parseElective, titleCase, tokenSetRatio } from '../scheduleText';
import { DATA_ROWS, FIXTURE_ROWS, HEADER_INDEX, parseRows } from './helpers';

const specialties = (catalog as unknown as { specialties: Specialty[] }).specialties;
const realPlan = (id: string): Plan => {
  for (const sp of specialties) {
    const p = sp.plans.find((x) => x.id === id);
    if (p) return p;
  }
  throw new Error(`plan ${id} no existe en el catálogo`);
};
const catalogGroups = catalogEquivalences(specialties);

/** Ramo mínimo de malla para armar planes de prueba. */
const course = (id: string, name: string, extra: Partial<Course> = {}): Course => ({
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
const planOf = (id: string, courses: Course[]): Plan => ({ id, name: id, courses });

let offering: Offering;
beforeAll(async () => {
  offering = await parseRows();
});

describe('normalización', () => {
  it('mayúsculas, sin tildes, sin prefijo ELECTIVO…: y sin paréntesis', () => {
    expect(normalizeTitle('Álgebra Lineal')).toBe('ALGEBRA LINEAL');
    expect(normalizeTitle('ELECTIVO 2 ICC: RECONOCIMIENTO VISUAL CON DEEP LEARNING')).toBe(
      'RECONOCIMIENTO VISUAL CON DEEP LEARNING',
    );
    expect(normalizeTitle('ELECTIVO: DERIVADOS FINANCIEROS')).toBe('DERIVADOS FINANCIEROS');
    expect(normalizeTitle('ELECTIVO INDUSTRIAL 1: INGENIERIA DEL FACTOR HUMANO')).toBe('INGENIERIA DEL FACTOR HUMANO');
    expect(normalizeTitle('METODOS NUMERICOS (IOC/ICQ/HI)')).toBe('METODOS NUMERICOS');
    expect(normalizeTitle('Señales y Sistemas')).toBe('SENALES Y SISTEMAS');
  });

  it('detecta la especialidad del electivo', () => {
    expect(parseElective('ELECTIVO 2 ICC: X')).toMatchObject({ isElective: true, tag: 'ICC' });
    expect(parseElective('ELECTIVO 5: X')).toMatchObject({ isElective: true, tag: null });
    expect(parseElective('ELECTIVO INDUSTRIAL 2: X')).toMatchObject({ isElective: true, tag: null });
    expect(parseElective('ALGEBRA LINEAL').isElective).toBe(false);
  });

  it('título legible: title case, numerales y badge de electivo aparte', () => {
    expect(titleCase('CALCULO II')).toBe('Calculo II');
    expect(titleCase('INTRODUCCION A LA MECANICA')).toBe('Introduccion a la Mecanica');
    expect(displayTitle('ELECTIVO 2 ICC: RECONOCIMIENTO VISUAL CON DEEP LEARNING')).toEqual({
      name: 'Reconocimiento Visual con Deep Learning',
      badge: 'Electivo ICC',
    });
    expect(displayTitle('ALGEBRA LINEAL')).toEqual({ name: 'Algebra Lineal', badge: null });
  });

  it('token-set ratio ignora el orden y no confunde numerales', () => {
    expect(tokenSetRatio('SOFTWARE DESIGN', 'DESIGN SOFTWARE')).toBe(1);
    expect(tokenSetRatio('CALCULO I', 'CALCULO II')).toBe(0);
    expect(tokenSetRatio('SOFTWARE DESING', 'SOFTWARE DESIGN')).toBeGreaterThanOrEqual(0.85);
    expect(tokenSetRatio('FISICA', 'MARKETING')).toBeLessThan(0.5);
    // Un título contenido en otro NO es una coincidencia: son ramos distintos.
    expect(tokenSetRatio('SISTEMAS ELECTRONICOS', 'SISTEMAS ELECTRONICOS AVANZADOS')).toBeLessThan(0.85);
    expect(tokenSetRatio('CONTROL AUTOMATICO', 'CONTROL AUTOMATICO AVANZADO')).toBeLessThan(0.85);
  });
});

describe('equivalencias de código entre planes', () => {
  it('el catálogo agrupa ING1201 con ING1205 (mismo nombre en distintos planes)', () => {
    const g = catalogGroups.find((x) => x.includes('ING1201'));
    expect(g).toContain('ING1205');
  });

  it('ING1201 ↔ ING1205: sin el código exacto en el horario, calza por equivalencia', async () => {
    // Horario donde solo existe ING1201 (se quitan las filas de ING1205).
    const COL = Object.fromEntries(FIXTURE_ROWS[HEADER_INDEX].map((c, i) => [c as string, i]));
    const rows = [
      ...FIXTURE_ROWS.slice(0, HEADER_INDEX + 1),
      ...DATA_ROWS.filter((r) => `${r[COL.MATERIA]}${r[COL.CURSO]}` !== 'ING1205'),
    ];
    const only1201 = await parseRows(rows);
    expect(only1201.byCourse.ING1205).toBeUndefined();

    const plan = planOf('ici-pe2022', [course('ING1205', 'Álgebra Lineal')]);
    const m = matchPlan(plan, only1201, { equivalences: catalogGroups }).byCourseId.get('ING1205')!;
    expect(m.kind).toBe('equivalent');
    expect(m.codes).toEqual(['ING1201']);
    expect(m.sections).toHaveLength(3);

    // Y viceversa: un plan con ING1201 y un horario que solo trae ING1205.
    const only1205 = await parseRows([
      ...FIXTURE_ROWS.slice(0, HEADER_INDEX + 1),
      ...DATA_ROWS.filter((r) => `${r[COL.MATERIA]}${r[COL.CURSO]}` !== 'ING1201'),
    ]);
    const plan2 = planOf('ici-pe2026', [course('ING1201', 'Álgebra Lineal')]);
    const m2 = matchPlan(plan2, only1205, { equivalences: catalogGroups }).byCourseId.get('ING1201')!;
    expect(m2.kind).toBe('equivalent');
    expect(m2.codes).toEqual(['ING1205']);
  });

  it('con el código exacto presente gana el exacto y no mezcla el código hermano', () => {
    const plan = planOf('ici-pe2022', [course('ING1205', 'Álgebra Lineal')]);
    const m = matchPlan(plan, offering, { equivalences: catalogGroups }).byCourseId.get('ING1205')!;
    expect(m.kind).toBe('exact');
    expect(m.codes).toEqual(['ING1205']);
    expect(m.sections.every((s) => s.code === 'ING1205')).toBe(true);
  });

  it('sin tabla de catálogo igual calza por título normalizado', async () => {
    const COL = Object.fromEntries(FIXTURE_ROWS[HEADER_INDEX].map((c, i) => [c as string, i]));
    const without = await parseRows([
      ...FIXTURE_ROWS.slice(0, HEADER_INDEX + 1),
      ...DATA_ROWS.filter((r) => `${r[COL.MATERIA]}${r[COL.CURSO]}` !== 'ING1205'),
    ]);
    const plan = planOf('ici-pe2022', [course('ING1205', 'Álgebra Lineal')]);
    const m = matchPlan(plan, without).byCourseId.get('ING1205')!;
    expect(m.kind).toBe('title');
    expect(m.codes).toEqual(['ING1201']);
  });

  it('el comodín DOCIXXX (varios títulos) no une ramos sin relación', () => {
    const plan = planOf('ici-pe2026', [course('ZZZ1', 'Estadística Avanzada y Diseño de Experimentos')]);
    const m = matchPlan(plan, offering).byCourseId.get('ZZZ1')!;
    // Calza por título con MCSI1118, pero NUNCA arrastra los otros títulos de DOCIXXX.
    expect(m.codes).toContain('MCSI1118');
    for (const s of m.sections) {
      expect(normalizeTitle(s.title)).toBe('ESTADISTICA AVANZADA Y DISENO DE EXPERIMENTOS');
    }
  });
});

describe('electivos', () => {
  it('el cupo de electivo de ICC calza con cualquier "ELECTIVO … ICC" y no con los de IOC', () => {
    const plan = realPlan('icc-pe2026');
    const slot = plan.courses.find((c) => c.isSlot && c.slotCategory === 'Electivo');
    expect(slot, 'el plan ICC debe tener un cupo de electivo').toBeTruthy();
    expect(specialtyCodeOf(plan.id)).toBe('ICC');

    const m = matchPlan(plan, offering).byCourseId.get(slot!.id)!;
    expect(m.kind).toBe('elective');
    expect(m.codes).toEqual(expect.arrayContaining(['ICC0017', 'ICC0031', 'ICC0037']));
    expect(m.codes).not.toContain('IOC0035');
    expect(m.sections.length).toBeGreaterThanOrEqual(3);
  });

  it('electivos sin prefijo de especialidad se asignan por la materia del código (ICI)', () => {
    const plan = realPlan('ici-pe2026');
    const slot = plan.courses.find((c) => c.isSlot && c.slotCategory === 'Electivo')!;
    const m = matchPlan(plan, offering).byCourseId.get(slot.id)!;
    expect(m.kind).toBe('elective');
    expect(m.codes).toContain('ICI0231'); // ELECTIVO INDUSTRIAL 2, PE2027-PE2026-PE2023
    expect(m.codes).not.toContain('ICC0031');
    // ICI0236 es solo PE2027: no aplica a un alumno PE2026.
    expect(m.codes).not.toContain('ICI0236');
  });

  it('los cupos genéricos (Minor, Mención…) no se asignan solos', () => {
    const plan = realPlan('icc-pe2026');
    const minor = plan.courses.find((c) => c.slotCategory === 'Minor')!;
    const m = matchPlan(plan, offering).byCourseId.get(minor.id)!;
    expect(m.kind).toBe('none');
    expect(m.reason).toMatch(/Cupo genérico/);
  });
});

describe('títulos en inglés y código exacto', () => {
  it('ICE5204 "Artificial Intelligence" calza por código exacto, no por su par ICE5108', () => {
    const plan = planOf('ice-pe2026', [course('ICE5204', 'Artificial Intelligence')]);
    const m = matchPlan(plan, offering, { equivalences: catalogGroups }).byCourseId.get('ICE5204')!;
    expect(m.kind).toBe('exact');
    expect(m.codes).toEqual(['ICE5204']);
    expect(m.sections[0].title).toBe('ARTIFICIAL INTELLIGENCE');
  });

  it('un ramo cuyo título del Excel está en inglés calza por código', () => {
    const plan = planOf('icq-pe2026', [course('ICQ0002', 'Calidad del aire y contaminación ambiental')]);
    const m = matchPlan(plan, offering).byCourseId.get('ICQ0002')!;
    expect(m.kind).toBe('exact');
  });
});

describe('sugerencias difusas y no-match', () => {
  it('un título casi igual es una SUGERENCIA marcada para revisión, sin secciones', () => {
    const plan = planOf('icc-pe2026', [course('ICC9999', 'Software Desing')]);
    const m = matchPlan(plan, offering).byCourseId.get('ICC9999')!;
    expect(m.kind).toBe('fuzzy');
    expect(m.review).toBe(true);
    expect(m.sections).toEqual([]); // nunca se agrega sola
    expect(m.suggestions[0].code).toMatch(/^ICC510[58]$/);
    expect(m.suggestions[0].score).toBeGreaterThanOrEqual(0.85);
  });

  it('un ramo que no está queda reportado con su razón', () => {
    const plan = planOf('icc-pe2026', [
      course('ICC9998', 'Termodinámica Cuántica Avanzada', { semester: 7 }),
      course('ICI6030', 'Derivados Financieros', { semester: 9 }),
      course('ING1201', 'Álgebra Lineal'),
    ]);
    const result = matchPlan(plan, offering);
    const report = buildNoMatchReport(result, {}, 2);
    const byId = Object.fromEntries(report.missing.map((e) => [e.course.id, e]));

    expect(byId.ICC9998.kind).toBe('none');
    expect(byId.ICC9998.reason).toMatch(/No aparece en el horario/);
    // Está en el Excel, pero solo para PE2027: la razón lo dice.
    expect(byId.ICI6030.reason).toMatch(/PE2027/);
    // Lo que sí se encontró no aparece en el reporte.
    expect(byId.ING1201).toBeUndefined();
  });

  it('el reporte omite ramos ya cursados y los que no se dictan ese semestre', () => {
    const plan = planOf('icc-pe2026', [
      course('ICC9998', 'Inexistente A'),
      course('ICC9997', 'Inexistente B', { offered: [1] }),
    ]);
    const result = matchPlan(plan, offering);
    expect(buildNoMatchReport(result, { ICC9998: 'completed' }, 2).missing).toEqual([]);
    expect(buildNoMatchReport(result, {}, 2).missing.map((e) => e.course.id)).toEqual(['ICC9998']);
  });
});

describe('ramos sin clase', () => {
  it('ICC4101 (solo LAB) se muestra igual y queda marcado', () => {
    const plan = planOf('icc-pe2026', [course('ICC4101', 'Algorithms and Competitive Programming')]);
    const m = matchPlan(plan, offering).byCourseId.get('ICC4101')!;
    expect(m.kind).toBe('exact');
    expect(m.sections.length).toBe(1);
    expect(m.noClass).toBe(true);
  });
});

describe('plan del alumno', () => {
  it('filtra las secciones por plan cuando el plan viene informado', () => {
    const plan = planOf('ici-pe2026', [course('ICI0207', 'Tecnologías para la Transformación Digital')]);
    const m = matchPlan(plan, offering).byCourseId.get('ICI0207')!;
    expect(m.kind).toBe('none'); // la sección es solo "2027"
    // Con un plan 2027 sí aparece.
    const m27 = matchPlan(planOf('ici-pe2027', plan.courses), offering).byCourseId.get('ICI0207')!;
    expect(m27.kind).toBe('exact');
  });

  it('sin año en el id del plan no filtra nada', () => {
    const plan = planOf('ici-custom', [course('ICI0207', 'Tecnologías para la Transformación Digital')]);
    expect(matchPlan(plan, offering).byCourseId.get('ICI0207')!.kind).toBe('exact');
  });
});

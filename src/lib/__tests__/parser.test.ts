import { describe, expect, it } from 'vitest';
import {
  meetingKind,
  parseHorarioRows,
  parsePlanSet,
  sectionAppliesToPlan,
  sectionHasClass,
  userPlanYears,
} from '../schedule';
import { DATA_ROWS, FIXTURE_ROWS, HEADER_INDEX, parseRows } from './helpers';

const COL = Object.fromEntries(FIXTURE_ROWS[HEADER_INDEX].map((c, i) => [c as string, i]));
const rowType = (r: (string | null)[]) => r[COL['TIPO DE REUNION']];

describe('parseHorario con filas reales del Excel', () => {
  it('encuentra el encabezado aunque haya leyenda arriba y devuelve el período', async () => {
    const offering = await parseRows();
    expect(HEADER_INDEX).toBeGreaterThan(0);
    expect(offering.term).toBe('202710');
    expect(offering.label).toContain('2027');
    expect(offering.sections.length).toBeGreaterThan(20);
  });

  it('cuenta las reuniones semanales por tipo: CLAS, AYUD y LAB/TALLER', async () => {
    const offering = await parseRows();
    const expected = (t: string) => DATA_ROWS.filter((r) => rowType(r) === t).length;
    const got: Record<string, number> = {};
    for (const s of offering.sections) for (const m of s.meetings) got[m.type] = (got[m.type] ?? 0) + 1;

    // Una fila = una reunión de un día, y ninguna fila trae más de un día.
    expect(got.CLAS).toBe(expected('CLAS'));
    expect(got.AYUD).toBe(expected('AYUD'));
    expect(got['LAB/TALLER']).toBe(expected('LAB/TALLER'));
    // Valores explícitos del fixture: si cambia el fixture, que cambie a propósito.
    expect(got).toEqual({ CLAS: 56, AYUD: 20, 'LAB/TALLER': 13 });
  });

  it('excluye PRBA y EXAM de la grilla semanal', async () => {
    const offering = await parseRows();
    const types = new Set(offering.sections.flatMap((s) => s.meetings.map((m) => m.type)));
    expect(types.has('PRBA')).toBe(false);
    expect(types.has('EXAM')).toBe(false);
    // ...aunque esas filas existen en el archivo (son más que las reuniones semanales).
    const nonWeekly = DATA_ROWS.filter((r) => ['PRBA', 'EXAM'].includes(rowType(r) ?? '')).length;
    expect(nonWeekly).toBeGreaterThan(100);
  });

  it('reconoce LAB/TALLER como laboratorio (y LABT/OLIN/AYON como alias)', () => {
    expect(meetingKind('LAB/TALLER')).toBe('lab');
    expect(meetingKind('LABT')).toBe('lab');
    expect(meetingKind('OLIN')).toBe('class');
    expect(meetingKind('AYON')).toBe('ayud');
  });

  it('parsea los formatos de PLAN DE ESTUDIO del archivo', async () => {
    expect(parsePlanSet('2027')).toEqual(['2027']);
    expect(parsePlanSet('PE2027')).toEqual(['2027']);
    expect(parsePlanSet('PE2026-PE2023')).toEqual(['2026', '2023']);
    expect(parsePlanSet('PE2026, PE2023')).toEqual(['2026', '2023']);
    expect(parsePlanSet('PE2027-PE2026-PE2023')).toEqual(['2027', '2026', '2023']);
    expect(parsePlanSet('PE2026')).toEqual(['2026']);
    expect(parsePlanSet(null)).toEqual([]);

    // Y llegan al modelo de sección tal como están en el Excel.
    const offering = await parseRows();
    const plansOf = (code: string) => offering.byCourse[code][0].plans;
    expect(plansOf('ICI0207')).toEqual(['2027']);
    expect(plansOf('ICI6030')).toEqual(['2027']);
    expect(plansOf('ICI3000')).toEqual(['2026', '2023']);
    expect(plansOf('ICI5000')).toEqual(['2026', '2023']);
    expect(plansOf('ICI5010')).toEqual(['2027', '2026', '2023']);
    expect(plansOf('ING2206')).toEqual(['2026']);
    expect(plansOf('ING1201')).toEqual([]);
  });

  it('filtra por el plan del alumno cuando viene informado', async () => {
    const offering = await parseRows();
    const only2027 = offering.byCourse.ICI6030[0];
    expect(sectionAppliesToPlan(only2027, userPlanYears('ici-pe2026-datos'))).toBe(false);
    expect(sectionAppliesToPlan(only2027, userPlanYears('ici-pe2025'))).toBe(false);
    const multi = offering.byCourse.ICI3000[0]; // PE2026-PE2023
    expect(sectionAppliesToPlan(multi, userPlanYears('ici-pe2026'))).toBe(true);
    expect(sectionAppliesToPlan(multi, userPlanYears('ici-pe2022'))).toBe(true); // rev. 2023
    // Sin plan en el Excel, o sin plan del alumno, no se filtra nada.
    expect(sectionAppliesToPlan(offering.byCourse.ING1201[0], userPlanYears('ici-pe2026'))).toBe(true);
    expect(sectionAppliesToPlan(only2027, userPlanYears(undefined))).toBe(true);
  });

  it('agrupa por sección: CLAS + AYUD de un mismo NRC viajan juntos', async () => {
    const offering = await parseRows();
    const sec = offering.byCourse.ING1201.find((s) => s.section === '1')!;
    expect(sec.nrc).toBe('3794');
    expect(sec.hasNrc).toBe(true);
    expect(sec.lc).toBe('IN00');
    expect(sec.meetings.map((m) => m.type).sort()).toEqual(['AYUD', 'CLAS', 'CLAS']);
    expect(offering.byCourse.ING1201).toHaveLength(3);
  });

  it('mantiene separadas las secciones de ramos que comparten el pseudo-NRC "CREAR"', async () => {
    const offering = await parseRows();
    const codes = ['MCSI1118', 'DOCIXXX'];
    for (const c of codes) expect(offering.byCourse[c]?.length).toBeGreaterThan(0);
    // DOCIXXX reúne varios ramos distintos bajo un mismo "NRC": cada título es una sección.
    const titles = offering.byCourse.DOCIXXX.map((s) => s.title);
    expect(new Set(titles).size).toBeGreaterThan(1);
    expect(offering.byCourse.DOCIXXX.every((s) => !s.hasNrc)).toBe(true);
    expect(new Set(offering.byCourse.DOCIXXX.map((s) => s.nrc)).size).toBe(offering.byCourse.DOCIXXX.length);
  });

  it('marca "sin NRC asociado" como no inscribible, con id sintético', async () => {
    const offering = await parseRows();
    // La sección 1 tiene NRC; es la 2 la que el Excel rotula "sin NRC asociado".
    expect(offering.byCourse.IOC3103.find((x) => x.section === '1')!.hasNrc).toBe(true);
    const sec = offering.byCourse.IOC3103.find((x) => x.section === '2')!;
    expect(sec.hasNrc).toBe(false);
    expect(sec.nrc).toBe('IOC3103-2');
    expect(sec.meetings.length).toBeGreaterThan(0);
  });

  it('ICC4101 trae solo LAB: se muestra igual y se puede detectar que no tiene clase', async () => {
    const offering = await parseRows();
    const sec = offering.byCourse.ICC4101[0];
    expect(sec.meetings.map((m) => m.type)).toEqual(['LAB/TALLER']);
    expect(sectionHasClass(sec)).toBe(false);
    expect(sectionHasClass(offering.byCourse.ING1201[0])).toBe(true);
  });

  it('conserva los ceros a la izquierda del curso (ICC0031) y los títulos en inglés', async () => {
    const offering = await parseRows();
    expect(offering.byCourse.ICC0031[0].title).toContain('RECONOCIMIENTO VISUAL');
    expect(offering.byCourse.ICQ0002[0].title).toBe('AIR QUALITY AND ENVIRONMENTAL POLLUTION');
  });

  it('rechaza archivos que no son el horario oficial', () => {
    expect(() => parseHorarioRows([['a', 'b'], [1, 2]], 'x.xlsx')).toThrow(/No reconozco/);
  });
});

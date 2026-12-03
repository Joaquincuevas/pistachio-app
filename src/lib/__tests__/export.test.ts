import { beforeAll, describe, expect, it } from 'vitest';
import type { Offering, Section } from '../schedule';
import {
  buildIcs,
  buildNrcCsv,
  buildNrcList,
  computeExportLayout,
  EXPORT_HEIGHT,
  EXPORT_WIDTH,
  type ScheduleItem,
} from '../scheduleExport';
import { displayTitle } from '../scheduleText';
import { parseRows } from './helpers';

let offering: Offering;
beforeAll(async () => {
  offering = await parseRows();
});

/** Horario de ejemplo con ramos reales del Excel. */
function sample(): ScheduleItem[] {
  const pick = (code: string, section = '1'): Section =>
    offering.byCourse[code].find((s) => s.section === section)!;
  const mk = (code: string, title?: string): ScheduleItem => {
    const section = pick(code);
    const d = displayTitle(section.title);
    return { code, title: title ?? d.name, badge: d.badge, credits: 6, section };
  };
  return [mk('ING1201', 'Álgebra Lineal'), mk('ICE5204', 'Artificial Intelligence'), mk('ICC0031')];
}

describe('Copiar NRC', () => {
  it('copia un NRC por ramo, separados por coma, listos para la toma de ramos', () => {
    const csv = buildNrcCsv(sample());
    expect(csv).toMatch(/^\d+(, \d+){2}$/);
    expect(csv.split(', ')).toEqual(sample().map((i) => i.section.nrc));
  });

  it('la lista trae el NRC junto al ramo y la sección', () => {
    const list = buildNrcList(sample());
    expect(list.split('\n')).toHaveLength(3);
    expect(list).toContain('Álgebra Lineal (Sección 1)');
    expect(list).toContain('3794');
  });

  it('omite las secciones sin NRC real y suma los NRC extra de una misma sección', () => {
    const s = sample()[0];
    const noNrc: ScheduleItem = { ...s, section: { ...s.section, hasNrc: false, nrc: 'ING1201-1' } };
    const twoNrc: ScheduleItem = { ...s, section: { ...s.section, extraNrcs: ['9999'] } };
    expect(buildNrcCsv([noNrc])).toBe('');
    expect(buildNrcCsv([twoNrc])).toBe('3794, 9999');
  });
});

describe('.ics', () => {
  const ics = () => buildIcs(sample(), offering);
  const events = () => ics().split('BEGIN:VEVENT').slice(1);

  it('es un calendario válido con un evento semanal por bloque', () => {
    const text = ics();
    expect(text.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(text.endsWith('END:VCALENDAR')).toBe(true);
    const blocks = sample().reduce((n, i) => n + i.section.meetings.length, 0);
    expect(events()).toHaveLength(blocks);
    for (const ev of events()) {
      expect(ev).toMatch(/RRULE:FREQ=WEEKLY;BYDAY=(MO|TU|WE|TH|FR);UNTIL=\d{8}T235959/);
      expect(ev).toMatch(/DTSTART:2027\d{4}T\d{6}/);
    }
  });

  it('no incluye pruebas ni exámenes (son fechas puntuales)', () => {
    expect(ics()).not.toMatch(/PRBA|EXAM/);
  });

  it('cada evento nombra el ramo, el tipo, la sección y el NRC', () => {
    const text = ics().replace(/\r\n /g, '');
    expect(text).toContain('SUMMARY:ING1201 — Álgebra Lineal (Clase)');
    expect(text).toContain('(Ayudantía)');
    expect(text).toContain('NRC 3794');
  });

  it('las líneas cumplen el límite de 75 caracteres del RFC 5545', () => {
    for (const line of ics().split('\r\n')) expect(line.length).toBeLessThanOrEqual(75);
  });
});

describe('imagen exportada', () => {
  it('el lienzo es horizontal 16:9', () => {
    expect(EXPORT_WIDTH / EXPORT_HEIGHT).toBeCloseTo(16 / 9, 3);
    const l = computeExportLayout(sample());
    expect(l.width / l.height).toBeCloseTo(16 / 9, 3);
  });

  it('recorta el rango horario al primer y último bloque ±30 min', () => {
    const items = sample();
    const all = items.flatMap((i) => i.section.meetings);
    const first = Math.min(...all.map((m) => m.start));
    const last = Math.max(...all.map((m) => m.end));
    const { range } = computeExportLayout(items);
    expect(range.start).toBeLessThanOrEqual(first - 30 + 9);
    expect(range.start).toBeGreaterThanOrEqual(first - 30 - 9);
    expect(range.end).toBeGreaterThanOrEqual(last + 30 - 9);
    expect(range.end).toBeLessThanOrEqual(last + 30 + 9);
    // No es la jornada fija de 8:00 a 21:00.
    expect(range.end - range.start).toBeLessThan(13 * 60);
  });

  it('la grilla ocupa todo el alto disponible (sin franjas vacías)', () => {
    const { grid, range } = computeExportLayout(sample());
    expect(grid.pxPerMin * (range.end - range.start)).toBeCloseTo(grid.height, 5);
    expect(grid.left + grid.width).toBeLessThan(EXPORT_WIDTH);
  });

  it('la leyenda lista ramo → código → NRC, una fila por ramo', () => {
    const l = computeExportLayout(sample());
    expect(l.legend).toHaveLength(3);
    const alg = l.legend.find((r) => r.code === 'ING1201')!;
    expect(alg).toMatchObject({ name: 'Álgebra Lineal', nrc: '3794' });
    const elec = l.legend.find((r) => r.code === 'ICC0031')!;
    expect(elec.name).toBe('Reconocimiento Visual con Deep Learning');
    expect(elec.badge).toBe('Electivo ICC');
    expect(elec.nrc).toBe('7004');
  });

  it('un ramo con dos secciones de bloques no se repite en la leyenda; sin NRC se dice', () => {
    const [a] = sample();
    const noNrc: ScheduleItem = { ...a, code: 'XXX0001', colorKey: 'XXX0001', section: { ...a.section, hasNrc: false } };
    const l = computeExportLayout([a, a, noNrc]);
    expect(l.legend.map((r) => r.code)).toEqual(['ING1201', 'XXX0001']);
    expect(l.legend[1].nrc).toBe('sin NRC');
  });
});

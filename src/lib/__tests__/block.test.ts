import { describe, expect, it } from 'vitest';
import type { Section } from '../schedule';
import { blockLayout, blockTooltip, meetingTypeShort, timeRange, visibleRange } from '../scheduleBlock';
import { displayTitle } from '../scheduleText';

const section: Section = {
  nrc: '7004',
  hasNrc: true,
  extraNrcs: [],
  code: 'ICC0031',
  title: 'ELECTIVO 2 ICC: RECONOCIMIENTO VISUAL CON DEEP LEARNING',
  section: '1',
  professor: 'SAAVEDRA/RONDO JOSE MANUEL',
  lc: null,
  plans: [],
  meetings: [],
};

describe('jerarquía del bloque', () => {
  it('el tipo va como chip corto, no como texto principal', () => {
    expect(meetingTypeShort('CLAS')).toBe('Clase');
    expect(meetingTypeShort('OLIN')).toBe('Clase');
    expect(meetingTypeShort('AYUD')).toBe('Ayud.');
    expect(meetingTypeShort('LAB/TALLER')).toBe('Lab');
  });

  it('el nombre del electivo sale sin «ELECTIVO N ICC:» y el prefijo pasa a badge', () => {
    const d = displayTitle(section.title);
    expect(d.name).toBe('Reconocimiento Visual con Deep Learning');
    expect(d.name).not.toMatch(/ELECTIVO/i);
    expect(d.badge).toBe('Electivo ICC');
  });

  it('el NRC solo aparece en el tooltip, nunca en el texto visible del bloque', () => {
    const tip = blockTooltip({
      title: 'Reconocimiento Visual con Deep Learning',
      badge: 'Electivo ICC',
      code: 'ICC0031',
      type: 'CLAS',
      start: 630,
      end: 740,
      room: '',
      section,
    });
    expect(tip).toContain('NRC 7004');
    expect(tip).toContain('Clase · 10:30–12:20');
    // Lo que el bloque dibuja: nombre, horario, código y chip.
    const visible = ['Reconocimiento Visual con Deep Learning', timeRange(630, 740), 'ICC0031', meetingTypeShort('CLAS')];
    expect(visible.join(' ')).not.toContain('7004');
  });

  it('una sección sin NRC real no inventa uno en el tooltip', () => {
    const tip = blockTooltip({
      title: 'X', badge: null, code: 'IOC3103', type: 'CLAS', start: 0, end: 60, room: '',
      section: { ...section, hasNrc: false, nrc: 'IOC3103-2' },
    });
    expect(tip).not.toContain('NRC');
  });
});

describe('bloques cortos no se desbordan', () => {
  it('prioridad: nombre → horario → código/tipo → más líneas de nombre → badge', () => {
    // 20 min: solo cabe el nombre (se corta con «…»).
    expect(blockLayout(17, false)).toEqual({ nameLines: 1, showTime: false, showFooter: false, showBadge: false });
    // ~47 min a 0.85 px/min (40 px): nombre + horario, sin espacio para el pie.
    expect(blockLayout(40, false)).toEqual({ nameLines: 2, showTime: true, showFooter: false, showBadge: false });
    // Clase de 110 min: nombre, horario y pie.
    const mid = blockLayout(93, false);
    expect(mid.showTime && mid.showFooter).toBe(true);
    // Bloque alto: más líneas de nombre (máx. 3) y la etiqueta de electivo.
    const tall = blockLayout(200, true);
    expect(tall).toEqual({ nameLines: 3, showTime: true, showFooter: true, showBadge: true });
  });

  it('lo que se dibuja siempre cabe en la altura del bloque', () => {
    for (let h = 8; h < 260; h += 3) {
      const l = blockLayout(h, true);
      const used =
        6 + (l.showBadge ? 10 : 0) + l.nameLines * 11 + (l.showTime ? 11 : 0) + (l.showFooter ? 14 : 0);
      // El nombre mínimo (1 línea) se corta con ellipsis aunque el bloque sea más bajo.
      if (h >= 6 + 11) expect(used, `h=${h}`).toBeLessThanOrEqual(h);
    }
  });
});

describe('rango horario recortado', () => {
  it('va del primer al último bloque ±30 min', () => {
    const r = visibleRange(
      [{ start: 8 * 60 + 30, end: 10 * 60 + 20 }, { start: 15 * 60 + 30, end: 17 * 60 + 20 }],
      { pad: 30, snap: 10 },
    );
    expect(r).toEqual({ start: 8 * 60, end: 17 * 60 + 50 });
  });

  it('nunca es la jornada completa de 8:00 a 21:00 cuando el horario es corto', () => {
    const r = visibleRange([{ start: 10 * 60 + 30, end: 12 * 60 + 20 }], { pad: 30, snap: 10 });
    expect(r.end - r.start).toBeLessThan(13 * 60);
    expect(r.end - r.start).toBeGreaterThanOrEqual(240);
  });

  it('se ajusta a horas completas en la grilla de pantalla', () => {
    const r = visibleRange([{ start: 8 * 60 + 30, end: 10 * 60 + 20 }], { pad: 30, snap: 60 });
    expect(r.start % 60).toBe(0);
    expect(r.end % 60).toBe(0);
    expect(r.start).toBeLessThanOrEqual(8 * 60);
    expect(r.end).toBeGreaterThanOrEqual(10 * 60 + 50);
  });

  it('sin bloques devuelve un rango por defecto razonable', () => {
    const r = visibleRange([]);
    expect(r.end).toBeGreaterThan(r.start);
  });
});

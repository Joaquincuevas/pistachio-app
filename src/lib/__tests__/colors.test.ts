import { describe, expect, it } from 'vitest';
import { contrastRatio, deltaE2000, mix } from '../colorMath';
import {
  assignColors,
  blockPaint,
  hashCode,
  SCHEDULE_PALETTE,
} from '../scheduleColors';

describe('paleta del horario', () => {
  it('tiene al menos 8 tonos', () => {
    expect(SCHEDULE_PALETTE.length).toBeGreaterThanOrEqual(8);
  });

  it('todos los pares de colores base quedan a ΔE00 ≥ 20', () => {
    const worst: { a: string; b: string; de: number }[] = [];
    for (let i = 0; i < SCHEDULE_PALETTE.length; i++) {
      for (let j = i + 1; j < SCHEDULE_PALETTE.length; j++) {
        const de = deltaE2000(SCHEDULE_PALETTE[i].solid, SCHEDULE_PALETTE[j].solid);
        worst.push({ a: SCHEDULE_PALETTE[i].name, b: SCHEDULE_PALETTE[j].name, de });
      }
    }
    const min = worst.reduce((m, x) => (x.de < m.de ? x : m));
    expect(min.de, `${min.a} / ${min.b}`).toBeGreaterThanOrEqual(20);
  });

  it('la paleta parte del verde oliva de la marca', () => {
    expect(SCHEDULE_PALETTE[0].solid).toBe('#4A7C59');
  });

  it('el texto cumple contraste AA (≥ 4.5) en clase, ayudantía y laboratorio', () => {
    for (const c of SCHEDULE_PALETTE) {
      for (const kind of ['class', 'ayud', 'lab'] as const) {
        const p = blockPaint(c, kind);
        // Sobre rayas el peor caso es la raya más oscura, no el relleno.
        const bg = p.stripes ?? p.fill;
        expect(contrastRatio(p.text, bg), `${c.name} ${kind} texto`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.text, p.fill), `${c.name} ${kind} texto/relleno`).toBeGreaterThanOrEqual(4.5);
        // El chip del tipo también (texto del chip sobre el relleno del chip).
        expect(contrastRatio(p.chipText, p.chipFill), `${c.name} ${kind} chip`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('las rayas no restan contraste al texto ni se confunden con el relleno', () => {
    for (const c of SCHEDULE_PALETTE) {
      expect(c.stripe).toBe(mix(c.solid, c.tint, 0.2));
      expect(contrastRatio(c.ink, c.stripe)).toBeGreaterThanOrEqual(4.5);
      expect(c.stripe).not.toBe(c.tint);
    }
  });
});

describe('tratamiento por tipo de reunión', () => {
  const c = SCHEDULE_PALETTE[3];
  it('clase = relleno sólido; ayudantía = relleno claro; laboratorio = rayado y borde grueso', () => {
    const cls = blockPaint(c, 'class');
    const ay = blockPaint(c, 'ayud');
    const lab = blockPaint(c, 'lab');
    expect(cls.fill).toBe(c.solid);
    expect(cls.stripes).toBeNull();
    expect(ay.fill).toBe(c.tint);
    expect(ay.stripes).toBeNull();
    expect(lab.stripes).not.toBeNull();
    expect(lab.borderWidth).toBeGreaterThan(ay.borderWidth);
    expect(ay.borderWidth).toBeGreaterThan(cls.borderWidth);
  });

  it('las tres variantes comparten el mismo color del ramo', () => {
    for (const kind of ['class', 'ayud', 'lab'] as const) {
      expect(blockPaint(c, kind).border).toBe(c.solid);
    }
  });
});

describe('asignación de color por ramo', () => {
  const N = SCHEDULE_PALETTE.length;
  const CODES = [
    'ING1201', 'ING1202', 'ING1203', 'ING2103', 'ING2203', 'ICC3204', 'ICC4101', 'ICC5105', 'ICC0031', 'ICC0017',
    'ICE5204', 'ICE3101', 'ICI3202', 'ICI3201', 'IOC3101', 'IOC4103', 'ICQ3101', 'ICA4130', 'ICQ0002', 'MCSI1118',
  ];

  it('el hash es estable entre ejecuciones', () => {
    expect(hashCode('ING1201')).toBe(hashCode('ING1201'));
    expect(hashCode('ING1201')).not.toBe(hashCode('ING1202'));
    // FNV-1a de 32 bits de "ING1201", verificado aparte. Si cambia el hash, los colores de todos los ramos cambiarían.
    expect(hashCode('ING1201')).toBe(283685463);
  });

  it('un ramo sin colisión conserva su color base hash % N, con cualquier otro horario', () => {
    const alone = assignColors(['ICC4101']).get('ICC4101');
    expect(alone).toBe(hashCode('ICC4101') % N);
    // Con otros ramos presentes que no colisionan con él, no se mueve.
    const others = CODES.filter((c) => c !== 'ICC4101' && hashCode(c) % N !== alone).slice(0, 3);
    expect(assignColors(['ICC4101', ...others]).get('ICC4101')).toBe(alone);
  });

  it('nunca repite color dentro de un horario de hasta N ramos (1.000 horarios al azar)', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    for (let t = 0; t < 1000; t++) {
      const size = 1 + Math.floor(rnd() * N);
      const pick = [...CODES].sort(() => rnd() - 0.5).slice(0, size);
      const idx = [...assignColors(pick).values()];
      expect(new Set(idx).size).toBe(size);
    }
  });

  it('no depende del orden en que se agregan los ramos', () => {
    const a = assignColors(CODES.slice(0, 8));
    const b = assignColors([...CODES.slice(0, 8)].reverse());
    for (const [code, i] of a) expect(b.get(code)).toBe(i);
  });

  it('con más ramos que colores no falla: repite, pero cada ramo tiene color', () => {
    const m = assignColors(CODES);
    expect(m.size).toBe(CODES.length);
    for (const i of m.values()) expect(i).toBeGreaterThanOrEqual(0);
    for (const i of m.values()) expect(i).toBeLessThan(N);
  });
});

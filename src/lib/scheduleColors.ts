import type { MeetingKind } from './schedule';
import { mix } from './colorMath';

/**
 * Colores del horario, compartidos por la grilla y la imagen exportada.
 *
 * Un color por ramo, con tres tratamientos según el tipo de reunión:
 *   · clase       → relleno sólido, texto blanco
 *   · ayudantía   → relleno claro (tinte), borde y texto del color del ramo
 *   · laboratorio → tinte rayado + borde grueso
 *
 * Los 10 colores base salen de `scripts/find-schedule-palette.ts`: parten del
 * verde oliva de la marca y se eligen a ΔE00 ≥ 20 entre sí, todos con texto
 * blanco AA. Los tests (`scheduleColors.test.ts`) vuelven a validar ambas cosas.
 */

export interface ScheduleColor {
  name: string;
  /** Color pleno: relleno de clases y borde de todo lo demás. */
  solid: string;
  /** Relleno claro de ayudantías y laboratorios. */
  tint: string;
  /** Texto sobre el tinte. */
  ink: string;
  /** Color de las rayas del laboratorio (el sólido diluido sobre el tinte). */
  stripe: string;
}

const entry = (name: string, solid: string, tint: string, ink: string): ScheduleColor => ({
  name,
  solid,
  tint,
  ink,
  stripe: mix(solid, tint, 0.2),
});

export const SCHEDULE_PALETTE: ScheduleColor[] = [
  entry('Olivo', '#4A7C59', '#E8F4EB', '#243F2C'),
  entry('Ciruela', '#6B085F', '#FDECF9', '#4F2E48'),
  entry('Terracota', '#AB5523', '#FFEDE4', '#52311F'),
  entry('Azul', '#1274C8', '#EBF1FF', '#243A5A'),
  entry('Oliva oscuro', '#433900', '#F6F0E3', '#41391B'),
  entry('Rosa', '#C44466', '#FFECEF', '#582B35'),
  entry('Marino', '#28395C', '#EEF0FA', '#31394E'),
  entry('Lavanda', '#8166A1', '#F5EEFD', '#413352'),
  entry('Verde azulado', '#02636E', '#E5F3F6', '#163F45'),
  entry('Mostaza', '#7C7402', '#F5F1DF', '#3E3A17'),
];

/** FNV-1a de 32 bits: estable entre sesiones y dispositivos (no depende de Math.random). */
export function hashCode(code: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Índice de color por ramo. Cada ramo parte de `hash(código) % N`, así que su
 * color no cambia al agregar o quitar otros ramos; solo si dos ramos del horario
 * actual caen en el mismo tono, el segundo (en orden de código) pasa al siguiente
 * libre. Con más ramos que colores es inevitable repetir.
 */
export function assignColors(codes: string[]): Map<string, number> {
  const n = SCHEDULE_PALETTE.length;
  const unique = [...new Set(codes)].sort();
  const taken = new Set<number>();
  const out = new Map<string, number>();
  for (const code of unique) {
    let idx = hashCode(code) % n;
    if (taken.size < n) while (taken.has(idx)) idx = (idx + 1) % n;
    taken.add(idx);
    out.set(code, idx);
  }
  return out;
}

export interface BlockPaint {
  kind: MeetingKind;
  fill: string;
  /** Texto principal (nombre, horario y código comparten color: la jerarquía es de tamaño y peso). */
  text: string;
  border: string;
  borderWidth: number;
  /** Rayas diagonales sobre el relleno (laboratorio). */
  stripes: string | null;
  /** Chip del tipo de reunión: invierte los colores para que siempre contraste. */
  chipFill: string;
  chipText: string;
}

/** Tratamiento visual de un bloque según el tipo de reunión. */
export function blockPaint(color: ScheduleColor, kind: MeetingKind): BlockPaint {
  switch (kind) {
    case 'class':
      return {
        kind,
        fill: color.solid,
        text: '#FFFFFF',
        border: color.solid,
        borderWidth: 1,
        stripes: null,
        chipFill: '#FFFFFF',
        chipText: color.solid,
      };
    case 'ayud':
      return {
        kind,
        fill: color.tint,
        text: color.ink,
        border: color.solid,
        borderWidth: 1.5,
        stripes: null,
        chipFill: color.solid,
        chipText: '#FFFFFF',
      };
    case 'lab':
      return {
        kind,
        fill: color.tint,
        text: color.ink,
        border: color.solid,
        borderWidth: 3,
        stripes: color.stripe,
        chipFill: color.solid,
        chipText: '#FFFFFF',
      };
  }
}

/** Fondo CSS de un bloque (con rayas si corresponde). */
export function paintBackground(p: BlockPaint): string {
  return p.stripes
    ? `repeating-linear-gradient(135deg, ${p.stripes} 0 5px, ${p.fill} 5px 11px)`
    : p.fill;
}

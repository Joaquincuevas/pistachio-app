/**
 * Busca los colores base de la paleta del horario: elige tonos oscuros y
 * apagados (texto blanco AA) que queden a ΔE00 ≥ 20 entre sí, partiendo del
 * verde oliva de la marca. Uso: npx tsx scripts/find-schedule-palette.ts
 */
import { contrastRatio, deltaE2000, lchToHex } from '../src/lib/colorMath';

const SEED = '#4A7C59'; // acento de Pistachio
const MIN_DE = 20;

const candidates = new Set<string>();
for (let L = 24; L <= 52; L += 2) {
  for (let C = 24; C <= 66; C += 3) {
    for (let h = 0; h < 360; h += 3) {
      const hex = lchToHex(L, C, h);
      if (hex && contrastRatio(hex, '#FFFFFF') >= 4.6) candidates.add(hex);
    }
  }
}

const chosen = [SEED];
while (chosen.length < 14) {
  let best: string | null = null;
  let bestMin = 0;
  for (const c of candidates) {
    const min = Math.min(...chosen.map((x) => deltaE2000(c, x)));
    if (min > bestMin) {
      bestMin = min;
      best = c;
    }
  }
  if (!best || bestMin < MIN_DE) break;
  chosen.push(best);
  console.log(chosen.length, best, 'min ΔE00 =', bestMin.toFixed(1), 'contraste blanco =', contrastRatio(best, '#FFFFFF').toFixed(2));
}

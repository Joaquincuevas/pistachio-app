import { useMemo } from 'react';
import { DAYS_SHORT, meetingKind, type Section } from '@/lib/schedule';
import {
  blockLayout,
  blockTooltip,
  meetingTypeShort,
  timeRange,
  visibleRange,
} from '@/lib/scheduleBlock';
import { assignColors, blockPaint, paintBackground, SCHEDULE_PALETTE } from '@/lib/scheduleColors';

const PX_PER_MIN = 0.85;

export interface GridItem {
  /** Clave de color: un color por ramo. */
  code: string;
  /** Código del ramo en el horario, ej. "ICC5105". */
  short: string;
  /** Nombre legible del ramo (sin «ELECTIVO N ICC:»). */
  title: string;
  /** «Electivo ICC» cuando el ramo es un electivo. */
  badge: string | null;
  section: Section;
}

interface Block extends GridItem {
  day: number;
  start: number;
  end: number;
  type: string;
  room: string;
  conflict: boolean;
}

/**
 * Cuadrícula semanal (lun-vie) con los bloques de las secciones elegidas.
 * Cada bloque muestra el nombre del ramo, el horario y, abajo, el código con el
 * tipo de reunión como chip. El NRC solo va en el tooltip.
 */
export function WeekGrid({ items }: { items: GridItem[] }) {
  const { blocks, colorByCode, range } = useMemo(() => {
    const colorByCode = assignColors(items.map((it) => it.code));
    const flat: Block[] = [];
    for (const it of items) {
      for (const m of it.section.meetings) {
        flat.push({ ...it, day: m.day, start: m.start, end: m.end, type: m.type, room: m.room, conflict: false });
      }
    }
    // Marca los bloques que se pisan (mismo día, se solapan) de distintos ramos.
    for (let i = 0; i < flat.length; i++) {
      for (let j = i + 1; j < flat.length; j++) {
        const a = flat[i];
        const b = flat[j];
        if (a.day === b.day && a.start < b.end && b.start < a.end && a.code !== b.code) {
          a.conflict = true;
          b.conflict = true;
        }
      }
    }
    // El eje se ajusta al primer y último bloque, en horas completas.
    return { blocks: flat, colorByCode, range: visibleRange(flat, { pad: 30, snap: 60 }) };
  }, [items]);

  const height = (range.end - range.start) * PX_PER_MIN;
  const hours: number[] = [];
  for (let h = Math.ceil(range.start / 60); h * 60 <= range.end; h++) hours.push(h);

  return (
    <div className="overflow-x-auto" data-testid="week-grid">
      <div className="flex min-w-[520px] gap-1">
        {/* Eje de horas */}
        <div className="w-9 shrink-0" style={{ height: height + 24 }}>
          <div className="h-6" />
          <div className="relative" style={{ height }}>
            {hours.map((h) => (
              <span
                key={h}
                className="absolute -translate-y-1/2 text-[10px] text-text-tertiary"
                style={{ top: (h * 60 - range.start) * PX_PER_MIN }}
              >
                {h}:00
              </span>
            ))}
          </div>
        </div>

        {/* Columnas por día */}
        {DAYS_SHORT.map((label, day) => (
          <div key={label} className="min-w-0 flex-1">
            <div className="flex h-6 items-center justify-center text-xs font-semibold text-text-secondary">
              {label}
            </div>
            <div className="relative rounded-lg border border-border bg-card" style={{ height }}>
              {hours.map((h) => (
                <div
                  key={h}
                  className="absolute inset-x-0 border-t border-border/50"
                  style={{ top: (h * 60 - range.start) * PX_PER_MIN }}
                  aria-hidden
                />
              ))}
              {blocks
                .filter((b) => b.day === day)
                .map((b, i) => {
                  const kind = meetingKind(b.type);
                  const paint = blockPaint(SCHEDULE_PALETTE[colorByCode.get(b.code) ?? 0], kind);
                  const top = (b.start - range.start) * PX_PER_MIN;
                  const h = (b.end - b.start) * PX_PER_MIN;
                  const layout = blockLayout(h, Boolean(b.badge));
                  const tooltip = blockTooltip({
                    title: b.title,
                    badge: b.badge,
                    code: b.short,
                    type: b.type,
                    start: b.start,
                    end: b.end,
                    room: b.room,
                    section: b.section,
                  });
                  const danger = b.conflict;
                  return (
                    <div
                      key={`${b.section.nrc}-${i}`}
                      role="img"
                      aria-label={tooltip.replace(/\n/g, '. ')}
                      title={tooltip}
                      className="absolute inset-x-0.5 flex min-w-0 flex-col overflow-hidden rounded-md px-1.5 py-[3px]"
                      style={{
                        top,
                        height: h,
                        background: danger ? 'rgb(var(--c-danger-light))' : paintBackground(paint),
                        color: danger ? 'rgb(var(--c-danger))' : paint.text,
                        border: `${paint.borderWidth}px solid ${danger ? 'rgb(var(--c-danger))' : paint.border}`,
                      }}
                    >
                      {layout.showBadge && b.badge && (
                        <span className="block truncate text-[8px] font-semibold uppercase leading-[10px] tracking-wide opacity-90">
                          {b.badge}
                        </span>
                      )}
                      <span
                        className="block break-words text-[10px] font-semibold leading-[11px]"
                        style={{
                          display: '-webkit-box',
                          WebkitBoxOrient: 'vertical',
                          WebkitLineClamp: layout.nameLines,
                          overflow: 'hidden',
                        }}
                      >
                        {b.title}
                      </span>
                      {layout.showTime && (
                        <span className="tnum block truncate text-[9px] leading-[11px]">
                          {timeRange(b.start, b.end)}
                        </span>
                      )}
                      {layout.showFooter && (
                        <span className="mt-auto flex min-w-0 items-center justify-between gap-1 pt-0.5">
                          <span className="truncate text-[9px] leading-[12px]">{b.short}</span>
                          <span
                            className="shrink-0 rounded px-1 text-[8px] font-bold uppercase leading-[12px] tracking-wide"
                            style={{
                              background: danger ? 'rgb(var(--c-danger))' : paint.chipFill,
                              color: danger ? '#FFFFFF' : paint.chipText,
                            }}
                          >
                            {meetingTypeShort(b.type)}
                          </span>
                        </span>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

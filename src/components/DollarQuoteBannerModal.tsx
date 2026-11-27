import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  RefreshCw,
  ArrowLeftRight,
  X,
  Clock,
  ExternalLink,
  GripVertical,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '../lib/utils';
import { formatBRL } from '../lib/formatCurrency';

interface DollarQuoteData {
  bid: number;
  ask: number;
  high: number;
  low: number;
  pctChange: number;
  varBid: number;
  updatedAt: string;
  source: string;
  isFallback?: boolean;
}

interface FloatingPosition {
  x: number;
  y: number;
}

const CACHE_KEY = 'godshop_last_dollar_quote_v1';
const POS_STORAGE_KEY = 'godshop_dollar_fab_pos_v1';

function readCachedQuote(): DollarQuoteData {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.bid === 'number' && parsed.bid > 0) {
        return { ...parsed, isFallback: true };
      }
    }
  } catch {
    // ignore storage errors
  }
  return {
    bid: 5.75,
    ask: 5.76,
    high: 5.79,
    low: 5.71,
    pctChange: 0,
    varBid: 0,
    updatedAt: '',
    source: 'Referência local',
    isFallback: true,
  };
}

function clampPosition(pos: FloatingPosition, el?: HTMLElement | null): FloatingPosition {
  if (typeof window === 'undefined') return pos;
  const width = el?.offsetWidth || 108;
  const height = el?.offsetHeight || 36;
  const maxX = Math.max(8, window.innerWidth - width - 8);
  const maxY = Math.max(8, window.innerHeight - height - 8);
  return {
    x: Math.min(Math.max(8, pos.x), maxX),
    y: Math.min(Math.max(8, pos.y), maxY),
  };
}

function readSavedPosition(): FloatingPosition {
  if (typeof window === 'undefined') return { x: 12, y: 120 };
  try {
    const raw = localStorage.getItem(POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
        return clampPosition({ x: parsed.x, y: parsed.y });
      }
    }
  } catch {
    // ignore storage errors
  }
  return clampPosition({ x: 12, y: Math.max(76, window.innerHeight - 134) });
}

async function fetchDollarQuote(): Promise<DollarQuoteData> {
  // 1. Primary: AwesomeAPI (USD-BRL comercial em tempo real)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`https://economia.awesomeapi.com.br/last/USD-BRL?t=${Date.now()}`, {
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      const usd = data?.USDBRL;
      const bid = parseFloat(usd?.bid);
      if (!isNaN(bid) && bid > 0) {
        const quote: DollarQuoteData = {
          bid,
          ask: parseFloat(usd?.ask) || bid,
          high: parseFloat(usd?.high) || bid,
          low: parseFloat(usd?.low) || bid,
          pctChange: parseFloat(usd?.pctChange) || 0,
          varBid: parseFloat(usd?.varBid) || 0,
          updatedAt: usd?.create_date || new Date().toISOString(),
          source: 'AwesomeAPI • Comercial',
          isFallback: false,
        };
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify(quote));
        } catch {}
        return quote;
      }
    }
  } catch {
    // try fallback source
  }

  // 2. Fallback: Open Exchange Rate API
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`https://open.er-api.com/v6/latest/USD`, {
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      const bid = parseFloat(data?.rates?.BRL);
      if (!isNaN(bid) && bid > 0) {
        const quote: DollarQuoteData = {
          bid,
          ask: bid,
          high: bid,
          low: bid,
          pctChange: 0,
          varBid: 0,
          updatedAt: new Date().toISOString(),
          source: 'ExchangeRate API',
          isFallback: false,
        };
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify(quote));
        } catch {}
        return quote;
      }
    }
  } catch {
    // fall through to cached quote
  }

  return readCachedQuote();
}

export default function DollarQuoteBannerModal() {
  const queryClient = useQueryClient();
  const [isOpen, setIsOpen] = useState(false);
  const [usdInput, setUsdInput] = useState('100');
  const [brlInput, setBrlInput] = useState('');
  const [position, setPosition] = useState<FloatingPosition>(() => readSavedPosition());
  const [isDragging, setIsDragging] = useState(false);

  const fabRef = useRef<HTMLButtonElement | null>(null);
  const suppressClickRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    dragUnlocked: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  }>({
    active: false,
    dragUnlocked: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    moved: false,
  });

  const {
    data: quote = readCachedQuote(),
    isFetching,
    refetch,
  } = useQuery<DollarQuoteData>({
    queryKey: ['dollarQuoteDetails'],
    queryFn: async () => {
      const result = await fetchDollarQuote();
      if (result?.bid > 0) {
        queryClient.setQueryData(['dollarRate'], result.bid);
      }
      return result;
    },
    refetchInterval: 1000 * 60 * 2, // auto-update every 2 minutes
    staleTime: 1000 * 60,
  });

  // Sync BRL preview when quote updates
  useEffect(() => {
    const parsedUsd = parseFloat(usdInput.replace(',', '.'));
    if (!isNaN(parsedUsd)) {
      setBrlInput((parsedUsd * quote.bid).toFixed(2));
    }
  }, [quote.bid]);

  // Keep floating icon inside viewport on resize/orientation change
  useEffect(() => {
    const handleResize = () => {
      setPosition((prev) => {
        const next = clampPosition(prev, fabRef.current);
        try {
          localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(next));
        } catch {}
        return next;
      });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Press-and-hold (220ms) unlocks drag; quick tap/click opens modal cleanly via onClick
  useEffect(() => {
    const clearHoldTimer = () => {
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st.active || (st.pointerId !== null && e.pointerId !== st.pointerId)) return;
      if (!st.dragUnlocked) return;

      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;
      if (!st.moved && Math.hypot(dx, dy) > 3) {
        st.moved = true;
      }

      const clamped = clampPosition(
        { x: st.origX + dx, y: st.origY + dy },
        fabRef.current
      );
      setPosition(clamped);
    };

    const handlePointerUpOrCancel = (e: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st.active || (st.pointerId !== null && e.pointerId !== st.pointerId)) return;

      clearHoldTimer();
      const wasUnlocked = st.dragUnlocked;
      const didMove = st.moved;

      st.active = false;
      st.dragUnlocked = false;
      st.pointerId = null;
      st.moved = false;
      setIsDragging(false);

      if (wasUnlocked || didMove) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 120);

        setPosition((curr) => {
          const finalPos = clampPosition(curr, fabRef.current);
          try {
            localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(finalPos));
          } catch {}
          return finalPos;
        });
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerUpOrCancel);
    window.addEventListener('pointercancel', handlePointerUpOrCancel);
    return () => {
      clearHoldTimer();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUpOrCancel);
      window.removeEventListener('pointercancel', handlePointerUpOrCancel);
    };
  }, []);

  // Close modal on ESC key
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    suppressClickRef.current = false;
    dragStateRef.current = {
      active: true,
      dragUnlocked: false,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: position.x,
      origY: position.y,
      moved: false,
    };

    holdTimerRef.current = window.setTimeout(() => {
      if (!dragStateRef.current.active) return;
      dragStateRef.current.dragUnlocked = true;
      suppressClickRef.current = true;
      setIsDragging(true);
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(15);
        }
      } catch {}
    }, 220);
  };

  const handleFabClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setIsOpen(true);
  };

  const handleUsdChange = (val: string) => {
    setUsdInput(val);
    const num = parseFloat(val.replace(',', '.'));
    if (isNaN(num)) {
      setBrlInput('');
    } else {
      setBrlInput((num * quote.bid).toFixed(2));
    }
  };

  const handleBrlChange = (val: string) => {
    setBrlInput(val);
    const num = parseFloat(val.replace(',', '.'));
    if (isNaN(num) || quote.bid <= 0) {
      setUsdInput('');
    } else {
      setUsdInput((num / quote.bid).toFixed(2));
    }
  };

  const handleRefresh = async (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const res = await refetch();
    if (res.data && !res.data.isFallback) {
      toast.success(`Dólar atualizado: ${formatBRL(res.data.bid)}`);
    } else if (res.data) {
      toast.info(`Usando cotação salva: ${formatBRL(res.data.bid)}`);
    }
  };

  const isPositive = quote.pctChange > 0;
  const isNegative = quote.pctChange < 0;

  const formattedUpdatedTime = (() => {
    if (!quote.updatedAt) return 'Agora';
    try {
      const normalized = quote.updatedAt.includes(' ')
        ? quote.updatedAt.replace(' ', 'T')
        : quote.updatedAt;
      const d = new Date(normalized);
      if (isNaN(d.getTime())) return quote.updatedAt;
      return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return 'Agora';
    }
  })();

  if (typeof document === 'undefined') {
    return null;
  }

  return (
    <>
      {/* Ícone Flutuante Mini & Arrastável da Cotação do Dólar */}
      {createPortal(
        <button
          ref={fabRef}
          type="button"
          onPointerDown={handlePointerDown}
          onClick={handleFabClick}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            left: `${position.x}px`,
            top: `${position.y}px`,
            WebkitUserSelect: 'none',
            WebkitTouchCallout: 'none',
          }}
          title="Toque para abrir a Cotação do Dólar • Segure para arrastar"
          className={cn(
            'fixed z-[65] touch-none select-none group flex items-center gap-1.5 rounded-full pl-1 pr-2 py-1 border bg-zinc-950/90 backdrop-blur-xl transition-transform duration-150',
            isDragging
              ? 'cursor-grabbing scale-110 border-emerald-400 ring-2 ring-emerald-400/40 shadow-[0_12px_32px_rgba(16,185,129,0.5)]'
              : 'cursor-pointer border-emerald-400/40 shadow-[0_6px_20px_rgba(0,0,0,0.55),0_0_12px_rgba(16,185,129,0.2)] hover:border-emerald-400/80 hover:scale-[1.03]'
          )}
        >
          <span className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 text-zinc-950">
            <DollarSign className={cn('h-3 w-3 stroke-[2.75]', isFetching && 'animate-pulse')} />
          </span>

          <div className="flex items-center gap-1 leading-none whitespace-nowrap">
            <span className="text-[11px] font-black tracking-tight text-white tabular-nums">
              {formatBRL(quote.bid)}
            </span>
            <span
              className={cn(
                'text-[8px] font-bold tabular-nums',
                isPositive
                  ? 'text-emerald-400'
                  : isNegative
                  ? 'text-rose-400'
                  : 'text-zinc-400'
              )}
            >
              {quote.pctChange >= 0 ? '+' : ''}
              {quote.pctChange.toFixed(1)}%
            </span>
          </div>

          <GripVertical className="h-3 w-3 text-zinc-500 group-hover:text-zinc-300 shrink-0 -ml-0.5" />
        </button>,
        document.body
      )}

      {/* Janela / Modal da Cotação do Dólar ao Clicar no Ícone Flutuante */}
      {isOpen &&
        createPortal(
          <div
            onClick={() => setIsOpen(false)}
            className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-in fade-in duration-150"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative overflow-hidden bg-zinc-950/95 border border-emerald-500/35 w-full max-w-[340px] sm:max-w-sm max-h-[88vh] overflow-y-auto rounded-2xl p-4 shadow-[0_20px_60px_rgba(0,0,0,0.85)] space-y-3.5 my-auto text-white animate-in zoom-in-95 duration-150"
            >
              {/* Brilho decorativo sutil */}
              <div className="pointer-events-none absolute -top-12 -right-12 h-32 w-32 rounded-full bg-emerald-500/15 blur-2xl" />
              <div className="pointer-events-none absolute -bottom-12 -left-12 h-32 w-32 rounded-full bg-amber-500/10 blur-2xl" />

              {/* Header */}
              <div className="relative flex items-center justify-between border-b border-white/10 pb-2.5 gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-7 w-7 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-zinc-950 shrink-0 shadow-md shadow-emerald-500/20">
                    <DollarSign className="h-3.5 w-3.5 stroke-[2.5]" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-bold text-sm text-white leading-tight truncate">
                      Cotação do Dólar
                    </h3>
                    <p className="text-[10px] text-zinc-400 truncate">{quote.source}</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
                  aria-label="Fechar janela"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Card Principal da Cotação */}
              <div className="relative rounded-xl bg-gradient-to-br from-emerald-500/15 via-zinc-900/90 to-amber-500/10 border border-emerald-500/30 p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-emerald-400">
                    Dólar Comercial (Compra)
                  </p>
                  <p className="text-2xl font-black tracking-tight text-white tabular-nums mt-0.5">
                    {formatBRL(quote.bid)}
                  </p>
                  <p className="text-[10px] text-zinc-400 mt-1 flex items-center gap-1">
                    <Clock className="h-2.5 w-2.5 text-emerald-400/80" />
                    Atualizado às {formattedUpdatedTime}
                  </p>
                </div>

                <div className="text-right space-y-1 shrink-0">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border',
                      isPositive
                        ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/35'
                        : isNegative
                        ? 'bg-rose-500/15 text-rose-400 border-rose-500/35'
                        : 'bg-white/5 text-zinc-300 border-white/15'
                    )}
                  >
                    {isPositive ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : isNegative ? (
                      <TrendingDown className="h-3 w-3" />
                    ) : null}
                    {quote.pctChange >= 0 ? '+' : ''}
                    {quote.pctChange.toFixed(2)}%
                  </span>
                  <p className="text-[10px] text-zinc-400">
                    Venda: <strong className="text-white tabular-nums">{formatBRL(quote.ask)}</strong>
                  </p>
                </div>
              </div>

              {/* Mínima / Máxima / Variação */}
              <div className="relative grid grid-cols-3 gap-2 text-center">
                <div className="p-2 rounded-xl bg-white/5 border border-white/10">
                  <p className="text-[9px] text-zinc-400 uppercase font-semibold">Mínima</p>
                  <p className="text-xs font-bold text-white tabular-nums mt-0.5">{formatBRL(quote.low)}</p>
                </div>
                <div className="p-2 rounded-xl bg-white/5 border border-white/10">
                  <p className="text-[9px] text-zinc-400 uppercase font-semibold">Máxima</p>
                  <p className="text-xs font-bold text-white tabular-nums mt-0.5">{formatBRL(quote.high)}</p>
                </div>
                <div className="p-2 rounded-xl bg-white/5 border border-white/10">
                  <p className="text-[9px] text-zinc-400 uppercase font-semibold">Variação</p>
                  <p
                    className={cn(
                      'text-xs font-bold tabular-nums mt-0.5',
                      quote.varBid > 0
                        ? 'text-emerald-400'
                        : quote.varBid < 0
                        ? 'text-rose-400'
                        : 'text-white'
                    )}
                  >
                    {quote.varBid >= 0 ? '+' : ''}
                    {quote.varBid.toFixed(4).replace('.', ',')}
                  </p>
                </div>
              </div>

              {/* Conversor Rápido USD <-> BRL */}
              <div className="relative space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1">
                    <ArrowLeftRight className="h-3 w-3 text-emerald-400" />
                    Conversor Rápido
                  </span>
                  <div className="flex items-center gap-1">
                    {['50', '100', '500', '1000'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleUsdChange(preset)}
                        className="px-1.5 py-0.5 rounded-md bg-white/5 hover:bg-emerald-500/20 hover:text-emerald-300 border border-white/10 text-[10px] font-bold transition cursor-pointer"
                      >
                        ${preset}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1 min-w-0">
                    <label className="text-[10px] font-semibold text-zinc-400 block truncate">
                      Dólar (US$)
                    </label>
                    <input
                      type="number"
                      step="any"
                      value={usdInput}
                      onChange={(e) => handleUsdChange(e.target.value)}
                      placeholder="0.00"
                      className="w-full min-w-0 px-2.5 py-1.5 rounded-xl bg-black/60 border border-white/15 text-xs sm:text-sm font-bold text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>

                  <div className="space-y-1 min-w-0">
                    <label className="text-[10px] font-semibold text-zinc-400 block truncate">
                      Reais (R$)
                    </label>
                    <input
                      type="number"
                      step="any"
                      value={brlInput}
                      onChange={(e) => handleBrlChange(e.target.value)}
                      placeholder="0.00"
                      className="w-full min-w-0 px-2.5 py-1.5 rounded-xl bg-black/60 border border-white/15 text-xs sm:text-sm font-bold text-emerald-400 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                </div>
              </div>

              {/* Footer Actions */}
              <div className="relative flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-white/10">
                <Link
                  to="/price-table"
                  onClick={() => setIsOpen(false)}
                  className="text-[11px] font-semibold text-emerald-400 hover:underline flex items-center gap-1"
                >
                  <ExternalLink className="h-3 w-3" />
                  Tabela de Preços
                </Link>

                <div className="flex items-center gap-1.5 ml-auto">
                  <button
                    type="button"
                    onClick={() => handleRefresh()}
                    disabled={isFetching}
                    className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={cn('h-3 w-3', isFetching && 'animate-spin')} />
                    {isFetching ? 'Atualizando...' : 'Atualizar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    className="px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-[11px] font-semibold transition cursor-pointer"
                  >
                    Fechar
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

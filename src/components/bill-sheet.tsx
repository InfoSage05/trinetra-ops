"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BillableProduct } from "@/components/product-picker";
import { CHARGE_FIELDS, QTY_UNITS, quantityPerCarton, rememberUnit, type Charges, type Line, type QtyUnit } from "@/components/bill-lines";
import type { RateTier } from "@/lib/rates";
import { RateChoicePicker } from "@/components/rate-choice";
import { estimateCharge, estimateLine, type LineMoney } from "@/components/bill-amounts";
import type { Plain } from "@/lib/action-result";
import type { BillPreview } from "@/domain/billing";
import { D, amountInWords, formatAmount, formatQuantity } from "@/lib/money";
import { MAX_BILL_ITEMS } from "@/lib/limits";
import { MAX_ZOOM, MIN_COL_WIDTH, MIN_ZOOM, type SheetPrefs } from "@/lib/client/use-sheet-prefs";

/**
 * The bill as a spreadsheet, laid out like the owner's Excel template. Keyboard works like Excel:
 * type an item name and press Enter, Tab to move right, Enter to go to the next row, arrows to move up and down.
 */

type Props = {
  products: BillableProduct[];
  lines: Line[];
  filledLines: Line[];
  preview: Plain<BillPreview> | null;
  charges: Charges;
  onCharges: (charges: Charges) => void;
  /** Changes row `index`; rows that do not exist yet are created. */
  onEdit: (index: number, patch: Partial<Line>) => void;
  onClear: (index: number) => void;
  onActivate: (index: number) => void;
  rateTier: RateTier;
  /** True when the goods go to another state (IGST instead of CGST + SGST). */
  interState: boolean;
  prefs: SheetPrefs;
  onPrefs: (change: Partial<SheetPrefs>) => void;
};

// Standard column widths in pixels (before zooming). The owner can drag any of them wider or narrower, like in Excel.
const DEFAULT_COLS = [4, 20, 5, 6, 6, 7, 7, 12, 8, 8, 8, 10, 3].map((p) => Math.round(p * 9.8));
const COL = { item: 0, cartons: 1, perCarton: 2, quantity: 3, unit: 4, rate: 5 } as const;
const th = "border border-neutral-400 bg-neutral-100 px-1 py-1 text-center text-[11px] font-bold uppercase leading-tight";
const td = "border border-neutral-300 px-1 py-0 align-middle";
const num = `${td} text-right tabular-nums`;

function rank(products: BillableProduct[], query: string): BillableProduct[] {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const haystack = (p: BillableProduct) => `${p.name} ${p.size ?? ""} ${p.categoryName ?? ""} ${p.sku ?? ""}`.toLowerCase();
  const hits = products.filter((p) => words.every((w) => haystack(p).includes(w)));
  const score = (p: BillableProduct) => (p.name.toLowerCase().startsWith(q) ? 0 : p.name.toLowerCase().includes(q) ? 1 : 2);
  return hits.sort((a, b) => score(a) - score(b));
}

function ItemCell({ product, products, dataCell, onPick, onNext, onFocusRow, onArrow }: {
  product: BillableProduct | undefined; products: BillableProduct[]; dataCell: string;
  onPick: (p: BillableProduct | null) => void; onNext: () => void; onFocusRow: () => void; onArrow: (delta: number) => void;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [box, setBox] = useState<{ left: number; top: number; width: number } | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  const matches = query !== null && query.trim() !== "" ? rank(products, query).slice(0, 8) : [];
  const measure = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    // Stay inside the window: on a small screen the cell may be scrolled out of view,
    // and an unclamped popup would appear half off the screen or overlap other things.
    const width = Math.min(Math.max(r.width, 320), window.innerWidth - 16);
    const left = Math.min(Math.max(r.left, 8), window.innerWidth - width - 8);
    setBox({ left, top: r.bottom, width });
  };
  const pick = (p: BillableProduct) => { onPick(p); setQuery(null); };

  return (
    <>
      <input
        ref={ref} data-cell={dataCell} aria-label="Item" autoComplete="off" spellCheck={false}
        className="w-full bg-transparent px-1 py-1.5 outline-none focus:bg-yellow-50"
        value={query ?? product?.name ?? ""} placeholder="type item name, size or category"
        onFocus={(e) => { onFocusRow(); e.currentTarget.select(); }}
        onBlur={() => setQuery(null)}
        onChange={(e) => {
          setQuery(e.target.value); setHighlight(0); measure();
          if (e.target.value === "" && product) onPick(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (matches.length > 0) setHighlight((h) => (e.key === "ArrowDown" ? Math.min(h + 1, matches.length - 1) : Math.max(h - 1, 0)));
            else onArrow(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (matches.length > 0) { pick(matches[highlight]); onNext(); } else if (product) onNext();
          } else if (e.key === "Tab" && matches.length > 0) {
            pick(matches[highlight]); // focus then moves to the next cell by itself
          } else if (e.key === "Escape") {
            setQuery(null);
          }
        }}
      />
      {matches.length > 0 && box && createPortal(
        <ul role="listbox" className="fixed z-50 max-h-64 overflow-auto rounded-xl bg-card py-1 text-sm shadow-lg ring-1 ring-foreground/10" style={{ left: box.left, top: box.top, width: box.width }}>
          {matches.map((p, i) => (
            <li
              key={p.id} role="option" aria-selected={i === highlight}
              className={`flex cursor-pointer justify-between gap-2 px-2 py-1.5 ${i === highlight ? "bg-yellow-100" : ""}`}
              onMouseDown={(e) => { e.preventDefault(); pick(p); onNext(); }}
            >
              <span className="min-w-0">{p.name}{p.size && <span className="text-muted-foreground"> · size {p.size}</span>}{p.categoryName && <span className="text-muted-foreground"> · {p.categoryName}</span>}</span>
              <span className="shrink-0 text-sm text-muted-foreground">₹{formatQuantity(p.unitPrice)} / piece + GST {formatQuantity(p.gstRate)}%</span>
            </li>
          ))}
        </ul>,
        document.body
      )}
    </>
  );
}

export function BillSheet({ products, lines, filledLines, preview, charges, onCharges, onEdit, onClear, onActivate, rateTier, interState, prefs, onPrefs }: Props) {
  const tableRef = useRef<HTMLTableElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [fitZoom, setFitZoom] = useState(100);
  const [liveCols, setLiveCols] = useState<number[] | null>(null); // widths while a column is being dragged
  const cols = liveCols ?? prefs.cols ?? DEFAULT_COLS;
  const naturalWidth = cols.reduce((a, b) => a + b, 0);
  const rowCount = Math.min(MAX_BILL_ITEMS, Math.max(prefs.rows, lines.length + 1));

  // "Fit" mode: scale the sheet so its whole width is on screen, so nobody has to scroll sideways.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measure = () => setFitZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.floor((frame.clientWidth / naturalWidth) * 100))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [prefs.wide, naturalWidth]);
  const zoom = prefs.zoom === 0 ? fitZoom : prefs.zoom;
  // Drag a header edge to change that column's width. The zoom is taken into account so the edge follows the mouse.
  const startResize = (index: number) => (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startWidths = [...cols];
    const scale = zoom / 100;
    const widthAt = (clientX: number) => Math.max(MIN_COL_WIDTH, Math.min(900, Math.round(startWidths[index] + (clientX - startX) / scale)));
    const move = (ev: PointerEvent) => setLiveCols(startWidths.map((w, i) => (i === index ? widthAt(ev.clientX) : w)));
    const up = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      onPrefs({ cols: startWidths.map((w, i) => (i === index ? widthAt(ev.clientX) : w)) });
      setLiveCols(null);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  };
  const setZoom = (value: number) => onPrefs({ zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value)) });

  const focusCell = (row: number, col: number) => {
    // A new row may still be rendering, so wait one tick.
    setTimeout(() => {
      const el = tableRef.current?.querySelector<HTMLInputElement>(`[data-cell="${row}:${col}"]`);
      el?.focus();
    }, 0);
  };
  const keys = (row: number, col: number) => (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); focusCell(row + 1, COL.item); }
    else if (e.key === "ArrowDown") { e.preventDefault(); focusCell(row + 1, col); }
    else if (e.key === "ArrowUp") { e.preventDefault(); focusCell(row - 1, col); }
  };

  // Each row's money: the server's figures once the bill has been priced, otherwise worked out here on the spot.
  const rowMoney: (LineMoney | null)[] = lines.map((line) => {
    const filledIndex = filledLines.findIndex((l) => l.rowId === line.rowId);
    const pl = filledIndex >= 0 ? preview?.lines[filledIndex] : undefined;
    if (pl) return { ex: D(pl.taxableValue), inc: D(pl.lineTotal), cgst: D(pl.cgstAmount), sgst: D(pl.sgstAmount), igst: D(pl.igstAmount) };
    return estimateLine(products.find((p) => p.id === line.productId), line, rateTier, interState);
  });
  const totalCartons = lines.reduce((s2, l) => {
    if (!l.productId || !l.cartons.trim()) return s2;
    try { const count = D(l.cartons); return count.greaterThan(0) ? s2.plus(count) : s2; } catch { return s2; }
  }, D(0));
  const cartonCharge = totalCartons.times(15).toFixed(2);
  const chargeAmount = (kind: keyof Charges) => kind === "CARTON" ? cartonCharge : charges[kind];
  const chargeMoney = new Map(CHARGE_FIELDS.map((c) => {
    const pc = preview?.charges.find((x) => x.kind === c.kind);
    return [c.kind, pc ? { ex: D(pc.taxableValue), inc: D(pc.lineTotal), cgst: D(pc.cgstAmount), sgst: D(pc.sgstAmount), igst: D(pc.igstAmount) } : estimateCharge(chargeAmount(c.kind), D(0), interState)] as const;
  }));
  const sumOf = (pick: (m: LineMoney) => ReturnType<typeof D>) =>
    [...rowMoney, ...chargeMoney.values()].reduce((s2, m) => (m ? s2.plus(pick(m)) : s2), D(0));
  const itemLines = preview?.lines ?? [];
  const anyAmount = rowMoney.some((m) => m !== null);
  const grandTotal = preview ? D(preview.grandTotal) : sumOf((m) => m.inc);
  void itemLines;

  const btn = "h-9 min-w-9 rounded-lg border border-input bg-card px-2 text-sm transition-colors hover:bg-accent outline-none focus-visible:border-ring";
  return (
    <div
      // "Full width" lets the sheet use the whole screen even though the page is a narrower column. The extra 1.5rem
      // leaves room for a scroll bar so the page itself never starts to scroll sideways.
      style={prefs.wide ? { width: "calc(100vw - 3.5rem)", marginLeft: "calc(50% - 50vw + 1.75rem)" } : undefined}
      data-testid="bill-sheet-area"
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm" data-testid="sheet-toolbar">
        <div className="flex items-center gap-1">
          <span className="text-muted-foreground">Size</span>
          <button type="button" aria-label="Make the sheet smaller" className={btn} onClick={() => setZoom(zoom - 10)}>−</button>
          <span className="w-12 text-center tabular-nums" data-testid="sheet-zoom">{zoom}%</span>
          <button type="button" aria-label="Make the sheet bigger" className={btn} onClick={() => setZoom(zoom + 10)}>+</button>
          <button type="button" className={`${btn} ${prefs.zoom === 0 ? "bg-primary text-primary-foreground hover:bg-primary" : ""}`} aria-pressed={prefs.zoom === 0} onClick={() => onPrefs({ zoom: 0 })}>Fit to screen</button>
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={prefs.wide} onChange={(e) => onPrefs({ wide: e.target.checked })} /> Use the full width of the screen
        </label>
        <div className="flex items-center gap-1">
          <span className="text-muted-foreground">Rows</span>
          <button type="button" aria-label="Show fewer rows" className={btn} onClick={() => onPrefs({ rows: prefs.rows - 5 })} disabled={prefs.rows <= 6}>−5</button>
          <span className="w-8 text-center tabular-nums" data-testid="sheet-rows">{rowCount}</span>
          <button type="button" aria-label="Show more rows" className={btn} onClick={() => onPrefs({ rows: prefs.rows + 5 })} disabled={rowCount >= MAX_BILL_ITEMS}>+5</button>
          <span className="text-muted-foreground">(up to {MAX_BILL_ITEMS} items on a bill)</span>
        </div>
        <button type="button" className={btn} disabled={prefs.cols === null} onClick={() => onPrefs({ cols: null })}>Reset column widths</button>
        <span className="hidden text-xs text-muted-foreground sm:inline">Tip: drag the edge of a column heading to change its width (double-click it to reset). Tip: drag the bottom-right corner of the sheet to make it taller or wider.</span>
      </div>
    <div ref={frameRef} className="resize overflow-auto rounded-xl bg-card ring-1 ring-foreground/10" style={{ minHeight: "12rem", maxHeight: "none" }} data-testid="bill-sheet">
      <div style={{ zoom: zoom / 100 }}>
      <table ref={tableRef} className="border-collapse text-sm" style={{ width: naturalWidth, tableLayout: "fixed" }}>
        <colgroup>
          {cols.map((w, i) => <col key={i} style={{ width: w }} />)}
        </colgroup>
        <thead>
          <tr>
            {["Sl no", "Description of goods", "HSN", "No of cartons", "Quantity per carton", "Total quantity", "Quantity unit", "Rate (per unit)", "CGST", "SGST", "IGST", "Total amount", ""].map((h, i) => (
              <th key={i} className={`${th} relative`}>
                {h}
                {i < cols.length - 1 && (
                  <span
                    role="separator" aria-orientation="vertical" aria-label={`Drag to change the width of ${h || "this"} column`} data-testid={`col-handle-${i}`}
                    onPointerDown={startResize(i)} onDoubleClick={() => onPrefs({ cols: null })}
                    className="absolute top-0 -right-1 z-10 h-full w-2.5 cursor-col-resize touch-none select-none hover:bg-primary/40"
                  />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rowCount }, (_, i) => {
            const line = lines[i];
            const product = line ? products.find((p) => p.id === line.productId) : undefined;
            const filledIndex = line ? filledLines.findIndex((l) => l.rowId === line.rowId) : -1;
            const pl = filledIndex >= 0 ? preview?.lines[filledIndex] : undefined;
            const cell = (name: keyof typeof COL) => `${i}:${COL[name]}`;
            return (
              <tr key={i} data-testid="sheet-row" onFocusCapture={() => onActivate(i)}>
                <td className={`${td} text-center text-muted-foreground`}>{i + 1}</td>
                <td className={td}>
                  <ItemCell
                    product={product} products={products} dataCell={cell("item")}
                    onPick={(p) => onEdit(i, { productId: p?.id ?? "", rateChoice: "bill", unitPrice: "" })}
                    onNext={() => focusCell(i, COL.quantity)} onFocusRow={() => onActivate(i)} onArrow={(d) => focusCell(i + d, COL.item)}
                  />
                </td>
                <td className={`${td} text-center`}>{pl?.hsnCode ?? ""}</td>
                <td className={td}>
                  <input data-cell={cell("cartons")} aria-label="Cartons" inputMode="decimal" disabled={!product} className="w-full bg-transparent px-1 py-1.5 text-right outline-none focus:bg-yellow-50 disabled:cursor-not-allowed" data-testid="sheet-cartons"
                    value={line?.cartons ?? ""} onChange={(e) => onEdit(i, { cartons: e.target.value })} onKeyDown={keys(i, COL.cartons)} onFocus={(e) => e.currentTarget.select()} />
                </td>
                <td className={td}>
                  <input data-cell={cell("perCarton")} aria-label="Quantity per carton" inputMode="decimal" disabled={!product} className="w-full bg-transparent px-1 py-1.5 text-right outline-none placeholder:text-neutral-400 focus:bg-yellow-50 disabled:cursor-not-allowed" data-testid="sheet-qty-per-carton"
                    placeholder={product && line ? formatQuantity(quantityPerCarton(line, product)) : ""}
                    value={line?.quantityPerCarton ?? ""} onChange={(e) => onEdit(i, { quantityPerCarton: e.target.value })} onKeyDown={keys(i, COL.perCarton)} onFocus={(e) => e.currentTarget.select()} />
                </td>
                <td className={td}>
                  <input data-cell={cell("quantity")} aria-label="Total quantity" disabled={!product} readOnly className="w-full bg-transparent px-1 py-1.5 text-right outline-none disabled:cursor-not-allowed"
                    value={line?.qty ?? ""} onKeyDown={keys(i, COL.quantity)} onFocus={(e) => e.currentTarget.select()} />
                </td>
                <td className={td}>
                  <select data-cell={cell("unit")} aria-label="Unit" disabled={!product} className="w-full bg-transparent px-0.5 py-1.5 outline-none focus:bg-yellow-50 disabled:cursor-not-allowed"
                    value={line?.unit ?? "piece"} onChange={(e) => { rememberUnit(e.target.value as QtyUnit); onEdit(i, { unit: e.target.value as QtyUnit }); }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); focusCell(i + 1, COL.item); } }}>
                    {QTY_UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                  </select>
                </td>
                <td className={td}>
                  {product && line ? <RateChoicePicker compact product={product} line={line} billTier={rateTier} cellName={cell("rate")} onKeyDown={keys(i, COL.rate)} onChange={(patch) => onEdit(i, patch)} /> : <input disabled aria-label="Rate" className="w-full bg-transparent px-1 py-1.5" />}
                </td>
                <td className={num} data-testid="sheet-cgst">{rowMoney[i] && !interState ? formatAmount(rowMoney[i]!.cgst) : ""}</td>
                <td className={num} data-testid="sheet-sgst">{rowMoney[i] && !interState ? formatAmount(rowMoney[i]!.sgst) : ""}</td>
                <td className={num} data-testid="sheet-igst">{rowMoney[i] && interState ? formatAmount(rowMoney[i]!.igst) : ""}</td>
                <td className={`${num} font-semibold`} data-testid="sheet-line-total">{rowMoney[i] ? formatAmount(rowMoney[i]!.ex) : ""}</td>
                <td className={`${td} text-center`}>
                  {line && (line.productId || line.qty) && (
                    <button type="button" aria-label={`Clear row ${i + 1}`} tabIndex={-1} className="text-neutral-400 hover:text-destructive" onClick={() => onClear(i)}>×</button>
                  )}
                </td>
              </tr>
            );
          })}

          <tr className="bg-neutral-50 font-bold">
            <td colSpan={3} className={`${td} px-2 py-1.5 text-right`}>TOTAL</td>
            <td className={num}></td>
            <td colSpan={4} className={td} />
            <td className={num}>{anyAmount && !interState ? formatAmount(sumOf((m) => m.cgst)) : ""}</td>
            <td className={num}>{anyAmount && !interState ? formatAmount(sumOf((m) => m.sgst)) : ""}</td>
            <td className={num}>{anyAmount && interState ? formatAmount(sumOf((m) => m.igst)) : ""}</td>
            <td className={num} data-testid="sheet-total-ex">{anyAmount ? formatAmount(sumOf((m) => m.ex)) : ""}</td>
            <td className={td} />
          </tr>

          {CHARGE_FIELDS.map((c) => {
            const money = chargeMoney.get(c.kind);
            const isCarton = c.kind === "CARTON";
            return (
              <tr key={c.kind}>
                <td colSpan={3} className={`${td} px-2 py-1 font-bold uppercase`}>{c.label}</td>
                {isCarton ? <>
                  <td className={`${td} text-right tabular-nums`} aria-label="Total cartons for charge">{formatQuantity(totalCartons)}</td>
                  <td className={`${td} text-right tabular-nums`}>₹15</td>
                  <td colSpan={3} className={td}></td>
                </> : <>
                  <td colSpan={2} className={`${td} px-2 text-right font-bold`}>AMOUNT</td>
                  <td colSpan={3} className={td}>
                    <input id={`charge-${c.kind}`} aria-label={c.label} inputMode="decimal" placeholder="0.00" className="w-full bg-transparent px-1 py-1.5 text-right outline-none focus:bg-yellow-50"
                      value={charges[c.kind]} onChange={(e) => onCharges({ ...charges, [c.kind]: e.target.value })} onFocus={(e) => e.currentTarget.select()} />
                  </td>
                </>}
                <td className={num}>{money && c.kind !== "CARTON" && !interState ? formatAmount(money.cgst) : ""}</td>
                <td className={num}>{money && c.kind !== "CARTON" && !interState ? formatAmount(money.sgst) : ""}</td>
                <td className={num}>{money && c.kind !== "CARTON" && interState ? formatAmount(money.igst) : ""}</td>
                <td className={`${num} font-semibold`}>{money ? formatAmount(money.ex) : ""}</td>
                <td className={td} />
              </tr>
            );
          })}

          {preview && !D(preview.roundOff).isZero() && (
            <tr>
              <td colSpan={11} className={`${td} px-2 py-1 text-right font-bold`}>ROUND OFF</td>
              <td className={num}>{formatAmount(preview.roundOff)}</td>
              <td className={td} />
            </tr>
          )}
          <tr className="bg-neutral-50">
            <td colSpan={3} className={`${td} px-2 py-2 font-bold`}>INVOICE VALUE (IN WORDS)</td>
            <td colSpan={6} className={`${td} px-2`}>{anyAmount ? amountInWords(grandTotal.toDecimalPlaces(0)) : ""}</td>
            <td colSpan={2} className={`${td} px-2 text-right font-bold`}>{preview ? "GRAND TOTAL (with GST)" : "TOTAL with GST (before round off)"}</td>
            <td className={`${num} text-base font-bold`} data-testid="sheet-grand-total">{anyAmount ? formatAmount(grandTotal) : ""}</td>
            <td className={td} />
          </tr>
        </tbody>
      </table>
      </div>
    </div>
    </div>
  );
}

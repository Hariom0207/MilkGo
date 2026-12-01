/**
 * TEST-ONLY: bulk dummy sales for the Daily Status page.
 *
 * Shown only when running `npm run dev`, or when VITE_TEST_TOOLS=true is set.
 * Saves through the normal POST /sales-orders, so balances update exactly like real sales.
 * "Remove test sales" deletes only the orders this tool created (ids kept in this browser).
 *
 * To remove before production: delete this file and the <TestSalesTool …/> line
 * (plus its import) in src/pages/DailyStatus.tsx. Nothing else depends on it.
 */
import { useMemo, useState } from 'react'
import { FlaskConical, Shuffle, X } from 'lucide-react'
import { api } from '../lib/api'
import { inr } from '../lib/money'

const testToolsEnabled = import.meta.env.DEV || import.meta.env.VITE_TEST_TOOLS === 'true'

type Product = { name: string; unit: string; rate: number }
type Row = { customerId: string; code: string; name: string; orderIds: string[] }
type Props = { date: string; products: Product[]; rows: Row[]; onDone: () => void | Promise<void> }

const storeKey = (date: string) => `milkgo-test-sales:${date}`
const readIds = (date: string): string[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(date)) || '[]')
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}
const writeIds = (date: string, ids: string[]) => {
  try {
    if (ids.length) localStorage.setItem(storeKey(date), JSON.stringify(ids))
    else localStorage.removeItem(storeKey(date))
  } catch { /* storage blocked */ }
}

const loose = (unit: string) => /^(kg|l|ltr|litre|liter)$/i.test(unit.trim())
const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)]

/** First product (usually milk) for most customers, others now and then. */
function randomQty(p: Product, index: number) {
  const chance = index === 0 ? 0.85 : index === 1 ? 0.4 : 0.2
  if (Math.random() > chance) return ''
  return String(loose(p.unit) ? pick([0.5, 1, 1, 1.5, 2, 2, 3, 5]) : pick([1, 1, 2, 2, 3, 4, 6]))
}

/** Run promises a few at a time so the API is not flooded. */
async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>, onStep: (done: number) => void) {
  const out: PromiseSettledResult<R>[] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.allSettled(items.slice(i, i + size).map(fn))))
    onStep(Math.min(items.length, i + size))
  }
  return out
}

export function TestSalesTool({ date, products, rows, onDone }: Props) {
  const [open, setOpen] = useState(false)
  const [onlyEmpty, setOnlyEmpty] = useState(true)
  const [status, setStatus] = useState<'Pending' | 'Delivered' | 'Mixed'>('Mixed')
  const [grid, setGrid] = useState<Record<string, Record<string, string>>>({})
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [message, setMessage] = useState('')
  const [testIds, setTestIds] = useState<string[]>([])

  const targets = useMemo(
    () => rows.filter((r) => r.customerId && (!onlyEmpty || !r.orderIds.length)),
    [rows, onlyEmpty],
  )

  const fillRandom = (list = targets) => {
    const next: Record<string, Record<string, string>> = {}
    for (const r of list) {
      next[r.customerId] = Object.fromEntries(products.map((p, i) => [p.name, randomQty(p, i)]))
      // Make sure every customer gets at least one item.
      if (products.length && !Object.values(next[r.customerId]).some(Boolean)) {
        next[r.customerId][products[0].name] = loose(products[0].unit) ? '1' : '2'
      }
    }
    setGrid(next)
  }

  const show = () => {
    setOpen(true)
    setMessage('')
    setProgress('')
    setTestIds(readIds(date))
    fillRandom()
  }

  const setCell = (cid: string, name: string, value: string) =>
    setGrid((g) => ({ ...g, [cid]: { ...g[cid], [name]: value } }))

  const orders = targets
    .map((r) => {
      const items = products
        .map((p) => {
          const quantity = Number(grid[r.customerId]?.[p.name]) || 0
          return { name: p.name, unit: p.unit, quantity, rate: p.rate, amount: Math.round(quantity * p.rate) }
        })
        .filter((i) => i.quantity > 0)
      return { row: r, items, total: items.reduce((s, i) => s + i.amount, 0) }
    })
    .filter((o) => o.items.length)
  const grandTotal = orders.reduce((s, o) => s + o.total, 0)

  const saveAll = async () => {
    if (!orders.length) return
    setBusy(true)
    setMessage('')
    const results = await inBatches(
      orders,
      5,
      (o) =>
        api.post<{ id: string }>('/sales-orders', {
          customerId: o.row.customerId,
          customerName: o.row.name,
          date,
          time: `0${6 + Math.floor(Math.random() * 3)}:${pick(['00', '15', '30', '45'])}`,
          items: o.items,
          total: o.total,
          status: status === 'Mixed' ? pick(['Pending', 'Delivered']) : status,
        }),
      (done) => setProgress(`Saving ${done} / ${orders.length}…`),
    )
    const ids = results.flatMap((r) => (r.status === 'fulfilled' && r.value?.id ? [r.value.id] : []))
    const failed = results.length - ids.length
    const all = [...readIds(date), ...ids]
    writeIds(date, all)
    setTestIds(all)
    setProgress('')
    setBusy(false)
    setMessage(`Saved ${ids.length} test sales${failed ? `, ${failed} failed` : ''}.`)
    await onDone()
    if (!failed) setOpen(false)
  }

  const removeAll = async () => {
    const ids = readIds(date)
    if (!ids.length) return
    if (!confirm(`Delete ${ids.length} test sales created by this tool on ${date}?`)) return
    setBusy(true)
    const results = await inBatches(
      ids,
      5,
      (id) => api.delete(`/sales-orders/${id}`).catch((err) => {
        // Already deleted by hand: treat as removed.
        if (String(err?.message ?? '').toLowerCase().includes('not found')) return null
        throw err
      }),
      (done) => setProgress(`Deleting ${done} / ${ids.length}…`),
    )
    const left = ids.filter((_, i) => results[i].status === 'rejected')
    writeIds(date, left)
    setTestIds(left)
    setProgress('')
    setBusy(false)
    setMessage(left.length ? `Removed ${ids.length - left.length}, ${left.length} could not be deleted.` : `Removed ${ids.length} test sales.`)
    await onDone()
  }

  if (!testToolsEnabled) return null

  return (
    <>
      <button
        type="button"
        onClick={show}
        className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-amber-400 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-100"
        title="Test only. Hidden in production builds."
      >
        <FlaskConical className="size-4" /> Test: bulk sales
      </button>

      {open && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4">
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col gap-4 rounded-xl bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-amber-700">Test tool · not for production</p>
                <h3 className="text-base font-bold text-milk-900">Bulk dummy sales for {date}</h3>
                <p className="mt-1 text-sm text-milk-500">Quantities are random. Change any cell, then save. Each sale is saved like a normal sale.</p>
              </div>
              <button type="button" aria-label="Close" disabled={busy} onClick={() => setOpen(false)} className="text-milk-500"><X className="size-4" /></button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex items-center gap-2">
                <input
                  id="test-only-empty"
                  type="checkbox"
                  checked={onlyEmpty}
                  onChange={(e) => setOnlyEmpty(e.target.checked)}
                />
                Only customers with no order today
              </label>
              <label className="flex items-center gap-2">
                Status
                <select id="test-status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="rounded-lg border border-milk-200 px-2 py-1">
                  <option value="Mixed">Mixed</option>
                  <option value="Pending">Pending</option>
                  <option value="Delivered">Delivered</option>
                </select>
              </label>
              <button type="button" onClick={() => fillRandom()} className="inline-flex items-center gap-1.5 rounded-lg border border-milk-200 px-3 py-1.5 font-semibold text-milk-700 hover:bg-milk-50">
                <Shuffle className="size-4" /> Randomize
              </button>
              <button type="button" onClick={() => setGrid({})} className="rounded-lg border border-milk-200 px-3 py-1.5 font-semibold text-milk-700 hover:bg-milk-50">Clear all</button>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-milk-100">
              <table className="w-full border-separate border-spacing-0 text-sm">
                <thead className="sticky top-0 z-10">
                  <tr className="text-xs font-semibold text-milk-500">
                    <th className="sticky left-0 z-20 border-b border-milk-200 bg-milk-50 px-3 py-2 text-left">Customer</th>
                    {products.map((p) => (
                      <th key={p.name} className="whitespace-nowrap border-b border-milk-200 bg-milk-50 px-2 py-2 text-center">
                        {p.name}<span className="block font-normal text-milk-400">{p.unit}</span>
                      </th>
                    ))}
                    <th className="border-b border-milk-200 bg-milk-50 px-3 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {targets.map((r) => {
                    const total = orders.find((o) => o.row.customerId === r.customerId)?.total ?? 0
                    return (
                      <tr key={r.customerId}>
                        <td className="sticky left-0 z-[5] whitespace-nowrap border-b border-milk-100 bg-white px-3 py-1.5">
                          <span className="mr-2 font-mono text-xs text-milk-400">{r.code}</span>{r.name}
                        </td>
                        {products.map((p) => (
                          <td key={p.name} className="border-b border-milk-100 px-1 py-1 text-center">
                            <input
                              id={`test-${r.customerId}-${p.name}`}
                              type="number"
                              min="0"
                              step="any"
                              inputMode="decimal"
                              value={grid[r.customerId]?.[p.name] ?? ''}
                              placeholder="0"
                              onChange={(e) => setCell(r.customerId, p.name, e.target.value)}
                              aria-label={`${r.name} ${p.name}`}
                              className="w-16 rounded border border-milk-200 px-1.5 py-1 text-center"
                            />
                          </td>
                        ))}
                        <td className="whitespace-nowrap border-b border-milk-100 px-3 py-1.5 text-right font-semibold tabular-nums">{total ? inr(total) : '–'}</td>
                      </tr>
                    )
                  })}
                  {!targets.length && (
                    <tr><td colSpan={products.length + 2} className="px-3 py-8 text-center text-milk-400">
                      {onlyEmpty ? 'Every customer already has an order today. Untick the box to add more.' : 'No customers yet.'}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm">
                <p className="font-semibold text-milk-900">{orders.length} sales · {inr(grandTotal)}</p>
                {(progress || message) && <p className="text-milk-500">{progress || message}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy || !testIds.length}
                  onClick={removeAll}
                  className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-danger hover:bg-red-50 disabled:opacity-50"
                >
                  Remove test sales ({testIds.length})
                </button>
                <button
                  type="button"
                  disabled={busy || !orders.length}
                  onClick={saveAll}
                  className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {busy ? 'Working…' : `Save ${orders.length} sales`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

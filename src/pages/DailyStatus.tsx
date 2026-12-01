import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Minus, Pencil, Plus, Trash2 } from 'lucide-react'
import { api } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { useCatalog } from '../data/products'
import { booksId, deduction, loadSheets, saveSheet, type DaySheet } from '../lib/dayStatus'
import { displayCustomerCode } from '../lib/customerCode'
import { inr } from '../lib/money'
import type { UserProfile } from '../lib/roles'
import { DateField } from '../components/DateField'
import { Modal } from '../components/Modal'
import { PageSkeleton, TableSkeleton } from '../components/Skeleton'
import { StatusSelect } from '../components/StatusSelect'
import { TestSalesTool } from '../dev/TestSalesTool' // TEST-ONLY: remove before production

type Item = { name: string; quantity: number; unit?: string; rate: number; amount?: number }
type Sale = {
  id: string
  date: string
  time?: string
  customerId?: string | null
  customerName?: string
  items?: Item[]
  total?: number
  status?: string
}
type Purchase = { id: string; date: string; items?: Item[]; total?: number }
type Customer = { id: string; name: string; code?: string; status?: string }

/** GET /daily-status?date= — one row per customer, one column per product. Money in paise. */
type SheetProduct = { name: string; unit: string; rate: number }
type SheetRow = {
  customerId: string
  code: string
  name: string
  qty: Record<string, number>
  amount: number
  status: 'Pending' | 'Delivered' | null
  orderIds: string[]
}
type DailySheet = {
  date: string
  products: SheetProduct[]
  rows: SheetRow[]
  totals: { qty: Record<string, number>; amount: number; orders: number; pending: number; customersWithoutOrder: number }
}

const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const nowTime = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
const shiftDate = (iso: string, days: number) => {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
const qtyText = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100))
const DELIVERY = ['Pending', 'Delivered'] as const
/** Loose units (kg, L) step by half; packs step by one. */
const stepFor = (unit: string) => (/^(kg|l|ltr|litre|liter)$/i.test(unit.trim()) ? 0.5 : 1)

function tally(orders: { items?: Item[] }[]) {
  const map = new Map<string, { qty: number; value: number; unit: string }>()
  for (const order of orders) {
    for (const item of order.items ?? []) {
      const qty = Number(item.quantity) || 0
      const cur = map.get(item.name) ?? { qty: 0, value: 0, unit: item.unit || '' }
      cur.qty += qty
      cur.value += qty * (Number(item.rate) || 0)
      if (item.unit) cur.unit = item.unit
      map.set(item.name, cur)
    }
  }
  return map
}

/** Map Paid (older sales) onto the delivery chip without losing the stored value until changed. */
const deliveryValue = (status?: string) => (status === 'Delivered' ? 'Delivered' : 'Pending')

const saleAmount = (sale: Sale) =>
  sale.total ?? (sale.items ?? []).reduce((sum, i) => sum + (i.amount ?? Math.round(Number(i.quantity) * Number(i.rate))), 0)

export function DailyStatus() {
  const { profile } = useAuth()
  const { products: catalog } = useCatalog()
  const [date, setDate] = useState(todayIso())
  const [sheet, setSheet] = useState<DailySheet | null>(null)
  const [sheetLoading, setSheetLoading] = useState(true)
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [staff, setStaff] = useState<UserProfile[]>([])
  const [staffId, setStaffId] = useState('')
  const [sheets, setSheets] = useState<DaySheet[]>([])
  const [shared, setShared] = useState(true)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')

  // Existing sale: details / edit / delete
  const [selected, setSelected] = useState<Sale | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<{ date: string; time: string; status: string; items: { name: string; quantity: string; unit: string; rate: number }[] } | null>(null)
  const [busy, setBusy] = useState(false)

  // New sale: pick customer, then every product as a row
  const [entry, setEntry] = useState<{ customer: Customer | null; query: string; qty: Record<string, string>; status: string; orders: Sale[] } | null>(null)

  useEffect(() => {
    if (!profile) return
    const vendorId = booksId(profile)
    const staffPath = profile.role === 'admin' ? '/admin/users' : '/team/staff'
    Promise.all([
      api.get<Purchase[]>('/purchases').catch(() => []),
      api.get<Customer[]>('/customers').catch(() => []),
      profile.role === 'staff' ? Promise.resolve([profile]) : api.get<UserProfile[]>(staffPath).catch(() => []),
      loadSheets(vendorId),
    ]).then(([purchaseRows, customerRows, people, stored]) => {
      setPurchases(purchaseRows)
      setCustomers(customerRows)
      const distributors = people.filter((p) => p.role === 'staff' || profile.role === 'staff')
      setStaff(distributors)
      setStaffId(profile.role === 'staff' ? profile.id : distributors[0]?.id ?? '')
      setSheets(stored.sheets)
      setShared(stored.shared)
    }).finally(() => setLoading(false))
  }, [profile])

  const loadSheet = useCallback(async (day: string) => {
    setSheetLoading(true)
    try {
      setSheet(await api.get<DailySheet>(`/daily-status?date=${day}`))
      setError('')
    } catch (err) {
      setSheet(null)
      setError(err instanceof Error ? err.message : 'Could not load daily status')
    } finally {
      setSheetLoading(false)
    }
  }, [])

  useEffect(() => {
    if (profile) loadSheet(date)
  }, [profile, date, loadSheet])

  const byId = useMemo(() => Object.fromEntries(customers.map((c) => [c.id, c])), [customers])
  const productCols = useMemo<SheetProduct[]>(() => sheet?.products ?? [], [sheet])
  const productInfo = (name: string) => productCols.find((p) => p.name === name)

  const dayPurchases = useMemo(() => purchases.filter((p) => p.date === date), [purchases, date])
  const bought = useMemo(() => tally(dayPurchases), [dayPurchases])
  const sold = useMemo(() => {
    const map = new Map<string, { qty: number; value: number; unit: string }>()
    for (const p of productCols) {
      const qty = sheet?.totals.qty[p.name] ?? 0
      if (qty) map.set(p.name, { qty, value: qty * p.rate, unit: p.unit })
    }
    return map
  }, [sheet, productCols])

  // Purchased products missing from the sheet's columns still need a column for the missing-stock rows.
  const columns = useMemo(() => {
    const extra = [...bought.keys()].filter((n) => !productCols.some((p) => p.name === n))
    return [...productCols, ...extra.map((name) => ({ name, unit: bought.get(name)?.unit || '', rate: 0 }))]
  }, [productCols, bought])

  const productRate = (name: string) => {
    const purchase = bought.get(name)
    if (purchase && purchase.qty) return Math.round(purchase.value / purchase.qty)
    const sale = sold.get(name)
    if (sale && sale.qty) return Math.round(sale.value / sale.qty)
    return productInfo(name)?.rate ?? Math.round((catalog.find((p) => p.name === name)?.rate ?? 0) * 100)
  }

  /** Missing = purchase − sales (charged to distributor when purchase is short after sales). */
  const gapRows = columns.map(({ name, unit }) => {
    const purchased = bought.get(name)?.qty ?? 0
    const soldQty = sold.get(name)?.qty ?? 0
    const missing = Math.max(0, purchased - soldQty)
    const rate = productRate(name)
    return { name, unit, purchased, soldQty, missing, rate, amount: Math.round(missing * rate) }
  })
  const missingLines = gapRows.filter((r) => r.missing > 0).map((r) => ({ name: r.name, unit: r.unit, missing: r.missing, rate: r.rate }))
  const month = date.slice(0, 7)
  const staffName = staff.find((s) => s.id === staffId)?.name || 'Distributor'
  const monthCut = deduction(sheets.filter((s) => s.staffId === staffId && s.date.startsWith(month)).flatMap((s) => s.lines))
  const dayPurchaseAmount = dayPurchases.reduce(
    (sum, p) => sum + (p.total ?? (p.items ?? []).reduce((s, i) => s + (i.amount ?? Math.round(Number(i.quantity) * Number(i.rate))), 0)),
    0,
  )
  const missingAmount = missingLines.reduce((sum, line) => sum + Math.round(line.missing * line.rate), 0)

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const all = sheet?.rows ?? []
    return q ? all.filter((r) => `${r.name} ${r.code}`.toLowerCase().includes(q)) : all
  }, [sheet, search])

  const rowCode = (row: SheetRow) => {
    const c = byId[row.customerId]
    return c ? displayCustomerCode(c) : row.code || '—'
  }

  const selectedName = (sale: Sale) => (sale.customerId && byId[sale.customerId]?.name) || sale.customerName || 'Customer'
  const selectedCode = (sale: Sale) => (sale.customerId && byId[sale.customerId] ? displayCustomerCode(byId[sale.customerId]) : '—')

  // ---------- New sale (customer → product rows) ----------

  const openEntry = async (row?: SheetRow) => {
    setError('')
    if (!row) {
      setEntry({ customer: null, query: '', qty: {}, status: 'Pending', orders: [] })
      return
    }
    const customer = byId[row.customerId] ?? { id: row.customerId, name: row.name, code: row.code }
    setEntry({ customer, query: '', qty: {}, status: 'Pending', orders: [] })
    if (row.orderIds.length) {
      const orders = await Promise.all(row.orderIds.map((id) => api.get<Sale>(`/sales-orders/${id}`).catch(() => null)))
      setEntry((cur) => (cur && cur.customer?.id === customer.id ? { ...cur, orders: orders.filter((o): o is Sale => !!o) } : cur))
    }
  }

  const pickCustomer = (c: Customer) => {
    const row = sheet?.rows.find((r) => r.customerId === c.id)
    if (row) openEntry(row)
    else setEntry({ customer: c, query: '', qty: {}, status: 'Pending', orders: [] })
  }

  const setEntryQty = (name: string, value: string) =>
    setEntry((cur) => (cur ? { ...cur, qty: { ...cur.qty, [name]: value } } : cur))

  const bump = (p: SheetProduct, dir: 1 | -1) => {
    const cur = Number(entry?.qty[p.name]) || 0
    const next = Math.max(0, Math.round((cur + dir * stepFor(p.unit)) * 100) / 100)
    setEntryQty(p.name, next ? String(next) : '')
  }

  const entryItems = entry
    ? productCols
        .map((p) => {
          const quantity = Number(entry.qty[p.name]) || 0
          return { name: p.name, unit: p.unit, quantity, rate: p.rate, amount: Math.round(quantity * p.rate) }
        })
        .filter((i) => i.quantity > 0)
    : []
  const entryTotal = entryItems.reduce((s, i) => s + i.amount, 0)

  const saveEntry = async () => {
    if (!entry?.customer) return
    if (!entryItems.length) {
      setError('Enter a quantity for at least one product.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.post('/sales-orders', {
        customerId: entry.customer.id,
        customerName: entry.customer.name,
        date,
        time: date === todayIso() ? nowTime() : '09:00',
        items: entryItems,
        total: entryTotal,
        status: entry.status,
      })
      setEntry(null)
      await loadSheet(date)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save sale')
    } finally {
      setBusy(false)
    }
  }

  const entryMatches = useMemo(() => {
    if (!entry || entry.customer) return []
    const q = entry.query.trim().toLowerCase()
    return customers
      .filter((c) => c.status !== 'pending')
      .filter((c) => !q || `${c.name} ${c.code ?? ''}`.toLowerCase().includes(q))
      .slice(0, 50)
  }, [entry, customers])

  // ---------- Existing sale ----------

  const openSale = (sale: Sale) => {
    setEntry(null)
    setSelected(sale)
    setEditing(false)
    setDraft(null)
    setError('')
  }

  const startEdit = () => {
    if (!selected) return
    setDraft({
      date: selected.date,
      time: selected.time || '00:00',
      status: deliveryValue(selected.status),
      items: (selected.items ?? []).map((it) => ({
        name: it.name,
        quantity: String(it.quantity),
        unit: it.unit || '',
        rate: Number(it.rate) || 0,
      })),
    })
    setEditing(true)
  }

  const setStatus = async (sale: Sale, status: string) => {
    if (deliveryValue(sale.status) === status && (sale.status === 'Pending' || sale.status === 'Delivered')) return
    try {
      await api.patch(`/sales-orders/${sale.id}`, { status })
      setSelected((cur) => (cur && cur.id === sale.id ? { ...cur, status } : cur))
      setError('')
      await loadSheet(date)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update status')
    }
  }

  /** Row status chip: applies to every order that customer has on this date. */
  const setRowStatus = async (row: SheetRow, status: string) => {
    try {
      await Promise.all(row.orderIds.map((id) => api.patch(`/sales-orders/${id}`, { status })))
      setError('')
      await loadSheet(date)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update status')
    }
  }

  const saveSale = async () => {
    if (!selected || !draft) return
    if (!draft.items.length || draft.items.some((i) => !(Number(i.quantity) > 0))) {
      setError('Add at least one product with a quantity.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const items = draft.items.map((i) => {
        const quantity = Number(i.quantity) || 0
        const rate = Number(i.rate) || 0
        return { name: i.name, unit: i.unit, quantity, rate, amount: Math.round(quantity * rate) }
      })
      const total = items.reduce((sum, i) => sum + i.amount, 0)
      const payload = { date: draft.date, time: draft.time, status: draft.status, items, total }
      await api.patch(`/sales-orders/${selected.id}`, payload)
      setSelected({ ...selected, ...payload })
      setEditing(false)
      setDraft(null)
      await loadSheet(date)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update sale')
    } finally {
      setBusy(false)
    }
  }

  const deleteSale = async () => {
    if (!selected) return
    if (!confirm(`Delete sale for ${selectedName(selected)} on ${selected.date}?`)) return
    setBusy(true)
    setError('')
    try {
      await api.delete(`/sales-orders/${selected.id}`)
      setSelected(null)
      setEditing(false)
      setDraft(null)
      await loadSheet(date)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete sale')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!profile || !staffId) { setNote('Select a distributor / staff before assigning missing stock.'); return }
    const daySheet: DaySheet = {
      date,
      staffId,
      staffName,
      returned: Object.fromEntries(gapRows.map((r) => [r.name, 0])),
      lines: missingLines,
    }
    const stored = await saveSheet(booksId(profile), daySheet)
    setSheets(stored.sheets)
    setShared(stored.shared)
    setNote(missingLines.length
      ? `Missing ${inr(missingAmount)} assigned to ${staffName} for ${date}.${stored.shared ? '' : ' Stored on this browser until the server accepts daily returns.'}`
      : `No missing stock for ${date}. Nothing assigned to ${staffName}.`)
  }

  if (loading || !profile) return <PageSkeleton />

  const totals = sheet?.totals
  const cellUnit = (name: string) => productInfo(name)?.unit || bought.get(name)?.unit || ''

  return (
    <div className="flex min-h-full flex-col">
      <header className="flex min-h-[72px] flex-wrap items-center justify-between gap-3 border-b border-milk-200 bg-white px-4 py-3 md:px-8">
        <h1 className="text-2xl font-bold text-milk-900">Daily Status</h1>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-label="Previous day" onClick={() => setDate(shiftDate(date, -1))} className="rounded-lg border border-milk-200 p-2 text-milk-700 hover:bg-milk-50">
            <ChevronLeft className="size-4" />
          </button>
          <DateField value={date} onChange={(v) => setDate(v || todayIso())} className="w-[180px]" />
          <button type="button" aria-label="Next day" onClick={() => setDate(shiftDate(date, 1))} className="rounded-lg border border-milk-200 p-2 text-milk-700 hover:bg-milk-50">
            <ChevronRight className="size-4" />
          </button>
          {date !== todayIso() && (
            <button type="button" onClick={() => setDate(todayIso())} className="rounded-lg border border-milk-200 px-3 py-2 text-sm font-semibold text-milk-700 hover:bg-milk-50">Today</button>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-6 p-4 md:p-8">
        <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[
            ['Sales amount', inr(totals?.amount ?? 0)],
            ['Orders', String(totals?.orders ?? 0)],
            ['Pending delivery', String(totals?.pending ?? 0)],
            ['Customers with no order', String(totals?.customersWithoutOrder ?? 0)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl border border-milk-200 bg-white p-4">
              <p className="text-sm text-milk-500">{label}</p>
              <p className="text-xl font-bold text-milk-900">{value}</p>
            </div>
          ))}
        </section>

        {error && !entry && !selected && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-600">{error}</div>}

        <section className="rounded-xl border border-milk-200 bg-white p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-milk-900">Customer register</h2>
              <p className="mt-1 text-sm text-milk-500">Quantity each customer took on {date}. Click a customer to add or change their order.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="daily-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search customer"
                className="w-44 rounded-lg border border-milk-200 px-3 py-2 text-sm"
              />
              <TestSalesTool date={date} products={productCols} rows={sheet?.rows ?? []} onDone={() => loadSheet(date)} />{/* TEST-ONLY */}
              <button type="button" onClick={() => openEntry()} className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-mid px-4 py-2 text-sm font-semibold text-white">
                <Plus className="size-4" /> Add sale
              </button>
            </div>
          </div>
          {sheetLoading && !sheet ? <TableSkeleton rows={6} /> : (
            <div className="max-h-[70vh] overflow-auto rounded-lg border border-milk-100">
              <table className="w-full border-separate border-spacing-0 text-left text-sm">
                <thead className="sticky top-0 z-20">
                  <tr className="text-xs font-semibold text-milk-500">
                    <th className="sticky left-0 z-30 whitespace-nowrap border-b border-milk-200 bg-milk-50 px-3 py-2">Customer</th>
                    {columns.map((p) => (
                      <th key={p.name} className="whitespace-nowrap border-b border-milk-200 bg-milk-50 px-3 py-2 text-center">
                        {p.name}
                        <span className="block font-normal text-milk-400">{p.unit}{p.rate ? ` · ${inr(p.rate)}` : ''}</span>
                      </th>
                    ))}
                    <th className="whitespace-nowrap border-b border-milk-200 bg-milk-50 px-3 py-2 text-right">Amount</th>
                    <th className="whitespace-nowrap border-b border-milk-200 bg-milk-50 px-3 py-2 text-center">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.customerId || row.name}
                      onClick={() => openEntry(row)}
                      className="group cursor-pointer"
                    >
                      <td className="sticky left-0 z-10 whitespace-nowrap border-b border-milk-100 bg-white px-3 py-2.5 group-hover:bg-cyan-soft">
                        <span className="mr-2 font-mono text-xs text-milk-400">{rowCode(row)}</span>
                        <span className="font-medium text-milk-900">{row.name}</span>
                      </td>
                      {columns.map((p) => {
                        const q = row.qty[p.name]
                        return (
                          <td key={p.name} className={`whitespace-nowrap border-b border-milk-100 px-3 py-2.5 text-center tabular-nums group-hover:bg-cyan-soft ${q ? 'text-milk-900' : 'text-milk-300'}`}>
                            {q ? qtyText(q) : '–'}
                          </td>
                        )
                      })}
                      <td className={`whitespace-nowrap border-b border-milk-100 px-3 py-2.5 text-right font-semibold tabular-nums group-hover:bg-cyan-soft ${row.amount ? 'text-milk-900' : 'text-milk-300'}`}>
                        {row.amount ? inr(row.amount) : '–'}
                      </td>
                      <td className="whitespace-nowrap border-b border-milk-100 px-3 py-2.5 text-center group-hover:bg-cyan-soft" onClick={(e) => row.status && e.stopPropagation()}>
                        {row.status ? (
                          <StatusSelect value={row.status} options={DELIVERY} onChange={(s) => setRowStatus(row, s)} />
                        ) : (
                          <span className="text-xs text-milk-400">No order</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!rows.length && (
                    <tr>
                      <td colSpan={3 + columns.length} className="px-3 py-8 text-center text-milk-400">
                        {search ? 'No customer matches that search.' : 'No customers yet. Add customers, then they appear here.'}
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot className="sticky bottom-0 z-20">
                  <tr className="text-sm font-bold text-milk-900">
                    <td className="sticky left-0 z-30 whitespace-nowrap border-t-2 border-milk-200 bg-milk-50 px-3 py-3">Total sold</td>
                    {columns.map((p) => {
                      const q = totals?.qty[p.name] ?? 0
                      return (
                        <td key={p.name} className="whitespace-nowrap border-t-2 border-milk-200 bg-milk-50 px-3 py-3 text-center tabular-nums">
                          {q ? `${qtyText(q)} ${cellUnit(p.name)}`.trim() : '—'}
                        </td>
                      )
                    })}
                    <td className="whitespace-nowrap border-t-2 border-milk-200 bg-milk-50 px-3 py-3 text-right text-cyan-deep tabular-nums">{inr(totals?.amount ?? 0)}</td>
                    <td className="border-t-2 border-milk-200 bg-milk-50 px-3 py-3" />
                  </tr>
                  {!!dayPurchases.length && (
                    <>
                      <tr className="text-sm font-semibold text-milk-900">
                        <td className="sticky left-0 z-30 whitespace-nowrap bg-white px-3 py-3">Purchase</td>
                        {columns.map((p) => {
                          const tot = bought.get(p.name)
                          return (
                            <td key={p.name} className="whitespace-nowrap bg-white px-3 py-3 text-center tabular-nums">
                              {tot?.qty ? `${qtyText(tot.qty)} ${tot.unit || cellUnit(p.name)}`.trim() : '—'}
                            </td>
                          )
                        })}
                        <td className="whitespace-nowrap bg-white px-3 py-3 text-right tabular-nums">{inr(dayPurchaseAmount)}</td>
                        <td className="bg-white px-3 py-3" />
                      </tr>
                      <tr className="text-sm font-bold text-milk-900">
                        <td className="sticky left-0 z-30 whitespace-nowrap bg-red-50 px-3 py-3">Missing (purchase − sales)</td>
                        {gapRows.map((row) => (
                          <td key={row.name} className={`whitespace-nowrap bg-red-50 px-3 py-3 text-center tabular-nums ${row.missing ? 'text-danger' : 'text-milk-400'}`}>
                            {row.missing ? `${qtyText(row.missing)} ${row.unit}`.trim() : '—'}
                          </td>
                        ))}
                        <td className={`whitespace-nowrap bg-red-50 px-3 py-3 text-right tabular-nums ${missingAmount ? 'text-danger' : 'text-milk-400'}`}>{inr(missingAmount)}</td>
                        <td className="bg-red-50 px-3 py-3" />
                      </tr>
                    </>
                  )}
                </tfoot>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-milk-200 bg-white p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-milk-900">Assign missing to distributor / staff</h2>
              <p className="mt-1 text-sm text-milk-500">Missing = purchase − sales for {date}. Amount uses the purchase rate.</p>
            </div>
            {profile.role === 'staff' ? (
              <p className="text-sm font-semibold text-milk-700">{profile.name}</p>
            ) : (
              <label className="flex items-center gap-2 text-sm text-milk-500">
                Distributor
                <select value={staffId} onChange={(e) => setStaffId(e.target.value)} className="rounded-lg border border-milk-200 px-3 py-2 text-sm text-milk-900">
                  {!staff.length && <option value="">No staff yet</option>}
                  {staff.map((s) => <option key={s.id} value={s.id}>{s.name || s.email}</option>)}
                </select>
              </label>
            )}
          </div>
          {!missingLines.length ? (
            <p className="text-sm text-success">No missing stock for this day.</p>
          ) : (
            <table className="mb-4 w-full text-left text-sm">
              <thead>
                <tr className="border-b border-milk-200 text-xs font-semibold text-milk-500">
                  <th className="px-3 py-2">Staff</th>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2 text-right">Missing qty</th>
                  <th className="px-3 py-2 text-right">Rate</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {missingLines.map((line) => (
                  <tr key={line.name} className="border-b border-milk-100">
                    <td className="px-3 py-3 font-medium text-milk-900">{staffName}</td>
                    <td className="px-3 py-3">{line.name}</td>
                    <td className="px-3 py-3 text-right">{qtyText(line.missing)} {line.unit}</td>
                    <td className="px-3 py-3 text-right">{inr(line.rate)}</td>
                    <td className="px-3 py-3 text-right font-semibold text-danger">{inr(Math.round(line.missing * line.rate))}</td>
                  </tr>
                ))}
                <tr className="font-bold">
                  <td className="px-3 py-3" colSpan={4}>Total deduct from {staffName}</td>
                  <td className="px-3 py-3 text-right text-danger">{inr(missingAmount)}</td>
                </tr>
              </tbody>
            </table>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-milk-500">
              {staffName} this month: {inr(monthCut)} short.
              {profile.role !== 'staff' && <> Full sheet on <Link to="/distributors" className="font-semibold text-cyan-mid">Distributors</Link>.</>}
            </p>
            <button type="button" onClick={save} disabled={!staffId} className="rounded-lg bg-cyan-mid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {missingLines.length ? 'Assign missing to staff' : 'Save day sheet'}
            </button>
          </div>
          {note && <p className="mt-3 text-sm text-milk-700">{note}</p>}
          {!shared && <p className="mt-2 text-xs text-milk-400">Sheets are stored on this browser until the daily-returns API is available.</p>}
        </section>
      </div>

      {entry && (
        <Modal title={entry.customer ? `Sale · ${entry.customer.name}` : 'Add sale · choose customer'} onClose={() => { if (!busy) { setEntry(null); setError('') } }}>
          {!entry.customer ? (
            <>
              <input
                id="entry-customer-search"
                autoFocus
                value={entry.query}
                onChange={(e) => setEntry({ ...entry, query: e.target.value })}
                placeholder="Search customer by name or ID"
                className="w-full rounded-lg border border-milk-200 px-3 py-2 text-sm"
              />
              <div className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
                {entryMatches.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => pickCustomer(c)}
                    className="flex items-center justify-between rounded-lg border border-milk-200 px-3 py-2 text-left text-sm hover:border-cyan-mid hover:bg-cyan-soft"
                  >
                    <span className="font-medium text-milk-900">{c.name}</span>
                    <span className="font-mono text-xs text-milk-500">{displayCustomerCode(c)}</span>
                  </button>
                ))}
                {!entryMatches.length && <p className="py-6 text-center text-sm text-milk-400">No customer found. Add them on the Customers page first.</p>}
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-milk-500">
                <span className="font-mono text-xs">{displayCustomerCode(entry.customer)}</span> · {date}
                <button type="button" onClick={() => setEntry({ ...entry, customer: null, orders: [], qty: {} })} className="ml-3 font-semibold text-cyan-mid hover:underline">Change customer</button>
              </p>

              {!!entry.orders.length && (
                <div className="rounded-lg border border-milk-200 bg-milk-50 p-3 text-sm">
                  <p className="mb-2 text-xs font-semibold uppercase text-milk-500">Orders already on this date</p>
                  <div className="flex flex-col gap-1">
                    {entry.orders.map((o) => (
                      <button key={o.id} type="button" onClick={() => openSale(o)} className="flex items-center justify-between gap-3 rounded-md bg-white px-3 py-2 text-left hover:bg-cyan-soft">
                        <span className="text-milk-500">{o.time || '—'}</span>
                        <span className="min-w-0 flex-1 truncate text-milk-900">{(o.items ?? []).map((i) => `${i.name} ${qtyText(Number(i.quantity) || 0)}`).join(', ')}</span>
                        <span className="font-semibold">{inr(saleAmount(o))}</span>
                        <Pencil className="size-3.5 text-milk-400" />
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-milk-500">Click an order to edit it, or enter quantities below to add another one.</p>
                </div>
              )}

              <div className="overflow-y-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-milk-200 text-xs text-milk-500">
                      <th className="px-2 py-2 font-semibold">Product</th>
                      <th className="px-2 py-2 text-center font-semibold">Qty</th>
                      <th className="px-2 py-2 text-right font-semibold">Rate</th>
                      <th className="px-2 py-2 text-right font-semibold">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productCols.map((p) => {
                      const q = Number(entry.qty[p.name]) || 0
                      return (
                        <tr key={p.name} className="border-b border-milk-100">
                          <td className="px-2 py-2 font-medium text-milk-900">{p.name} <span className="text-xs font-normal text-milk-400">{p.unit}</span></td>
                          <td className="px-2 py-2">
                            <div className="flex items-center justify-center gap-1">
                              <button type="button" aria-label={`Less ${p.name}`} onClick={() => bump(p, -1)} className="rounded-md border border-milk-200 p-1.5 hover:bg-milk-50"><Minus className="size-3.5" /></button>
                              <input
                                id={`entry-qty-${p.name}`}
                                type="number"
                                min="0"
                                step="any"
                                inputMode="decimal"
                                value={entry.qty[p.name] ?? ''}
                                placeholder="0"
                                onChange={(e) => setEntryQty(p.name, e.target.value)}
                                aria-label={`${p.name} quantity`}
                                className="w-16 rounded-md border border-milk-200 px-2 py-1 text-center"
                              />
                              <button type="button" aria-label={`More ${p.name}`} onClick={() => bump(p, 1)} className="rounded-md border border-milk-200 p-1.5 hover:bg-milk-50"><Plus className="size-3.5" /></button>
                            </div>
                          </td>
                          <td className="px-2 py-2 text-right text-milk-500">{inr(p.rate)}</td>
                          <td className={`px-2 py-2 text-right font-semibold ${q ? 'text-milk-900' : 'text-milk-300'}`}>{q ? inr(Math.round(q * p.rate)) : '–'}</td>
                        </tr>
                      )
                    })}
                    {!productCols.length && (
                      <tr><td colSpan={4} className="px-2 py-6 text-center text-milk-400">No products yet. Add products first.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              {error && <p className="text-sm text-danger">{error}</p>}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <p className="text-lg font-bold text-cyan-deep">{inr(entryTotal)}</p>
                  <StatusSelect value={entry.status} options={DELIVERY} onChange={(s) => setEntry({ ...entry, status: s })} />
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => { setEntry(null); setError('') }} className="rounded-lg border border-milk-200 px-4 py-2 text-sm font-semibold text-milk-700">Cancel</button>
                  <button type="button" disabled={busy || !entryItems.length} onClick={saveEntry} className="rounded-lg bg-cyan-mid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    {busy ? 'Saving…' : 'Save sale'}
                  </button>
                </div>
              </div>
            </>
          )}
        </Modal>
      )}

      {selected && (
        <Modal title={editing ? 'Edit sale' : 'Sale details'} onClose={() => { if (!busy) { setSelected(null); setEditing(false); setDraft(null); setError('') } }}>
          {!editing ? (
            <>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><p className="text-xs text-milk-500">Customer ID</p><p className="font-mono font-semibold">{selectedCode(selected)}</p></div>
                <div><p className="text-xs text-milk-500">Name</p><p className="font-semibold">{selectedName(selected)}</p></div>
                <div><p className="text-xs text-milk-500">Date</p><p>{selected.date}</p></div>
                <div><p className="text-xs text-milk-500">Time</p><p>{selected.time || '—'}</p></div>
                <div>
                  <p className="mb-1 text-xs text-milk-500">Status</p>
                  <StatusSelect value={deliveryValue(selected.status)} options={DELIVERY} onChange={(s) => setStatus(selected, s)} />
                </div>
                <div><p className="text-xs text-milk-500">Total</p><p className="font-semibold text-cyan-deep">{inr(saleAmount(selected))}</p></div>
              </div>
              <div className="overflow-y-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr className="border-b border-milk-200 text-xs text-milk-500">{['Product', 'Qty', 'Rate', 'Amount'].map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}</tr></thead>
                  <tbody>
                    {(selected.items ?? []).map((it) => (
                      <tr key={it.name} className="border-b border-milk-100">
                        <td className="px-2 py-2 font-medium">{it.name}</td>
                        <td className="px-2 py-2">{qtyText(Number(it.quantity) || 0)} {it.unit || ''}</td>
                        <td className="px-2 py-2">{inr(it.rate)}</td>
                        <td className="px-2 py-2 font-semibold">{inr(it.amount ?? Math.round(it.quantity * it.rate))}</td>
                      </tr>
                    ))}
                    {!(selected.items ?? []).length && <tr><td colSpan={4} className="px-2 py-4 text-center text-milk-400">No items</td></tr>}
                  </tbody>
                </table>
              </div>
              {error && <p className="text-sm text-danger">{error}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" disabled={busy} onClick={deleteSale} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-4 py-2 text-sm font-semibold text-danger hover:bg-red-50 disabled:opacity-60">
                  <Trash2 className="size-4" /> Delete
                </button>
                <button type="button" onClick={startEdit} className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-mid px-4 py-2 text-sm font-semibold text-white">
                  <Pencil className="size-4" /> Edit
                </button>
              </div>
            </>
          ) : draft && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-xs font-semibold uppercase text-milk-500">Date</span>
                  <DateField value={draft.date} onChange={(v) => setDraft({ ...draft, date: v })} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-xs font-semibold uppercase text-milk-500">Time</span>
                  <input type="time" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} className="rounded-lg border border-milk-200 px-3 py-2" />
                </label>
                <div className="flex flex-col gap-1 text-sm">
                  <span className="text-xs font-semibold uppercase text-milk-500">Status</span>
                  <StatusSelect value={draft.status} options={DELIVERY} onChange={(s) => setDraft({ ...draft, status: s })} />
                </div>
                <div className="text-sm">
                  <p className="text-xs font-semibold uppercase text-milk-500">Customer</p>
                  <p className="mt-2 font-semibold">{selectedName(selected)} <span className="font-mono text-xs text-milk-500">{selectedCode(selected)}</span></p>
                </div>
              </div>
              <div className="flex flex-col gap-2 overflow-y-auto">
                {draft.items.map((it, idx) => (
                  <div key={it.name} className="flex items-center gap-2 rounded-lg border border-milk-200 p-2 text-sm">
                    <span className="min-w-0 flex-1 font-medium">{it.name}</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={it.quantity}
                      onChange={(e) => setDraft({
                        ...draft,
                        items: draft.items.map((row, i) => i === idx ? { ...row, quantity: e.target.value } : row),
                      })}
                      className="w-24 rounded-md border border-milk-200 px-2 py-1 text-right"
                      aria-label={`${it.name} quantity`}
                    />
                    <span className="w-14 text-xs text-milk-500">{it.unit}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${it.name}`}
                      onClick={() => setDraft({ ...draft, items: draft.items.filter((_, i) => i !== idx) })}
                      className="rounded-md p-1.5 text-milk-400 hover:bg-red-50 hover:text-danger"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                ))}
                <label className="flex items-center gap-2 text-sm">
                  <span className="text-milk-500">Add product</span>
                  <select
                    className="rounded-lg border border-milk-200 px-3 py-2"
                    value=""
                    onChange={(e) => {
                      const name = e.target.value
                      if (!name || draft.items.some((i) => i.name === name)) return
                      const p = productInfo(name)
                      setDraft({
                        ...draft,
                        items: [...draft.items, { name, quantity: '1', unit: p?.unit || '', rate: p?.rate ?? 0 }],
                      })
                    }}
                  >
                    <option value="">Select…</option>
                    {productCols.filter((p) => !draft.items.some((i) => i.name === p.name)).map((p) => (
                      <option key={p.name} value={p.name}>{p.name}</option>
                    ))}
                  </select>
                </label>
              </div>
              {error && <p className="text-sm text-danger">{error}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" disabled={busy} onClick={() => { setEditing(false); setDraft(null); setError('') }} className="rounded-lg border border-milk-200 px-4 py-2 text-sm font-semibold text-milk-700">Cancel</button>
                <button type="button" disabled={busy} onClick={saveSale} className="rounded-lg bg-cyan-mid px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
                  {busy ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  )
}

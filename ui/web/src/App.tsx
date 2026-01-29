import React, { useEffect, useRef, useState } from 'react'
import type { LogDTO, LogsQueryResponse, TopicsResponse } from './types'
import { formatTimestamp, getLocalTimezoneShort, toDatetimeLocalValue } from './utils/time'
import './App.css'

type StatusState =
  | { kind: 'disconnected' }
  | { kind: 'connecting' }
  | { kind: 'connected' }
  | { kind: 'error'; message: string }

type Mode = 'live' | 'history'
type HistoryDirection = 'older' | 'newer'

type LogColumnId = 'timestamp' | 'level' | 'topic' | 'service' | 'type' | 'summary'

const LOG_COLUMNS: Array<{
  id: LogColumnId
  label: string
  minWidth: number
  defaultWidth: number
}> = [
  { id: 'timestamp', label: 'Time', minWidth: 48, defaultWidth: 200 },
  { id: 'level', label: 'Level', minWidth: 36, defaultWidth: 80 },
  { id: 'topic', label: 'Topic', minWidth: 48, defaultWidth: 120 },
  { id: 'service', label: 'Service', minWidth: 48, defaultWidth: 140 },
  { id: 'type', label: 'Type', minWidth: 48, defaultWidth: 140 },
  { id: 'summary', label: 'Summary', minWidth: 64, defaultWidth: 280 },
]

function getLogColumnValue(log: LogDTO, colId: LogColumnId): React.ReactNode {
  switch (colId) {
    case 'timestamp':
      return formatTimestamp(log.timestamp, { zone: 'utc' })
    case 'level':
      return (
        <span className={`level-badge level-${log.level.toLowerCase()}`}>
          {log.level.replace('LOG_LEVEL_', '')}
        </span>
      )
    case 'topic':
      return log.topic
    case 'service':
      return log.service
    case 'type':
      return log.type
    case 'summary':
      return log.summary
    default:
      return ''
  }
}

function App() {
  // Raw data
  const [logs, setLogs] = useState<LogDTO[]>([])
  const [knownTopics, setKnownTopics] = useState<string[]>([])
  const MAX_LIVE_LOGS = 5000

  // Selection / filters
  const [selectedLog, setSelectedLog] = useState<LogDTO | null>(null)
  const [topicFilter, setTopicFilter] = useState<string[]>([])
  const [hostFilter, setHostFilter] = useState<string[]>([])
  const [levelFilter, setLevelFilter] = useState<string[]>([])
  const [typeFilter, setTypeFilter] = useState<string[]>([])

  // UI state
  const [mode, setMode] = useState<Mode>('live')
  const [showFilters, setShowFilters] = useState(true)
  const [showDetails, setShowDetails] = useState(true)
  const [startTime, setStartTime] = useState<string>(() => {
    // default: last 15 minutes
    const d = new Date(Date.now() - 15 * 60 * 1000)
    return toDatetimeLocalValue(d)
  })
  const [endTime, setEndTime] = useState<string>(() => {
    const d = new Date()
    return toDatetimeLocalValue(d)
  })
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historySearch, setHistorySearch] = useState('')

  // Loaded bounds / cursors for bidirectional paging (always "ASC" ordered in the UI)
  const [historyOldestCursor, setHistoryOldestCursor] = useState('')
  const [historyNewestCursor, setHistoryNewestCursor] = useState('')
  const [historyOldestTsMs, setHistoryOldestTsMs] = useState<number>(0)
  const [historyNewestTsMs, setHistoryNewestTsMs] = useState<number>(0)
  const [showJumpToTime, setShowJumpToTime] = useState(false)
  const [jumpToTimeValue, setJumpToTimeValue] = useState('')

  const [status, setStatus] = useState<StatusState>({ kind: 'disconnected' })
  const [paused, setPaused] = useState(false)
  const [hasNewLogs, setHasNewLogs] = useState(false)

  // Log table columns: widths (px) and visibility
  const [logColumnWidths, setLogColumnWidths] = useState<Partial<Record<LogColumnId, number>>>({})
  const [logColumnVisibility, setLogColumnVisibility] = useState<Record<LogColumnId, boolean>>(() =>
    Object.fromEntries(LOG_COLUMNS.map((c) => [c.id, true])) as Record<LogColumnId, boolean>
  )
  const [showColumnsMenu, setShowColumnsMenu] = useState(false)
  const [resizingColumn, setResizingColumn] = useState<LogColumnId | null>(null)
  const resizeStartXRef = useRef(0)
  const resizeStartWidthRef = useRef(0)
  const columnsMenuRef = useRef<HTMLDivElement | null>(null)

  const visibleLogColumns = LOG_COLUMNS.filter((c) => logColumnVisibility[c.id])
  const getColumnWidth = (colId: LogColumnId) => {
    const col = LOG_COLUMNS.find((c) => c.id === colId)
    return col ? (logColumnWidths[colId] ?? col.defaultWidth) : 120
  }

  // Refs
  const wsRef = useRef<WebSocket | null>(null)
  const logsRef = useRef<HTMLDivElement | null>(null)
  const pausedRef = useRef(false)
  const autoScrollRef = useRef(true)
  const modeRef = useRef<Mode>('live')
  const jumpToTimeInputRef = useRef<HTMLInputElement | null>(null)

  // Column resize: global mousemove/mouseup while dragging
  useEffect(() => {
    if (resizingColumn === null) return
    document.body.classList.add('log-col-resizing')
    const col = LOG_COLUMNS.find((c) => c.id === resizingColumn)
    const minW = col?.minWidth ?? 60
    function onMove(e: MouseEvent) {
      const delta = e.clientX - resizeStartXRef.current
      const newW = Math.max(minW, resizeStartWidthRef.current + delta)
      setLogColumnWidths((prev) => ({ ...prev, [resizingColumn as LogColumnId]: newW }))
    }
    function onUp() {
      setResizingColumn(null)
      document.body.classList.remove('log-col-resizing')
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.classList.remove('log-col-resizing')
    }
  }, [resizingColumn])

  // Close columns menu when clicking outside
  useEffect(() => {
    if (!showColumnsMenu) return
    function onDocClick(e: MouseEvent) {
      if (columnsMenuRef.current?.contains(e.target as Node)) return
      setShowColumnsMenu(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [showColumnsMenu])

  // --- Helpers for filters ---

  const allTopicsFromLogs = Array.from(
    new Set(logs.map((l) => l.topic).filter(Boolean)),
  ).sort()

  const topicOptions = Array.from(
    new Set([...(knownTopics || []), ...allTopicsFromLogs]),
  )
    .filter(Boolean)
    .sort()

  const hostOptions = Array.from(
    new Set(logs.map((l) => l.host).filter(Boolean)),
  ).sort()

  const levelOptions = Array.from(
    new Set(logs.map((l) => l.level).filter(Boolean)),
  ).sort()

  const typeOptions = Array.from(
    new Set(logs.map((l) => l.type).filter(Boolean)),
  ).sort()

  function toggleValue(
    value: string,
    current: string[],
    setter: (v: string[]) => void,
  ) {
    setter(
      current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value],
    )
  }

  const [serviceFilter, setServiceFilter] = useState<string[]>([])

  const serviceOptions = Array.from(
    new Set(logs.map((l) => l.service).filter(Boolean)),
  ).sort()

  function passesFilters(log: LogDTO): boolean {
    if (topicFilter.length && !topicFilter.includes(log.topic)) return false
    if (hostFilter.length && !hostFilter.includes(log.host)) return false
    if (levelFilter.length && !levelFilter.includes(log.level)) return false
    if (typeFilter.length && !typeFilter.includes(log.type)) return false
    if (serviceFilter.length && !serviceFilter.includes(log.service)) return false
    return true
  }

  const filteredLogs = logs.filter(passesFilters)

  // If the selected log is no longer visible due to filters, clear selection
  useEffect(() => {
    if (selectedLog && !passesFilters(selectedLog)) {
      setSelectedLog(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicFilter, hostFilter, levelFilter, typeFilter, serviceFilter])

  useEffect(() => {
    // Wipe current view any time we switch modes.
    setLogs([])
    setSelectedLog(null)
    setHasNewLogs(false)

    // Reset history pagination when entering history mode.
    if (mode === 'history') {
      setHistoryOldestCursor('')
      setHistoryNewestCursor('')
      setHistoryOldestTsMs(0)
      setHistoryNewestTsMs(0)
      fetchHistoryPage({ reset: true, direction: 'newer' })
    } else {
      setHistoryLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchHistoryPage is stable enough for mode switch only
  }, [mode])

  // --- Fetch historical logs from the API ---
  async function fetchHistoryPage(opts: { reset: boolean; direction: HistoryDirection }) {
    if (historyLoading) return
    setHistoryLoading(true)
    try {
      const startIso = new Date(startTime).toISOString()
      const endIso = new Date(endTime).toISOString()

      const params = new URLSearchParams()
      params.set('start', startIso)
      params.set('end', endIso)
      topicFilter.forEach(t => params.append('topic', t))
      serviceFilter.forEach(s => params.append('service', s))
      hostFilter.forEach(h => params.append('host', h))
      typeFilter.forEach(t => params.append('type', t))
      levelFilter.forEach(l => params.append('level', l))
      if (historySearch.trim()) params.set('q', historySearch.trim())

      params.set('limit', '500')
      params.set('direction', opts.direction)

      if (!opts.reset) {
        const cursorToUse =
          opts.direction === 'older' ? historyOldestCursor : historyNewestCursor
        if (cursorToUse) params.set('cursor', cursorToUse)
      }

      const res = await fetch(`/api/logs?${params.toString()}`)
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        throw new Error(`HTTP ${res.status} ${res.statusText}: ${body}`)
      }
      const data = (await res.json()) as LogsQueryResponse
      const items = data.items ?? []

      // Derive loaded-window metadata from items when backend doesn't return it (or returns 0)
      const firstTs =
        typeof data.oldest_ts_ms === 'number' && data.oldest_ts_ms > 0
          ? data.oldest_ts_ms
          : items.length > 0
            ? new Date(items[0].timestamp).getTime()
            : 0
      const lastTs =
        typeof data.newest_ts_ms === 'number' && data.newest_ts_ms > 0
          ? data.newest_ts_ms
          : items.length > 0
            ? new Date(items[items.length - 1].timestamp).getTime()
            : 0
      const olderCur =
        typeof data.older_cursor === 'string' && data.older_cursor.length > 0
          ? data.older_cursor
          : items.length > 0
            ? String(new Date(items[0].timestamp).getTime())
            : ''
      const newerCur =
        typeof data.newer_cursor === 'string' && data.newer_cursor.length > 0
          ? data.newer_cursor
          : items.length > 0
            ? String(new Date(items[items.length - 1].timestamp).getTime())
            : ''

      setHistoryOldestTsMs(firstTs)
      setHistoryNewestTsMs(lastTs)
      setHistoryOldestCursor(olderCur)
      setHistoryNewestCursor(newerCur)

      setLogs((prev) => {
        if (opts.reset) return items
        if (opts.direction === 'older') return [...items, ...prev]
        return [...prev, ...items]
      })
      setSelectedLog(null)
      setHasNewLogs(false)
    } catch (err) {
      console.error('History query failed:', err)
      setStatus({ kind: 'error', message: 'History query failed' })
    } finally {
      setHistoryLoading(false)
    }
  }

  function setRangeMs(lookbackMs: number) {
    const end = new Date()
    const start = new Date(end.getTime() - lookbackMs)
    setStartTime(toDatetimeLocalValue(start))
    setEndTime(toDatetimeLocalValue(end))
  }

  // --- Jump to time: fetch logs around a timestamp via /api/logs/around ---
  async function fetchHistoryAround(tsIso: string, before = 200, after = 200) {
    if (historyLoading) return
    setHistoryLoading(true)
    try {
      const startIso = new Date(startTime).toISOString()
      const endIso = new Date(endTime).toISOString()
      const params = new URLSearchParams()
      params.set('ts', tsIso)
      params.set('start', startIso)
      params.set('end', endIso)
      params.set('before', String(before))
      params.set('after', String(after))
      topicFilter.forEach(t => params.append('topic', t))
      serviceFilter.forEach(s => params.append('service', s))
      hostFilter.forEach(h => params.append('host', h))
      typeFilter.forEach(t => params.append('type', t))
      levelFilter.forEach(l => params.append('level', l))
      if (historySearch.trim()) params.set('q', historySearch.trim())

      const res = await fetch(`/api/logs/around?${params.toString()}`)
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        throw new Error(`HTTP ${res.status} ${res.statusText}: ${body}`)
      }
      const data = (await res.json()) as {
        items: LogDTO[]
        oldest_ts_ms?: number
        newest_ts_ms?: number
        older_cursor?: string
        newer_cursor?: string
      }
      setLogs(data.items ?? [])
      if (typeof data.oldest_ts_ms === 'number') setHistoryOldestTsMs(data.oldest_ts_ms)
      if (typeof data.newest_ts_ms === 'number') setHistoryNewestTsMs(data.newest_ts_ms)
      if (typeof data.older_cursor === 'string') setHistoryOldestCursor(data.older_cursor)
      if (typeof data.newer_cursor === 'string') setHistoryNewestCursor(data.newer_cursor)
      setSelectedLog(null)
      setShowJumpToTime(false)
    } catch (err) {
      console.error('Jump to time failed:', err)
      setStatus({ kind: 'error', message: 'Jump to time failed' })
    } finally {
      setHistoryLoading(false)
    }
  }

  // --- Fetch topics from API (for initial topic list) ---

  async function fetchTopics() {
    try {
      const res = await fetch('/api/topics')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as TopicsResponse
      const t = data.topics ?? []
      setKnownTopics(t)
    } catch (err: unknown) {
      console.error('Failed to fetch topics:', err)
      setStatus({ kind: 'error', message: 'Failed to fetch topics' })
    }
  }

  // --- WebSocket connection: subscribe to ALL topics (no filter) ---

  useEffect(() => {
    setStatus({ kind: 'connecting' })

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const base = `${proto}//${window.location.host}`
    const url = `${base}/ws/logs` // no topic param -> all topics

    const ws = new WebSocket(url)
    wsRef.current = ws

    ws.onopen = () => {
      setStatus({ kind: 'connected' })
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as LogDTO

        // If paused, ignore incoming messages
        if (pausedRef.current || modeRef.current === 'history') return

        if (!autoScrollRef.current) {
          setHasNewLogs(true)
        }

        setLogs((prev) => {
          const next = [...prev, msg]
          if (next.length <= MAX_LIVE_LOGS) return next
          return next.slice(next.length - MAX_LIVE_LOGS)
        })
      } catch (e) {
        console.error('Bad WS message:', e)
      }
    }

    ws.onerror = (e) => {
      console.error('WebSocket error:', e)
      setStatus({ kind: 'error', message: 'WebSocket error' })
    }

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null
        setStatus({ kind: 'disconnected' })
      }
    }

    return () => {
      if (wsRef.current === ws) {
        ws.close()
        wsRef.current = null
      }
    }
  }, [])

  // --- Auto-scroll when filtered logs change, unless paused or user scrolled up ---

  useEffect(() => {
    if (!paused && autoScrollRef.current && logsRef.current) {
      logsRef.current.scrollTop = logsRef.current.scrollHeight
    }
  }, [filteredLogs, paused])

  // Initial topics load
  useEffect(() => {
    fetchTopics()
  }, [])

  // Keyboard shortcuts
  // - Ctrl+F: toggle Filters pane; Ctrl+D: toggle Details pane
  // - History: [ ] older/newer; Shift+J jump-to-time; Enter rerun; A anchor on selected log
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement
      const inInput = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)

      if (e.ctrlKey) {
        const key = e.key.toLowerCase()
        if (key === 'f') {
          e.preventDefault()
          setShowFilters((v) => !v)
        } else if (key === 'd') {
          e.preventDefault()
          setShowDetails((v) => !v)
        }
        return
      }

      if (modeRef.current === 'history' && !inInput) {
        if (e.key === '[') {
          e.preventDefault()
          if (historyOldestCursor && !historyLoading) {
            fetchHistoryPage({ reset: false, direction: 'older' })
          }
        } else if (e.key === ']') {
          e.preventDefault()
          if (historyNewestCursor && !historyLoading) {
            fetchHistoryPage({ reset: false, direction: 'newer' })
          }
        } else if (e.shiftKey && e.key.toLowerCase() === 'j') {
          e.preventDefault()
          setShowJumpToTime((v) => !v)
          setJumpToTimeValue(toDatetimeLocalValue(new Date()))
          setTimeout(() => jumpToTimeInputRef.current?.focus(), 0)
        } else if (e.key === 'Enter') {
          e.preventDefault()
          fetchHistoryPage({ reset: true, direction: 'newer' })
        } else if (e.key.toLowerCase() === 'a') {
          e.preventDefault()
          if (selectedLog?.timestamp) {
            fetchHistoryAround(selectedLog.timestamp, 200, 200)
          }
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchHistoryPage/fetchHistoryAround are stable by closure
  }, [historyOldestCursor, historyNewestCursor, historyLoading, selectedLog])

  // --- Controls ---

  function togglePaused() {
    setPaused((prev) => {
      const next = !prev
      pausedRef.current = next
      return next
    })
  }

  function clearScreen() {
    setLogs([])
    setSelectedLog(null)
    setHasNewLogs(false)
  }

  function jumpToBottom() {
    const el = logsRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    autoScrollRef.current = true
    setHasNewLogs(false)
  }

  function onLogsScroll() {
    const el = logsRef.current
    if (!el) return

    // How far are we from the bottom?
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight

    // Treat user as "at bottom" if we're within 1px
    const atBottom = Math.abs(distanceFromBottom) < 1

    const wasAuto = autoScrollRef.current
    autoScrollRef.current = atBottom

    // If user just came back to bottom, clear "new logs" pill
    if (!wasAuto && atBottom) {
      setHasNewLogs(false)
    }
  }

  function statusText() {
    switch (status.kind) {
      case 'disconnected':
        return 'Disconnected'
      case 'connecting':
        return 'Connecting...'
      case 'connected':
        return 'Connected'
      case 'error':
        return `Error: ${status.message}`
      default:
        return ''
    }
  }

  return (
    <div className="app-root">
      <header>
        <h1>Protolog</h1>
        <div
          className={[
            'status',
            status.kind === 'connected' ? 'connected' : '',
            status.kind === 'error' ? 'error' : '',
          ].join(' ')}
        >
          {statusText()}
        </div>
      </header>

      <main>
        <div className={`pane-slot pane-slot-filters ${showFilters ? '' : 'collapsed'}`}>
          {showFilters ? (
            <>
              <aside className="pane">
              <div className="aside-header">
                <h2>Filters</h2>
                <button onClick={fetchTopics}>Refresh</button>
              </div>

              <div className="filter-section">
                <div className="filter-title">Topics</div>
                <ul className="filter-list">
                  {topicOptions.map((t) => (
                    <li key={t}>
                      <label>
                        <input
                          type="checkbox"
                          checked={topicFilter.includes(t)}
                          onChange={() =>
                            toggleValue(t, topicFilter, setTopicFilter)
                          }
                        />
                        <span className="filter-label-text">{t}</span>
                      </label>
                    </li>
                  ))}
                  {topicOptions.length === 0 && (
                    <li className="empty">No topics yet</li>
                  )}
                </ul>
              </div>

              <div className="filter-section">
                <div className="filter-title">Hosts</div>
                <ul className="filter-list">
                  {hostOptions.map((h) => (
                    <li key={h}>
                      <label>
                        <input
                          type="checkbox"
                          checked={hostFilter.includes(h)}
                          onChange={() =>
                            toggleValue(h, hostFilter, setHostFilter)
                          }
                        />
                        <span className="filter-label-text">{h}</span>
                      </label>
                    </li>
                  ))}
                  {hostOptions.length === 0 && (
                    <li className="empty">No hosts yet</li>
                  )}
                </ul>
              </div>

              <div className="filter-section">
                <div className="filter-title">Services</div>
                <ul className="filter-list">
                  {serviceOptions.map((s) => (
                    <li key={s}>
                      <label>
                        <input
                          type="checkbox"
                          checked={serviceFilter.includes(s)}
                          onChange={() =>
                            toggleValue(s, serviceFilter, setServiceFilter)
                          }
                        />
                        <span className="filter-label-text">{s}</span>
                      </label>
                    </li>
                  ))}
                  {serviceOptions.length === 0 && (
                    <li className="empty">No services yet</li>
                  )}
                </ul>
              </div>

              <div className="filter-section">
                <div className="filter-title">Levels</div>
                <ul className="filter-list">
                  {levelOptions.map((lvl) => (
                    <li key={lvl}>
                      <label>
                        <input
                          type="checkbox"
                          checked={levelFilter.includes(lvl)}
                          onChange={() =>
                            toggleValue(lvl, levelFilter, setLevelFilter)
                          }
                        />
                        <span className="filter-label-text">{lvl}</span>
                      </label>
                    </li>
                  ))}
                  {levelOptions.length === 0 && (
                    <li className="empty">No levels yet</li>
                  )}
                </ul>
              </div>

              <div className="filter-section">
                <div className="filter-title">Types</div>
                <ul className="filter-list">
                  {typeOptions.map((ty) => (
                    <li key={ty}>
                      <label>
                        <input
                          type="checkbox"
                          checked={typeFilter.includes(ty)}
                          onChange={() =>
                            toggleValue(ty, typeFilter, setTypeFilter)
                          }
                        />
                        <span className="filter-label-text">{ty}</span>
                      </label>
                    </li>
                  ))}
                  {typeOptions.length === 0 && (
                    <li className="empty">No types yet</li>
                  )}
                </ul>
              </div>
              </aside>
              <button
                className="pane-tab pane-tab-right"
                onClick={() => setShowFilters(false)}
                aria-label="Collapse filters pane (Ctrl+F)"
                title="Collapse filters (Ctrl+F)"
              >
                ◀
              </button>
            </>
          ) : (
            <button
              className="pane-tab pane-tab-left pane-tab-collapsed"
              onClick={() => setShowFilters(true)}
              aria-label="Expand filters pane (Ctrl+F)"
              title="Expand filters (Ctrl+F)"
            >
              ▶
            </button>
          )}
        </div>

        <section className="logs-and-detail">
          <div className="toolbar">
            <div className="toolbar-left">
              <span className="label"></span>
              <div className="columns-menu-wrap" ref={columnsMenuRef}>
                <button
                  type="button"
                  className="columns-menu-trigger"
                  onClick={() => setShowColumnsMenu((v) => !v)}
                  aria-expanded={showColumnsMenu}
                  aria-haspopup="true"
                >
                  Columns
                </button>
                {showColumnsMenu && (
                  <div className="columns-menu" role="menu">
                    {LOG_COLUMNS.map((c) => (
                      <label key={c.id} className="columns-menu-item">
                        <input
                          type="checkbox"
                          checked={logColumnVisibility[c.id]}
                          onChange={() =>
                            setLogColumnVisibility((prev) => ({
                              ...prev,
                              [c.id]: !prev[c.id],
                            }))
                          }
                        />
                        <span>{c.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="toolbar-right">
              {mode === 'history' && (
                <div className="history-controls">
                  <div className="history-scope">
                    <div className="history-presets">
                      <button
                        className="history-preset"
                        onClick={() => { setRangeMs(5 * 60 * 1000); fetchHistoryPage({ reset: true, direction: 'newer' }) }}
                      >
                        5m
                      </button>
                      <button
                        className="history-preset"
                        onClick={() => { setRangeMs(15 * 60 * 1000); fetchHistoryPage({ reset: true, direction: 'newer' }) }}
                      >
                        15m
                      </button>
                      <button
                        className="history-preset"
                        onClick={() => { setRangeMs(60 * 60 * 1000); fetchHistoryPage({ reset: true, direction: 'newer' }) }}
                      >
                        1h
                      </button>
                      <button
                        className="history-preset"
                        onClick={() => { setRangeMs(6 * 60 * 60 * 1000); fetchHistoryPage({ reset: true, direction: 'newer' }) }}
                      >
                        6h
                      </button>
                      <button
                        className="history-preset"
                        onClick={() => { setRangeMs(24 * 60 * 60 * 1000); fetchHistoryPage({ reset: true, direction: 'newer' }) }}
                      >
                        24h
                      </button>
                    </div>

                    <label className="history-field">
                      <span className="history-field-label">Start ({getLocalTimezoneShort()})</span>
                      <input
                        type="datetime-local"
                        value={startTime}
                        onChange={(e) => setStartTime(e.target.value)}
                      />
                    </label>
                    <label className="history-field">
                      <span className="history-field-label">End ({getLocalTimezoneShort()})</span>
                      <input
                        type="datetime-local"
                        value={endTime}
                        onChange={(e) => setEndTime(e.target.value)}
                      />
                    </label>

                    <label className="history-field history-search">
                      <span className="history-field-label">Search</span>
                      <input
                        type="text"
                        value={historySearch}
                        placeholder="summary/topic/service/host/type"
                        onChange={(e) => setHistorySearch(e.target.value)}
                      />
                    </label>

                    <div className="history-actions">
                      <button onClick={() => fetchHistoryPage({ reset: true, direction: 'newer' })}>
                        Run
                      </button>
                      <button
                        disabled={historyLoading || !historyOldestCursor}
                        onClick={() => fetchHistoryPage({ reset: false, direction: 'older' })}
                        title="Load older ([)"
                      >
                        Load older
                      </button>
                      <button
                        disabled={historyLoading || !historyNewestCursor}
                        onClick={() => fetchHistoryPage({ reset: false, direction: 'newer' })}
                        title="Load newer (])"
                      >
                        Load newer
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowJumpToTime((v) => !v)
                          setJumpToTimeValue(toDatetimeLocalValue(new Date()))
                          setTimeout(() => jumpToTimeInputRef.current?.focus(), 0)
                        }}
                        title="Jump to time (Shift+J)"
                      >
                        Jump to time
                      </button>
                      {selectedLog && (
                        <button
                          type="button"
                          onClick={() => fetchHistoryAround(selectedLog.timestamp, 200, 200)}
                          disabled={historyLoading}
                          title="Load 200 logs before/after selected (A)"
                        >
                          Around selected
                        </button>
                      )}
                    </div>

                    {showJumpToTime && (
                      <div className="history-jump">
                        <label className="history-field">
                          <span className="history-field-label">Time ({getLocalTimezoneShort()})</span>
                          <input
                            ref={jumpToTimeInputRef}
                            type="datetime-local"
                            value={jumpToTimeValue}
                            onChange={(e) => setJumpToTimeValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setShowJumpToTime(false)
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                const ts = new Date(jumpToTimeValue).toISOString()
                                if (!Number.isNaN(new Date(jumpToTimeValue).getTime())) {
                                  fetchHistoryAround(ts, 200, 200)
                                }
                              }
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            const ts = new Date(jumpToTimeValue).toISOString()
                            if (!Number.isNaN(new Date(jumpToTimeValue).getTime())) {
                              fetchHistoryAround(ts, 200, 200)
                            }
                          }}
                          disabled={historyLoading}
                        >
                          Go
                        </button>
                        <button type="button" onClick={() => setShowJumpToTime(false)}>
                          Cancel
                        </button>
                      </div>
                    )}

                    <div className="history-meta">
                      <span className="history-meta-item">
                        Loaded ({getLocalTimezoneShort()}): {historyOldestTsMs ? formatTimestamp(new Date(historyOldestTsMs).toISOString(), { zone: 'local' }) : '—'}
                        {' '}→{' '}
                        {historyNewestTsMs ? formatTimestamp(new Date(historyNewestTsMs).toISOString(), { zone: 'local' }) : '—'}
                      </span>
                      <span className="history-meta-item">
                        {logs.length} logs
                      </span>
                    </div>
                  </div>
                </div>
              )}
              <div className="toolbar-actions">
                {mode === 'live' && (
                  <button onClick={togglePaused}>
                    {paused ? 'Resume' : 'Pause'}
                  </button>
                )}
                <button onClick={jumpToBottom}>Bottom</button>
                <button onClick={clearScreen}>Clear screen</button>
                <button onClick={() => setMode(mode === 'live' ? 'history' : 'live')}>
                  {mode === 'live' ? 'History' : 'Live'}
                </button>
              </div>
            </div>
          </div>

          <div className="logs-layout">
            <div className="logs-container">
              <div
                id="logs"
                ref={logsRef}
                className="logs-list"
                onScroll={onLogsScroll}
              >
                {filteredLogs.length === 0 ? (
                  <span className="placeholder">No logs (check filters?)</span>
                ) : visibleLogColumns.length === 0 ? (
                  <span className="placeholder">Show at least one column (Columns menu)</span>
                ) : (
                  <div
                    className="log-table"
                    style={{
                      ['--log-grid-cols' as string]: visibleLogColumns
                        .map((c) => `${getColumnWidth(c.id)}px 8px`)
                        .join(' '),
                    }}
                  >
                    <div className="log-header-row">
                      {visibleLogColumns.flatMap((c) => [
                        <div key={`${c.id}-label`} className={`log-col log-col-${c.id}`}>
                          {c.label}
                        </div>,
                        <div
                          key={`${c.id}-resize`}
                          className="log-col-resize-handle"
                          role="separator"
                          aria-orientation="vertical"
                          onMouseDown={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            setResizingColumn(c.id)
                            resizeStartXRef.current = e.clientX
                            resizeStartWidthRef.current = getColumnWidth(c.id)
                          }}
                          title="Drag to resize column"
                        />,
                      ])}
                    </div>

                    {filteredLogs.map((l, idx) => (
                      <div
                        key={idx}
                        className={
                          'log-row' +
                          (selectedLog === l ? ' log-row-selected' : '')
                        }
                        onClick={() => setSelectedLog(l)}
                      >
                        {visibleLogColumns.flatMap((c) => [
                          <div
                            key={`${c.id}-val`}
                            className={`log-col log-col-${c.id}`}
                          >
                            {getLogColumnValue(l, c.id)}
                          </div>,
                          <div key={`${c.id}-gap`} className="log-col-resize-gap" aria-hidden />,
                        ])}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {hasNewLogs && !paused && (
                <button
                  className="new-logs-indicator"
                  onClick={jumpToBottom}
                >
                  New logs ↓
                </button>
              )}
            </div>

            <div className={`pane-slot pane-slot-details ${showDetails ? '' : 'collapsed'}`}>
              {showDetails ? (
                <div className="detail-panel pane">
                  <button
                    className="pane-tab pane-tab-left"
                    onClick={() => setShowDetails(false)}
                    aria-label="Collapse details pane (Ctrl+D)"
                    title="Collapse details (Ctrl+D)"
                  >
                    ▶
                  </button>
                  <div className="detail-header">Details</div>
                  {selectedLog ? (
                    <div className="detail-body">
                      <div className="detail-row">
                        <span className="detail-label">Timestamp (UTC)</span>
                        <span className="detail-value">
                          {formatTimestamp(selectedLog.timestamp, { zone: 'utc' })}
                        </span>
                      </div>
                      <div className="detail-row">
                        <span className="detail-label">Level</span>
                        <span className="detail-value">{selectedLog.level}</span>
                      </div>
                      <div className="detail-row">
                        <span className="detail-label">Host / Service</span>
                        <span className="detail-value">
                          {selectedLog.host}/{selectedLog.service}
                        </span>
                      </div>
                      <div className="detail-row">
                        <span className="detail-label">Type</span>
                        <span className="detail-value">{selectedLog.type}</span>
                      </div>
                      <div className="detail-row">
                        <span className="detail-label">Summary</span>
                        <span className="detail-value">{selectedLog.summary}</span>
                      </div>

                      <div className="detail-payload-label">Payload</div>
                      <pre className="detail-payload">
                        {selectedLog.payloadJson
                          ? JSON.stringify(selectedLog.payloadJson, null, 2)
                          : '// no payload or unknown type'}
                      </pre>
                    </div>
                  ) : (
                    <div className="detail-body placeholder">
                      Click a log entry to see details
                    </div>
                  )}
                </div>
              ) : (
                <button
                  className="pane-tab pane-tab-right pane-tab-collapsed"
                  onClick={() => setShowDetails(true)}
                  aria-label="Expand details pane (Ctrl+D)"
                  title="Expand details (Ctrl+D)"
                >
                  ◀
                </button>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  )
}

export default App

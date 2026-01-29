export interface LogDTO {
  topic: string
  timestamp: string
  level: string
  host: string
  service: string
  summary: string
  type: string
  payloadJson?: unknown
}

export interface TopicsResponse {
  topics: string[]
}

export type LogsQueryResponse = {
  items: LogDTO[]
  next_cursor?: string
  direction?: 'older' | 'newer'
  older_cursor?: string
  newer_cursor?: string
  oldest_ts_ms?: number
  newest_ts_ms?: number
  returned_count?: number
}

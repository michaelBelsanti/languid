import type { ToolContent } from './runner.ts'

export interface ToolExecutionResult {
  output: string
  isError: boolean
  computer?: string
  content?: ToolContent[]
  details?: unknown
}

export interface MethodApprovalQuestion {
  request: string
  tool: string
  arguments: string
  always?: { command?: string; service?: string; xrpc?: string; domain?: string }
  expiresAt: string
}

export type ToolStreamEvent =
  | ({ type: 'approval' } & MethodApprovalQuestion)
  | { type: 'decision'; request: string }
  | { type: 'result'; result: ToolExecutionResult }

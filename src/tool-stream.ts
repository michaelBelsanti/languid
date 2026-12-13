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
  /** The owner's earlier yeses to the same rule (src/always-suggest.ts): from a few, Always allow comes first. */
  allowedBefore?: number
  expiresAt: string
}

export type ToolStreamEvent =
  | ({ type: 'approval' } & MethodApprovalQuestion)
  | { type: 'decision'; request: string }
  | { type: 'result'; result: ToolExecutionResult }

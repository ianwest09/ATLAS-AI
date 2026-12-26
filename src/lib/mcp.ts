// ─── MCP (Model Context Protocol) integration layer ───────────────────────
// Honest transport reality for a browser PWA:
//   • HTTP (streamable HTTP / JSON-RPC POST) — supported here.
//   • SSE — supported where the server offers it (Phase 8 wires events).
//   • STDIO — NOT possible: browser JavaScript cannot spawn processes.
//     STDIO servers must run behind a local bridge (e.g. a local engine
//     app or a small local HTTP shim); the UI labels them as such instead
//     of pretending they work.
//
// Tool calls always require the user's configured enablement per server;
// ATLAS never executes a tool the owner has not enabled.

import type { McpServerConfig, OpenAiToolDefinition } from './types';
import { validateOutboundUrl } from './ssrf';

export type { McpServerConfig };
export type { McpTransport } from './types';

export function mcpServerVerdict(server: McpServerConfig): { ok: boolean; reason?: string } {
  if (server.transport === 'stdio') {
    return {
      ok: false,
      reason:
        'STDIO cannot run in a browser. Run this server behind an HTTP bridge (local engine app / shim on your LAN) and add it as HTTP instead.',
    };
  }
  if (!server.url) return { ok: false, reason: 'Missing server URL.' };
  const v = validateOutboundUrl(server.url, { allowPrivate: true });
  return v.ok ? { ok: true } : { ok: false, reason: v.reason };
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string };
}

/** Minimal JSON-RPC 2.0 POST used for MCP `initialize` / `tools/list`. */
export async function mcpRpc(
  server: McpServerConfig,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<unknown> {
  const verdict = mcpServerVerdict(server);
  if (!verdict.ok) throw new Error(verdict.reason);
  const res = await fetch(server.url!, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  if (!res.ok) throw new Error(`MCP server returned HTTP ${res.status}.`);
  const json = (await res.json()) as JsonRpcResponse;
  if (json.error) throw new Error(`MCP error ${json.error.code ?? ''}: ${json.error.message ?? 'unknown'}`);
  return json.result;
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/** Parse a tools/list result into full tool definitions (name/desc/schema). */
export function parseToolDefs(listResult: unknown): McpToolDef[] {
  const tools = (listResult as { tools?: Array<{ name?: unknown; description?: unknown; inputSchema?: unknown }> })?.tools;
  if (!Array.isArray(tools)) return [];
  const out: McpToolDef[] = [];
  for (const t of tools) {
    const name = typeof t?.name === 'string' ? t.name : '';
    if (!name) continue;
    out.push({
      name,
      description: typeof t.description === 'string' && t.description ? t.description : undefined,
      inputSchema:
        t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema)
          ? (t.inputSchema as Record<string, unknown>)
          : undefined,
    });
  }
  return out;
}

export function parseToolNames(listResult: unknown): string[] {
  return parseToolDefs(listResult).map((t) => t.name);
}

/** OpenAI tool names allow only [a-zA-Z0-9_-] and are capped at 64 chars. */
export function sanitizeToolNamePart(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
}

/**
 * Map MCP tools (across servers) to OpenAI function definitions, keeping a
 * lookup back to {server, toolName} for every generated function name.
 */
export function buildOpenAiTools(
  grouped: Array<{ server: McpServerConfig; tools: McpToolDef[] }>,
): { tools: OpenAiToolDefinition[]; byFunctionName: Map<string, { server: McpServerConfig; toolName: string }> } {
  const tools: OpenAiToolDefinition[] = [];
  const byFunctionName = new Map<string, { server: McpServerConfig; toolName: string }>();
  for (const { server, tools: defs } of grouped) {
    for (const def of defs) {
      let fnName = `mcp_${sanitizeToolNamePart(server.id)}__${sanitizeToolNamePart(def.name)}`.slice(0, 64);
      let n = 2;
      while (byFunctionName.has(fnName)) {
        const suffix = `_${n++}`;
        fnName = `mcp_${sanitizeToolNamePart(server.id)}__${sanitizeToolNamePart(def.name)}`.slice(0, 64 - suffix.length) + suffix;
      }
      byFunctionName.set(fnName, { server, toolName: def.name });
      tools.push({
        type: 'function',
        function: {
          name: fnName,
          ...(def.description ? { description: def.description } : {}),
          parameters: def.inputSchema && 'type' in def.inputSchema ? def.inputSchema : { type: 'object', properties: {} },
        },
      });
    }
  }
  return { tools, byFunctionName };
}

/** Call one MCP tool. The UI requires explicit user confirmation first. */
export async function mcpCallTool(
  server: McpServerConfig,
  name: string,
  args: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<unknown> {
  if (!server.enabled) throw new Error(`MCP server "${server.name}" is disabled.`);
  return mcpRpc(server, 'tools/call', { name, arguments: args }, timeoutMs);
}

/** Extract readable text from a tools/call result (content[] text items). */
export function parseToolCallText(result: unknown): string {
  const r = result as { content?: Array<{ type?: string; text?: unknown }>; structuredContent?: unknown };
  const parts: string[] = [];
  if (Array.isArray(r?.content)) {
    for (const c of r.content) {
      if (typeof c?.text === 'string') parts.push(c.text);
    }
  }
  if (parts.length) return parts.join('\n');
  if (r?.structuredContent !== undefined) return JSON.stringify(r.structuredContent, null, 2).slice(0, 8000);
  return JSON.stringify(result, null, 2)?.slice(0, 8000) ?? '(empty result)';
}

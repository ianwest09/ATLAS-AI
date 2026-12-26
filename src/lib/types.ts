// ─── ATLAS AI domain types ────────────────────────────────────────────────
// Modular by design: UI / storage / providers / catalogue / MCP never import
// each other directly — they all speak through these types.

export type Role = 'system' | 'user' | 'assistant';

export interface Attachment {
  name: string;
  mime: string;
  size: number;
  /** Text excerpt extracted in-browser (never uploaded without send). */
  textExcerpt?: string;
}

export interface Message {
  id: string;
  role: Role;
  content: string;
  ts: number;
  modelRef?: string;
  attachments?: Attachment[];
}

export type ProviderKind =
  | 'openai-compatible' // Groq, OpenRouter, HF router, custom, OpenAI…
  | 'local-engine' // llama.cpp server / Atomic Chat / LM Studio on LAN or loopback
  | 'cloudflare-workers-ai';

export interface ProviderProfile {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string; // e.g. https://api.groq.com/openai/v1
  modelId: string; // e.g. llama-3.3-70b-versatile
  contextTokens?: number;
  capabilities: string[]; // streaming, tools, vision…
  status: 'unknown' | 'online' | 'offline' | 'error';
  statusCheckedAt?: number;
  // Secret handling: the API key is NEVER stored in plaintext. `encryptedKey`
  // is an AES-GCM blob produced by lib/vault.ts from the user's passphrase.
  // When the vault is locked, `hasEncryptedKey` lets the UI say "key saved —
  // unlock vault" instead of pretending it can call the provider.
  encryptedKey?: { salt: string; iv: string; data: string };
  hasEncryptedKey?: boolean;
}

export interface Assistant {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  /** Optional pinned model: "providerId::modelId". Null = follow conversation/default. */
  modelRef: string | null;
  enabledTools: string[];
  temperature: number;
  createdAt: number;
  builtin?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  assistantId: string;
  /** Pinned per-conversation model "providerId::modelId" or null. */
  modelRef: string | null;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
}

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  defaultModelRef: string | null;
  allowPrivateEndpoints: boolean; // required for LAN local engines
  requestTimeoutMs: number;
  /** Let the chat model call enabled MCP tools (confirm-before-each-call). */
  mcpToolsInChat?: boolean;
}

/** OpenAI-compatible function-tool definition sent to chat-completions APIs. */
export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  defaultModelRef: null,
  allowPrivateEndpoints: true,
  requestTimeoutMs: 120000,
  mcpToolsInChat: false,
};

/** One row of the Free APIs catalogue (api.publicapis.org/entries). */
export interface CatalogueEntry {
  id: string; // derived slug: category/api
  api: string;
  description: string;
  auth: string; // '', 'apiKey', 'OAuth', …
  https: boolean;
  cors: string; // 'yes' | 'no' | 'unknown'
  link: string;
  category: string;
  availability?: 'reachable' | 'unverifiable' | 'unreachable';
  checkedAt?: number;
}

export type McpTransport = 'http' | 'sse' | 'stdio';

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  url?: string;
  enabled: boolean;
  discoveredTools: string[];
  lastError?: string;
}

export interface ResolvedModel {
  provider: ProviderProfile;
  modelId: string;
  source: 'conversation' | 'assistant' | 'default' | 'first-available';
}

export const uid = (prefix = 'id'): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const modelRefOf = (p: ProviderProfile): string => `${p.id}::${p.modelId}`;

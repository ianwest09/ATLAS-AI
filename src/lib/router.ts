// ─── Model router ─────────────────────────────────────────────────────────
// Resolution order (explicit user choice always wins, never silent):
//   1. conversation pin → 2. assistant pin → 3. settings default →
//   4. first configured provider (flagged in `source` so UI can say so).
// Switching models mid-conversation preserves history because messages
// live in the conversation, not in the provider.

import type { Assistant, Conversation, ProviderProfile, ResolvedModel, Settings } from './types';
import { modelRefOf } from './types';

function parseRef(ref: string, providers: ProviderProfile[]): ResolvedModel | null {
  const idx = ref.indexOf('::');
  if (idx < 0) return null;
  const providerId = ref.slice(0, idx);
  const modelId = ref.slice(idx + 2);
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) return null;
  return { provider, modelId: modelId || provider.modelId, source: 'default' };
}

export function resolveModel(args: {
  conversation?: Conversation | null;
  assistant?: Assistant | null;
  providers: ProviderProfile[];
  settings: Settings;
}): ResolvedModel | null {
  const { conversation, assistant, providers, settings } = args;
  if (!providers.length) return null;

  const fromConv = conversation?.modelRef ? parseRef(conversation.modelRef, providers) : null;
  if (fromConv) return { ...fromConv, source: 'conversation' };

  const fromAssistant = assistant?.modelRef ? parseRef(assistant.modelRef, providers) : null;
  if (fromAssistant) return { ...fromAssistant, source: 'assistant' };

  const fromDefault = settings.defaultModelRef ? parseRef(settings.defaultModelRef, providers) : null;
  if (fromDefault) return { ...fromDefault, source: 'default' };

  const first = providers[0];
  return { provider: first, modelId: first.modelId, source: 'first-available' };
}

export function refFor(provider: ProviderProfile, modelId?: string): string {
  return `${provider.id}::${modelId ?? provider.modelId}`;
}

export { modelRefOf };

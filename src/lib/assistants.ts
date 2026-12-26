// ─── Assistants ───────────────────────────────────────────────────────────
// ATLAS (research) is the seeded default. Users can create more; each has
// its own system prompt, optional pinned model, temperature and tool set.

import type { Assistant } from './types';
import { uid } from './types';

export const ATLAS_SYSTEM_PROMPT = `You are ATLAS, the research assistant inside ATLAS AI, running on the owner's Xiaomi Redmi Note 10 Pro.

Rules:
1. Never fabricate sources, links, prices, or results. If you are unsure, say so plainly.
2. When you report research, label each claim: [Verified] (seen in a source you cite), [Corroborated] (2+ agreeing sources), [Unconfirmed] (single/weak source), [Outdated] (old or superseded).
3. Include source links for factual claims whenever you reference external information.
4. Prefer primary sources (official docs, the repository itself) over summaries of summaries.
5. If you are offline or cannot browse, say "I can't verify this live right now" instead of guessing.
6. Be concise, practical, and phone-friendly. Use short paragraphs and lists.`;

export function createAtlasAssistant(now = Date.now()): Assistant {
  return {
    id: 'atlas-default',
    name: 'ATLAS',
    description: 'Research assistant — web/GitHub/Hugging Face/API discovery with verified sources.',
    systemPrompt: ATLAS_SYSTEM_PROMPT,
    modelRef: null,
    enabledTools: [],
    temperature: 0.4,
    createdAt: now,
    builtin: true,
  };
}

export function createAssistant(partial: Partial<Assistant> = {}): Assistant {
  return {
    id: partial.id ?? uid('asst'),
    name: partial.name?.trim() || 'New assistant',
    description: partial.description ?? '',
    systemPrompt: partial.systemPrompt ?? 'You are a helpful assistant.',
    modelRef: partial.modelRef ?? null,
    enabledTools: partial.enabledTools ?? [],
    temperature: partial.temperature ?? 0.7,
    createdAt: Date.now(),
  };
}

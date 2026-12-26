import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  Assistant, Attachment, CatalogueEntry, Conversation, McpServerConfig,
  Message, ProviderProfile, Settings,
} from './lib/types';
import { DEFAULT_SETTINGS, modelRefOf, uid } from './lib/types';
import { dbAll, dbClear, dbDelete, dbPut, metaGet, metaSet, wipeAll } from './lib/db';
import { createAssistant, createAtlasAssistant } from './lib/assistants';
import { PROVIDER_PRESETS, chatCompletionOnce, fetchProviderModels, streamChat, testProviderDetailed, toWireMessages } from './lib/providers';
import { resolveModel, refFor } from './lib/router';
import { catalogueCategories, fetchCatalogue, filterCatalogue, parseCataloguePayload, type CatalogueFilter } from './lib/catalogue';
import { renderMarkdown } from './lib/markdown';
import { vaultUnlock, vaultLock, vaultIsUnlocked, encryptSecret, decryptSecret } from './lib/vault';
import { buildOpenAiTools, mcpRpc, mcpServerVerdict, parseToolDefs, parseToolNames, mcpCallTool, parseToolCallText } from './lib/mcp';
import { describeLocalModel, type LocalModel } from './lib/localModels';
import { previewRequest, runApiRequest, HTTP_METHODS, type ApiRequestSpec, type ApiResult } from './lib/apiRunner';

type Tab = 'chat' | 'models' | 'apis' | 'tools' | 'assistants' | 'settings';

const TABS: Array<{ id: Tab; label: string; icon: string }> = [
  { id: 'chat', label: 'Chat', icon: '💬' },
  { id: 'models', label: 'Models', icon: '🧠' },
  { id: 'apis', label: 'APIs', icon: '🔌' },
  { id: 'tools', label: 'Tools', icon: '🛠' },
  { id: 'assistants', label: 'Assistants', icon: '🤖' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
];

const fmtTime = (ts: number) =>
  new Date(ts).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

function download(name: string, content: string, mime = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const inputCls =
  'w-full rounded-xl border border-atlas-line bg-atlas-panel px-3 py-2.5 text-[15px] text-atlas-text placeholder:text-atlas-dim outline-none focus:border-atlas-accent';
const btnCls =
  'rounded-xl bg-atlas-accent px-4 py-2.5 font-semibold text-white active:opacity-80 disabled:opacity-40 min-h-[44px]';
const ghostCls =
  'rounded-xl border border-atlas-line bg-atlas-panel px-3 py-2 text-sm text-atlas-text active:bg-atlas-panel2 min-h-[44px]';
const labelCls = 'block text-xs font-semibold uppercase tracking-wide text-atlas-dim mb-1';

export default function App() {
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(location.search).get('tab');
    return (['chat', 'models', 'apis', 'tools', 'assistants', 'settings'] as Tab[]).includes(t as Tab) ? (t as Tab) : 'chat';
  });
  const [online, setOnline] = useState(navigator.onLine);
  const [banner, setBanner] = useState<string | null>(null);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [convQuery, setConvQuery] = useState('');
  const [showConvList, setShowConvList] = useState(false);

  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const [activeAssistantId, setActiveAssistantId] = useState<string>('atlas-default');

  const [providers, setProviders] = useState<ProviderProfile[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  // Session-only API keys (never persisted in plaintext). Encrypted-at-rest
  // copies live on ProviderProfile.encryptedKey via the vault.
  const [sessionKeys, setSessionKeys] = useState<Record<string, string>>({});
  const [modelLists, setModelLists] = useState<Record<string, string[]>>({});

  const [catalogue, setCatalogue] = useState<CatalogueEntry[]>([]);
  const [catalogueAt, setCatalogueAt] = useState<number | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [localModels, setLocalModels] = useState<LocalModel[]>([]);

  const [vaultOpen, setVaultOpen] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [streaming, setStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [installEvt, setInstallEvt] = useState<Event | null>(null);

  const activeConv = conversations.find((c) => c.id === activeConvId) ?? null;
  const activeAssistant = assistants.find((a) => a.id === activeAssistantId) ?? assistants[0] ?? null;
  const resolved = useMemo(
    () => resolveModel({ conversation: activeConv, assistant: activeAssistant, providers, settings }),
    [activeConv, activeAssistant, providers, settings],
  );

  // ── boot ────────────────────────────────────────────────────────────────
  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const onInstall = (e: Event) => { e.preventDefault(); setInstallEvt(e); };
    window.addEventListener('beforeinstallprompt', onInstall);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onInstall);
    };
  }, []);

  useEffect(() => {
    (async () => {
      try {
        let asst = await dbAll<Assistant>('assistants');
        if (!asst.length) {
          const atlas = createAtlasAssistant();
          await dbPut('assistants', atlas);
          asst = [atlas];
        }
        setAssistants(asst);
        setActiveAssistantId(asst[0].id);
        setConversations((await dbAll<Conversation>('conversations')).sort((a, b) => b.updatedAt - a.updatedAt));
        setProviders(await dbAll<ProviderProfile>('providers'));
        setLocalModels(await dbAll<LocalModel>('localModels'));
        setCatalogue(await dbAll<CatalogueEntry>('catalogue'));
        const s = await metaGet<{ value: Settings }>('settings');
        if (s?.value) setSettings({ ...DEFAULT_SETTINGS, ...s.value });
        const catAt = await metaGet<{ value: number }>('catalogueAt');
        if (catAt?.value) setCatalogueAt(catAt.value);
        const mcp = await metaGet<{ value: McpServerConfig[] }>('mcpServers');
        if (mcp?.value) setMcpServers(mcp.value);
      } catch (e) {
        setBanner(`Storage failed to load: ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeConv?.messages.length, activeConv?.messages[activeConv.messages.length - 1]?.content]);

  // ── persistence helpers ─────────────────────────────────────────────────
  const saveSettings = async (s: Settings) => {
    setSettings(s);
    document.documentElement.classList.toggle('light', s.theme === 'light');
    await metaSet('settings', s);
  };
  const saveProviders = async (list: ProviderProfile[]) => {
    setProviders(list);
    for (const p of list) await dbPut('providers', p);
  };
  const saveConversations = async (list: Conversation[]) => {
    setConversations(list);
    for (const c of list) await dbPut('conversations', c);
  };
  const saveAssistants = async (list: Assistant[]) => {
    setAssistants(list);
    for (const a of list) await dbPut('assistants', a);
  };
  const saveMcp = async (list: McpServerConfig[]) => {
    setMcpServers(list);
    await metaSet('mcpServers', list);
  };

  // ── vault ───────────────────────────────────────────────────────────────
  async function unlockVault() {
    try {
      const salt = await metaGet<{ value: string }>('vault-salt');
      const { saltB64 } = await vaultUnlock(passphrase, salt?.value ?? null);
      await metaSet('vault-salt', saltB64);
      const probe = await metaGet<{ value: { salt: string; iv: string; data: string } }>('vault-probe');
      if (probe?.value) {
        await decryptSecret(probe.value); // throws if passphrase is wrong
        setSessionKeys((prev) => ({ ...prev })); // no-op, keys decrypted lazily on send
      } else {
        const p = await encryptSecret('atlas-vault-probe');
        await metaSet('vault-probe', p);
      }
      setVaultOpen(true);
      setPassphrase('');
      setBanner('Vault unlocked for this session. Keys are decrypted in memory only when you send.');
    } catch (e) {
      vaultLock();
      setVaultOpen(false);
      setBanner(`Could not unlock: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  function lockVault() {
    vaultLock();
    setVaultOpen(false);
    setSessionKeys({});
    setBanner('Vault locked. Saved keys stay encrypted on this device until you unlock again.');
  }
  async function getApiKey(p: ProviderProfile): Promise<string | undefined> {
    if (sessionKeys[p.id]) return sessionKeys[p.id];
    if (p.encryptedKey && vaultIsUnlocked()) {
      try {
        const k = await decryptSecret(p.encryptedKey);
        setSessionKeys((prev) => ({ ...prev, [p.id]: k }));
        return k;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  // ── chat ────────────────────────────────────────────────────────────────
  function newConversation() {
    const c: Conversation = {
      id: uid('conv'), title: 'New conversation', assistantId: activeAssistant?.id ?? 'atlas-default',
      modelRef: null, messages: [], createdAt: Date.now(), updatedAt: Date.now(),
    };
    void saveConversations([c, ...conversations]);
    setActiveConvId(c.id);
    setShowConvList(false);
    return c;
  }

  async function persistConv(updated: Conversation) {
    const list = conversations.map((c) => (c.id === updated.id ? updated : c));
    const withNew = list.some((c) => c.id === updated.id) ? list : [updated, ...list];
    await saveConversations(withNew.sort((a, b) => b.updatedAt - a.updatedAt));
  }

  async function send(textOverride?: string) {
    const text = (textOverride ?? draft).trim();
    if (!text || streaming) return;
    let conv = activeConv;
    if (!conv) {
      conv = {
        id: uid('conv'), title: text.slice(0, 48), assistantId: activeAssistant?.id ?? 'atlas-default',
        modelRef: null, messages: [], createdAt: Date.now(), updatedAt: Date.now(),
      };
      setActiveConvId(conv.id);
    }
    const userMsg: Message = {
      id: uid('msg'), role: 'user', content: text, ts: Date.now(),
      attachments: attachments.length ? attachments : undefined,
    };
    conv = { ...conv, messages: [...conv.messages, userMsg], updatedAt: Date.now() };
    if (conv.title === 'New conversation') conv.title = text.slice(0, 48);
    setDraft('');
    setAttachments([]);
    await persistConv(conv);

    if (!resolved) {
      setBanner('No model configured yet. Open Models → add a cloud provider (free key) or a local engine — ATLAS will not fake a reply.');
      setTab('models');
      return;
    }
    if (resolved.provider.encryptedKey && !vaultIsUnlocked() && !sessionKeys[resolved.provider.id]) {
      setBanner(`"${resolved.provider.name}" needs its saved API key. Unlock the vault in Settings (or re-enter the key).`);
      setTab('settings');
      return;
    }
    const apiKey = await getApiKey(resolved.provider);
    const assistantMsg: Message = {
      id: uid('msg'), role: 'assistant', content: '', ts: Date.now(),
      modelRef: `${resolved.provider.name} · ${resolved.modelId}`,
    };
    conv = { ...conv, messages: [...conv.messages, assistantMsg], updatedAt: Date.now() };
    await persistConv(conv);

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    try {
      const providerForCall: ProviderProfile = { ...resolved.provider, modelId: resolved.modelId };
      const updateAssistant = (content: string) => {
        const base = conv!;
        conv = { ...base, messages: base.messages.map((m) => (m.id === assistantMsg.id ? { ...m, content } : m)), updatedAt: Date.now() };
        setConversations((prev) => prev.map((c) => (c.id === base.id ? conv! : c)));
      };
      if (settings.mcpToolsInChat) {
        // Model-driven MCP loop: offer enabled servers' tools to the model,
        // confirm EVERY call with the user, feed results back (max 4 rounds).
        const enabledServers = mcpServers.filter((srv) => srv.enabled && mcpServerVerdict(srv).ok);
        if (!enabledServers.length) {
          throw new Error('MCP tools in chat is ON, but no MCP server is enabled. Open Tools → enable a server and tap Discover tools — or turn this off in Tools.');
        }
        const grouped: Array<{ server: McpServerConfig; tools: ReturnType<typeof parseToolDefs> }> = [];
        const discoverErrors: string[] = [];
        for (const server of enabledServers) {
          try {
            const defs = parseToolDefs(await mcpRpc(server, 'tools/list'));
            if (defs.length) grouped.push({ server, tools: defs });
          } catch (e) {
            discoverErrors.push(`${server.name}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (!grouped.length) {
          throw new Error(`No MCP tools could be discovered.${discoverErrors.length ? ` ${discoverErrors.join(' | ')}` : ''} Check the Tools tab, or turn MCP-in-chat off.`);
        }
        const { tools, byFunctionName } = buildOpenAiTools(grouped);
        const wire = toWireMessages(conv.messages.filter((m) => m.id !== assistantMsg.id), activeAssistant?.systemPrompt);
        const toolLog: string[] = [];
        let finalText = '';
        for (let round = 0; round <= 4; round++) {
          if (controller.signal.aborted) break;
          const res = await chatCompletionOnce({
            provider: providerForCall, apiKey, messages: wire,
            temperature: activeAssistant?.temperature,
            signal: controller.signal, timeoutMs: settings.requestTimeoutMs,
            tools: round < 4 ? tools : undefined,
          });
          if (!res.toolCalls.length) { finalText = res.content; break; }
          wire.push({ role: 'assistant', content: res.content || null, tool_calls: res.toolCalls });
          for (const call of res.toolCalls) {
            const target = byFunctionName.get(call.function.name);
            if (!target) {
              wire.push({ role: 'tool', tool_call_id: call.id, content: `Unknown tool "${call.function.name}".` });
              continue;
            }
            let args: Record<string, unknown> = {};
            try { args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>; } catch { args = {}; }
            const allowed = confirm(`MCP tool call requested by ${providerForCall.name} (${resolved.modelId})\n\nServer: ${target.server.name}\nTool: ${target.toolName}\nArguments: ${JSON.stringify(args)}\n\nAllow this call?`);
            let resultText: string;
            if (!allowed) {
              resultText = 'The user declined this tool call.';
              toolLog.push(`🚫 Declined ${target.toolName} on ${target.server.name}`);
            } else {
              try {
                resultText = parseToolCallText(await mcpCallTool(target.server, target.toolName, args));
                toolLog.push(`🔧 ${target.toolName} on ${target.server.name}`);
              } catch (e) {
                resultText = `Tool error: ${e instanceof Error ? e.message : String(e)}`;
                toolLog.push(`⚠️ ${target.toolName} on ${target.server.name} failed`);
              }
            }
            wire.push({ role: 'tool', tool_call_id: call.id, content: resultText.slice(0, 8000) });
          }
          updateAssistant(toolLog.join('\n') + '\n\n…');
          if (round === 4) finalText = res.content;
        }
        if (controller.signal.aborted && !finalText) finalText = '*(stopped)*';
        updateAssistant([...toolLog, finalText.trim()].filter(Boolean).join('\n\n') || '*(empty response from provider — try Regenerate)*');
      } else {
        for await (const acc of streamChat({
          provider: providerForCall,
          apiKey,
          messages: conv.messages.filter((m) => m.id !== assistantMsg.id),
          systemPrompt: activeAssistant?.systemPrompt,
          temperature: activeAssistant?.temperature,
          signal: controller.signal,
          timeoutMs: settings.requestTimeoutMs,
        })) {
          updateAssistant(acc);
        }
        if (!conv.messages.find((m) => m.id === assistantMsg.id)?.content) {
          updateAssistant('*(empty response from provider — try Regenerate)*');
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const partial = conv.messages.find((m) => m.id === assistantMsg.id)?.content ?? '';
      const suffix = controller.signal.aborted ? '\n\n*(stopped)*' : `\n\n⚠️ ${msg}`;
      conv = {
        ...conv,
        messages: conv.messages.map((m) =>
          m.id === assistantMsg.id ? { ...m, content: `${partial}${suffix}` } : m),
      };
    } finally {
      setStreaming(false);
      abortRef.current = null;
      await persistConv(conv);
    }
  }

  async function regenerate() {
    if (!activeConv || streaming) return;
    const msgs = [...activeConv.messages];
    if (msgs[msgs.length - 1]?.role === 'assistant') msgs.pop();
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    const trimmed: Conversation = { ...activeConv, messages: msgs };
    await persistConv(trimmed);
    setConversations((prev) => prev.map((c) => (c.id === trimmed.id ? trimmed : c)));
    void send(lastUser.content);
  }

  async function onFiles(files: FileList | null) {
    if (!files) return;
    const out: Attachment[] = [];
    for (const f of Array.from(files)) {
      const a: Attachment = { name: f.name, mime: f.type || 'unknown', size: f.size };
      if (f.type.startsWith('text/') || /\.(md|json|csv|txt|ts|tsx|js|py)$/i.test(f.name)) {
        try {
          a.textExcerpt = (await f.text()).slice(0, 8000);
        } catch { /* name-only attachment */ }
      }
      out.push(a);
    }
    setAttachments((prev) => [...prev, ...out]);
  }

  // ── render ──────────────────────────────────────────────────────────────
  return (
    <div className="flex h-dvh flex-col bg-atlas-bg text-atlas-text">
      <header className="border-b border-atlas-line bg-atlas-panel px-4 pt-[max(10px,env(safe-area-inset-top))] pb-2.5">
        <div className="mx-auto flex max-w-3xl items-center gap-2">
          <span className="text-xl font-black tracking-tight">ATLAS<span className="text-atlas-accent">·AI</span></span>
          <span
            className={`ml-auto rounded-full px-2.5 py-1 text-xs font-semibold ${online ? 'bg-atlas-good/20 text-atlas-good' : 'bg-atlas-warn/20 text-atlas-warn'}`}
          >{online ? '● Online' : '● Offline'}</span>
          {installEvt && (
            <button className={ghostCls} onClick={() => (installEvt as unknown as { prompt: () => void }).prompt()}>
              ⤓ Install app
            </button>
          )}
        </div>
        {banner && (
          <div className="mx-auto mt-2 flex max-w-3xl items-start gap-2 rounded-xl border border-atlas-warn/50 bg-atlas-warn/10 px-3 py-2 text-sm">
            <span className="flex-1">{banner}</span>
            <button aria-label="Dismiss" onClick={() => setBanner(null)} className="px-1">✕</button>
          </div>
        )}
      </header>

      <main className="scroll-thin mx-auto w-full max-w-3xl flex-1 overflow-y-auto px-3 pb-4 pt-3">
        {tab === 'chat' && (
          <ChatView
            conv={activeConv} conversations={conversations} convQuery={convQuery} setConvQuery={setConvQuery}
            showList={showConvList} setShowList={setShowConvList}
            assistants={assistants} activeAssistant={activeAssistant}
            onAssistant={(id) => setActiveAssistantId(id)}
            resolved={resolved} providers={providers}
            onModelRef={async (ref) => {
              if (activeConv) await persistConv({ ...activeConv, modelRef: ref || null });
              else setBanner('Start a message first — the model pin applies to the new conversation.');
            }}
            draft={draft} setDraft={setDraft} attachments={attachments} setAttachments={setAttachments}
            onFiles={onFiles} fileRef={fileRef} onSend={() => void send()} streaming={streaming}
            onStop={() => abortRef.current?.abort()} onRegenerate={() => void regenerate()}
            onNew={newConversation}
            onOpen={(id) => { setActiveConvId(id); setShowConvList(false); }}
            onDelete={async (id) => {
              await dbDelete('conversations', id);
              setConversations((prev) => prev.filter((c) => c.id !== id));
              if (activeConvId === id) setActiveConvId(null);
            }}
            onExport={(c) => download(`${c.title.replace(/[^\w-]+/g, '_')}.md`,
              `# ${c.title}\n\n` + c.messages.map((m) => `**${m.role}** · ${fmtTime(m.ts)}${m.modelRef ? ` · ${m.modelRef}` : ''}\n\n${m.content}`).join('\n\n---\n\n'), 'text/markdown')}
            messagesEndRef={messagesEndRef}
          />
        )}
        {tab === 'models' && (
          <ModelsView
            providers={providers} sessionKeys={sessionKeys} vaultOpen={vaultOpen} modelLists={modelLists}
            resolved={resolved} settings={settings}
            onSave={async (p, key) => {
              let saved = p;
              if (key) {
                setSessionKeys((prev) => ({ ...prev, [p.id]: key }));
                if (vaultIsUnlocked()) {
                  saved = { ...p, encryptedKey: await encryptSecret(key), hasEncryptedKey: true };
                } else {
                  saved = { ...p, encryptedKey: undefined, hasEncryptedKey: false };
                  setBanner(`Saved "${p.name}". Its key is kept for this session only (in memory), NOT stored — unlock the vault in Settings and re-save to persist it encrypted.`);
                }
              }
              await saveProviders([...providers.filter((x) => x.id !== saved.id), saved]);
            }}
            onDelete={async (id) => {
              await dbDelete('providers', id);
              await saveProviders(providers.filter((p) => p.id !== id));
            }}
            onTest={async (p) => {
              const key = await getApiKey(p);
              const r = await testProviderDetailed(p, key);
              const updated = { ...p, status: r.status, statusCheckedAt: Date.now() };
              await saveProviders(providers.map((x) => (x.id === p.id ? updated : x)));
              if (r.models.length) setModelLists((prev) => ({ ...prev, [p.id]: r.models }));
              const notListed = r.models.length && !r.models.includes(p.modelId)
                ? ` Note: configured model "${p.modelId}" was not in the returned list — pick the right one below.`
                : '';
              setBanner(`"${p.name}": ${r.message}${notListed}`);
            }}
            onDefault={async (ref) => void saveSettings({ ...settings, defaultModelRef: ref || null })}
            localModels={localModels}
            onAddLocal={async (items) => {
              const list = [...localModels, ...items];
              setLocalModels(list);
              for (const m of items) await dbPut('localModels', m);
            }}
            onDeleteLocal={async (id) => {
              await dbDelete('localModels', id);
              setLocalModels(localModels.filter((m) => m.id !== id));
            }}
          />
        )}
        {tab === 'apis' && (
          <ApisView
            entries={catalogue} importedAt={catalogueAt} online={online} allowPrivate={settings.allowPrivateEndpoints}
            onImport={async () => {
              try {
                const entries = await fetchCatalogue();
                await dbClear('catalogue');
                for (const e of entries) await dbPut('catalogue', e);
                const now = Date.now();
                await metaSet('catalogueAt', now);
                setCatalogue(entries);
                setCatalogueAt(now);
                setBanner(`Imported ${entries.length} APIs from api.publicapis.org.`);
              } catch (e) {
                setBanner(`Import failed (${e instanceof Error ? e.message : String(e)}). ${catalogue.length ? `Keeping the ${catalogue.length} cached entries from ${catalogueAt ? fmtTime(catalogueAt) : 'earlier'} — they still work offline.` : 'No cached catalogue yet; you can import a JSON file instead.'}`);
              }
            }}
            onImportFile={async (file) => {
              try {
                const entries = parseCataloguePayload(JSON.parse(await file.text()));
                if (!entries.length) throw new Error('No usable entries in that file.');
                await dbClear('catalogue');
                for (const e of entries) await dbPut('catalogue', e);
                const now = Date.now();
                await metaSet('catalogueAt', now);
                setCatalogue(entries);
                setCatalogueAt(now);
                setBanner(`Imported ${entries.length} APIs from ${file.name}.`);
              } catch (e) {
                setBanner(`File import failed: ${e instanceof Error ? e.message : String(e)}`);
              }
            }}
            onPing={async (entry) => {
              let availability: CatalogueEntry['availability'] = 'unverifiable';
              try {
                await fetch(entry.link, { mode: 'no-cors', signal: AbortSignal.timeout(8000) });
                availability = 'reachable';
              } catch {
                availability = 'unreachable';
              }
              const updated = { ...entry, availability, checkedAt: Date.now() };
              await dbPut('catalogue', updated);
              setCatalogue((prev) => prev.map((e) => (e.id === entry.id ? updated : e)));
            }}
          />
        )}
        {tab === 'tools' && (
          <ToolsView servers={mcpServers} onSave={saveMcp} setBanner={setBanner}
            mcpInChat={settings.mcpToolsInChat ?? false}
            onToggleMcpInChat={(v) => void saveSettings({ ...settings, mcpToolsInChat: v })} />
        )}
        {tab === 'assistants' && (
          <AssistantsView
            assistants={assistants} providers={providers} activeId={activeAssistant?.id}
            onSelect={setActiveAssistantId}
            onSave={async (a) => {
              const list = assistants.some((x) => x.id === a.id) ? assistants.map((x) => (x.id === a.id ? a : x)) : [...assistants, a];
              await saveAssistants(list);
            }}
            onDelete={async (id) => {
              await dbDelete('assistants', id);
              const list = assistants.filter((a) => a.id !== id);
              await saveAssistants(list);
              if (activeAssistantId === id && list[0]) setActiveAssistantId(list[0].id);
            }}
          />
        )}
        {tab === 'settings' && (
          <SettingsView
            settings={settings} onSettings={(s) => void saveSettings(s)}
            vaultOpen={vaultOpen} passphrase={passphrase} setPassphrase={setPassphrase}
            onUnlock={() => void unlockVault()} onLock={lockVault}
            onExportAll={async () => download('atlas-export.json', JSON.stringify({
              conversations, assistants, providers: providers.map(({ encryptedKey: _e, ...rest }) => rest),
              settings, catalogueCount: catalogue.length, exportedAt: new Date().toISOString(),
            }, null, 2))}
            onWipe={async () => {
              if (!confirm('Delete ALL ATLAS data on this device (chats, providers, catalogue)? This cannot be undone.')) return;
              await wipeAll();
              location.reload();
            }}
          />
        )}
      </main>

      <nav className="border-t border-atlas-line bg-atlas-panel pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto grid max-w-3xl grid-cols-6">
          {TABS.map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${tab === t.id ? 'text-atlas-accent' : 'text-atlas-dim'}`}>
              <span className="text-lg leading-none">{t.icon}</span>{t.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}

// ─── Chat ───────────────────────────────────────────────────────────────────
function ChatView(props: {
  conv: Conversation | null; conversations: Conversation[]; convQuery: string; setConvQuery: (s: string) => void;
  showList: boolean; setShowList: (b: boolean) => void;
  assistants: Assistant[]; activeAssistant: Assistant | null; onAssistant: (id: string) => void;
  resolved: ReturnType<typeof resolveModel>; providers: ProviderProfile[];
  onModelRef: (ref: string) => void;
  draft: string; setDraft: (s: string) => void;
  attachments: Attachment[]; setAttachments: (a: Attachment[]) => void;
  onFiles: (f: FileList | null) => void; fileRef: { current: HTMLInputElement | null };
  onSend: () => void; streaming: boolean; onStop: () => void; onRegenerate: () => void;
  onNew: () => void; onOpen: (id: string) => void; onDelete: (id: string) => void; onExport: (c: Conversation) => void;
  messagesEndRef: { current: HTMLDivElement | null };
}) {
  const {
    conv, conversations, convQuery, setConvQuery, showList, setShowList, assistants, activeAssistant,
    onAssistant, resolved, providers, onModelRef, draft, setDraft, attachments, setAttachments,
    onFiles, fileRef, onSend, streaming, onStop, onRegenerate, onNew, onOpen, onDelete, onExport, messagesEndRef,
  } = props;

  const filtered = conversations.filter((c) =>
    !convQuery || `${c.title} ${c.messages.map((m) => m.content).join(' ')}`.toLowerCase().includes(convQuery.toLowerCase()));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <button className={ghostCls} onClick={() => setShowList(!showList)}>☰ Chats ({conversations.length})</button>
        <button className={btnCls} onClick={onNew}>＋ New</button>
        {conv && <button className={ghostCls} onClick={() => onExport(conv)}>⭳ Export</button>}
      </div>

      {showList && (
        <section className="rounded-2xl border border-atlas-line bg-atlas-panel p-3">
          <input className={inputCls} placeholder="Search conversations…" value={convQuery} onChange={(e) => setConvQuery(e.target.value)} />
          <div className="mt-2 flex flex-col gap-1.5">
            {filtered.length === 0 && <p className="py-2 text-sm text-atlas-dim">No conversations found.</p>}
            {filtered.map((c) => (
              <div key={c.id} className={`flex items-center gap-1 rounded-xl px-2 py-1 ${c.id === conv?.id ? 'bg-atlas-panel2' : ''}`}>
                <button className="min-w-0 flex-1 py-2 text-left" onClick={() => onOpen(c.id)}>
                  <span className="block truncate text-sm font-semibold">{c.title}</span>
                  <span className="block text-xs text-atlas-dim">{c.messages.length} msgs · {fmtTime(c.updatedAt)}</span>
                </button>
                <button className="px-2 py-2 text-atlas-bad" aria-label="Delete conversation" onClick={() => { if (confirm('Delete this conversation?')) onDelete(c.id); }}>🗑</button>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className={labelCls}>Assistant</label>
          <select className={inputCls} value={activeAssistant?.id ?? ''} onChange={(e) => onAssistant(e.target.value)}>
            {assistants.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls}>Model for this chat</label>
          <select className={inputCls} value={conv?.modelRef ?? ''}
            onChange={(e) => onModelRef(e.target.value)}
            title={resolved ? `Resolved via ${resolved.source}: ${resolved.provider.name} · ${resolved.modelId}` : 'No provider configured'}>
            <option value="">Default ({resolved ? `${resolved.provider.name} · ${resolved.modelId}` : 'none set'})</option>
            {providers.map((p) => <option key={p.id} value={modelRefOf(p)}>{p.name} · {p.modelId}</option>)}
          </select>
        </div>
      </div>
      {resolved && (
        <p className="text-xs text-atlas-dim">
          Sending via <strong className="text-atlas-text">{resolved.provider.name} · {resolved.modelId}</strong> ({resolved.source})
          {resolved.provider.kind === 'local-engine' ? ' — local engine, works offline if it is running on this phone/LAN.' : ' — cloud, needs internet.'}
        </p>
      )}

      <section className="flex flex-col gap-3">
        {!conv || conv.messages.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-atlas-line p-5 text-center">
            <p className="text-2xl font-black">ATLAS<span className="text-atlas-accent">·AI</span></p>
            <p className="mt-2 text-sm text-atlas-dim">
              {resolved
                ? `Ask ${activeAssistant?.name ?? 'ATLAS'} anything. Replies stream from ${resolved.provider.name}.`
                : 'Add a model in the Models tab (a free Groq/OpenRouter key takes a minute), or connect a local engine. ATLAS never fakes a reply.'}
            </p>
          </div>
        ) : conv.messages.map((m) => (
          <article key={m.id} className={m.role === 'user' ? 'ml-8' : 'mr-2'}>
            <div className={`rounded-2xl px-3.5 py-3 ${m.role === 'user' ? 'bg-atlas-accent/20' : 'bg-atlas-panel border border-atlas-line'}`}>
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-atlas-dim">
                {m.role === 'user' ? 'You' : (m.modelRef ?? 'Assistant')} · {fmtTime(m.ts)}
              </p>
              {m.attachments?.map((a) => (
                <p key={a.name} className="mb-1 text-xs text-atlas-dim">📎 {a.name} ({Math.round(a.size / 1024)} KB{a.textExcerpt ? ', text included' : ', name only'})</p>
              ))}
              <div className="prose-atlas break-words text-[15px] leading-relaxed"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content || (streaming ? '…' : '')) }} />
            </div>
            {m.role === 'assistant' && m.content && (
              <button className="mt-1 px-2 py-1 text-xs text-atlas-dim"
                onClick={() => void navigator.clipboard?.writeText(m.content)}>⧉ Copy</button>
            )}
          </article>
        ))}
        <div ref={messagesEndRef} />
      </section>

      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {attachments.map((a) => (
            <span key={a.name} className="rounded-full border border-atlas-line bg-atlas-panel2 px-2.5 py-1 text-xs">
              📎 {a.name}
              <button className="ml-1.5" aria-label="Remove attachment"
                onClick={() => setAttachments(attachments.filter((x) => x.name !== a.name))}>✕</button>
            </span>
          ))}
        </div>
      )}

      <div className="flex items-end gap-2">
        <input ref={fileRef} type="file" multiple hidden
          accept="text/*,image/*,.md,.json,.csv,.py,.ts,.tsx,.js"
          onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />
        <button className={ghostCls} aria-label="Attach file" onClick={() => fileRef.current?.click()}>📎</button>
        <textarea
          className="max-h-36 min-h-[44px] flex-1 resize-y rounded-xl border border-atlas-line bg-atlas-panel px-3 py-2.5 text-[15px] outline-none focus:border-atlas-accent"
          rows={2} placeholder={activeAssistant ? `Message ${activeAssistant.name}…` : 'Message ATLAS…'}
          value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); } }}
        />
        {streaming ? (
          <button className="rounded-xl bg-atlas-bad px-4 py-2.5 font-semibold text-white min-h-[44px]" onClick={onStop}>Stop</button>
        ) : (
          <button className={btnCls} disabled={!draft.trim()} onClick={onSend}>Send</button>
        )}
      </div>
      {conv && conv.messages.some((m) => m.role === 'assistant') && !streaming && (
        <button className="self-start text-xs text-atlas-dim underline" onClick={onRegenerate}>↻ Regenerate last reply</button>
      )}
      <p className="text-[11px] text-atlas-dim">Attachments: text files are read on-device and included only when you press Send. Images are noted by name until a vision-capable provider is configured. Chats stay on this phone (IndexedDB) unless you export them.</p>
    </div>
  );
}

// ─── Models / providers ─────────────────────────────────────────────────────
function ModelsView(props: {
  providers: ProviderProfile[]; sessionKeys: Record<string, string>; vaultOpen: boolean;
  modelLists: Record<string, string[]>;
  resolved: ReturnType<typeof resolveModel>; settings: Settings;
  onSave: (p: ProviderProfile, key?: string) => Promise<void>;
  onDelete: (id: string) => void; onTest: (p: ProviderProfile) => void;
  onDefault: (ref: string) => void;
  localModels: LocalModel[];
  onAddLocal: (items: LocalModel[]) => Promise<void>;
  onDeleteLocal: (id: string) => void;
}) {
  const localFileRef = useRef<HTMLInputElement>(null);
  const [presetId, setPresetId] = useState('groq');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS[0].baseUrl);
  const [modelId, setModelId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [modelQueries, setModelQueries] = useState<Record<string, string>>({});
  const [formModels, setFormModels] = useState<string[]>([]);
  const [formMsg, setFormMsg] = useState('');
  const preset = PROVIDER_PRESETS.find((p) => p.id === presetId) ?? PROVIDER_PRESETS[0];

  const statusDot = (s: ProviderProfile['status']) =>
    s === 'online' ? 'text-atlas-good' : s === 'offline' ? 'text-atlas-bad' : 'text-atlas-dim';

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-bold">Models &amp; providers</h2>
      <p className="text-sm text-atlas-dim">
        Cloud models need a (usually free) API key. Local models run through an OpenAI-compatible engine on this
        phone or your Wi-Fi — a PWA cannot run GGUF files by itself (see Docs → Local inference). Switching models
        never deletes your chat history. ATLAS never switches provider silently.
      </p>

      <section className="flex flex-col gap-2">
        {props.providers.length === 0 && <p className="rounded-xl border border-dashed border-atlas-line p-4 text-sm text-atlas-dim">No providers yet — add one below.</p>}
        {props.providers.map((p) => (
          <div key={p.id} className="rounded-2xl border border-atlas-line bg-atlas-panel p-3.5">
            <div className="flex items-center gap-2">
              <strong className="min-w-0 flex-1 truncate">{p.name}</strong>
              <span className={`text-xs font-semibold ${statusDot(p.status)}`}>
                ● {p.status}{p.statusCheckedAt ? ` · ${fmtTime(p.statusCheckedAt)}` : ''}
              </span>
            </div>
            <p className="mt-1 break-all text-xs text-atlas-dim">{p.baseUrl} · model: {p.modelId}</p>
            <p className="mt-1 text-xs">
              {p.kind === 'local-engine' ? '🏠 Local engine (offline-capable)' : '☁ Cloud'}
              {' · '}
              {p.encryptedKey ? '🔒 key saved encrypted' : props.sessionKeys[p.id] ? '🔑 key held this session only' : '⚠ no key saved'}
            </p>
            {p.kind !== 'local-engine' && (
              <div className="mt-2">
                <label className={labelCls}>API key {p.encryptedKey || props.sessionKeys[p.id] ? '(update)' : ''}</label>
                <div className="flex gap-2">
                  <input className={`${inputCls} min-w-0 flex-1`} type="password" autoComplete="off" placeholder="Enter / update API key…"
                    value={keyDrafts[p.id] ?? ''}
                    onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))} />
                  <button className={ghostCls} disabled={!keyDrafts[p.id]}
                    onClick={async () => { await props.onSave(p, keyDrafts[p.id]); setKeyDrafts((prev) => ({ ...prev, [p.id]: '' })); }}>
                    Save key
                  </button>
                </div>
              </div>
            )}
            {props.modelLists[p.id]?.length ? (() => {
              const all = props.modelLists[p.id];
              const q = (modelQueries[p.id] ?? '').trim().toLowerCase();
              const filtered = q ? all.filter((m) => m.toLowerCase().includes(q)) : all;
              return (
                <div className="mt-2">
                  <label className={labelCls}>
                    Model ({all.length} listed{q ? `, ${filtered.length} match` : ''} — switching keeps your history)
                  </label>
                  {all.length > 20 && (
                    <input className={`${inputCls} mb-2`} autoComplete="off" placeholder="Filter models… e.g. free, llama, deepseek"
                      value={modelQueries[p.id] ?? ''}
                      onChange={(e) => setModelQueries((prev) => ({ ...prev, [p.id]: e.target.value }))} />
                  )}
                  <select className={inputCls} value={p.modelId}
                    onChange={(e) => void props.onSave({ ...p, modelId: e.target.value })}>
                    {!filtered.includes(p.modelId) && <option value={p.modelId}>{p.modelId} (configured)</option>}
                    {filtered.slice(0, 150).map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                  {filtered.length > 150 && <p className="mt-1 text-xs text-atlas-dim">Showing first 150 — refine the filter to narrow down.</p>}
                  {q && filtered.length === 0 && <p className="mt-1 text-xs text-atlas-warn">No listed model matches “{modelQueries[p.id]}”.</p>}
                </div>
              );
            })() : null}
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button className={ghostCls} onClick={() => props.onTest(p)}>Test connection</button>
              <button className={ghostCls} onClick={() => props.onDefault(modelRefOf(p))}>
                {props.settings.defaultModelRef === modelRefOf(p) ? '✓ Default model' : 'Make default'}
              </button>
              <button className="rounded-xl border border-atlas-bad/50 px-3 py-2 text-sm text-atlas-bad min-h-[44px]"
                onClick={() => { if (confirm(`Remove provider "${p.name}"?`)) props.onDelete(p.id); }}>Remove</button>
            </div>
          </div>
        ))}
      </section>

      <form className="flex flex-col gap-3 rounded-2xl border border-atlas-line bg-atlas-panel p-3.5"
        onSubmit={async (e) => {
          e.preventDefault();
          await props.onSave({
            id: uid('prov'), name: name.trim() || preset.name, kind: preset.kind,
            baseUrl: baseUrl.trim(), modelId: modelId.trim() || preset.modelHint,
            capabilities: ['streaming'], status: 'unknown',
          }, apiKey.trim() || undefined);
          setApiKey(''); setName(''); setModelId('');
        }}>
        <h3 className="font-bold">Add provider</h3>
        <div>
          <label className={labelCls}>Preset</label>
          <select className={inputCls} value={presetId} onChange={(e) => {
            setPresetId(e.target.value);
            const p = PROVIDER_PRESETS.find((x) => x.id === e.target.value);
            if (p) { setBaseUrl(p.baseUrl); setModelId(''); }
          }}>
            {PROVIDER_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <p className="mt-1 text-xs text-atlas-dim">{preset.note}</p>
        </div>
        <div><label className={labelCls}>Name (optional)</label>
          <input className={inputCls} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} placeholder={preset.name} /></div>
        <div><label className={labelCls}>Base URL</label>
          <input className={inputCls} required autoComplete="off" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} inputMode="url" /></div>
        <div><label className={labelCls}>Model ID</label>
          <input className={inputCls} list="atlas-model-ids" autoComplete="off" value={modelId} onChange={(e) => setModelId(e.target.value)} placeholder={preset.modelHint} />
          <datalist id="atlas-model-ids">{formModels.map((m) => <option key={m} value={m} />)}</datalist>
          <button type="button" className={`${ghostCls} mt-2`}
            onClick={async () => {
              try {
                const models = await fetchProviderModels(
                  { id: 'form-draft', name: preset.name, kind: preset.kind, baseUrl: baseUrl.trim(), modelId: modelId.trim() || preset.modelHint, capabilities: [], status: 'unknown' },
                  apiKey.trim() || undefined,
                );
                setFormModels(models);
                setFormMsg(models.length ? `Listed ${models.length} model(s) — start typing in Model ID to pick one.` : 'Endpoint reachable, but it listed no models.');
              } catch (e) {
                setFormMsg(`Could not list models: ${e instanceof Error ? e.message : String(e)}`);
              }
            }}>Fetch model list for this provider</button>
          {formMsg && <p className="mt-1 text-xs text-atlas-dim">{formMsg}</p>}
        </div>
        {preset.needsKey && (
          <div><label className={labelCls}>API key {props.vaultOpen ? '(saved encrypted 🔒)' : '(session-only until vault unlocked)'}</label>
            <input className={inputCls} type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" /></div>
        )}
        <button className={btnCls} type="submit">Add provider</button>
      </form>

      <section className="flex flex-col gap-2 rounded-2xl border border-atlas-line bg-atlas-panel p-3.5">
        <h3 className="font-bold">Local GGUF models (registry)</h3>
        <p className="text-sm text-atlas-dim">
          Register .gguf files you keep on this phone to record size, quantisation and a memory estimate for the
          Redmi's 6 GB RAM. <strong className="text-atlas-warn">Registering does not run a model</strong> — to chat
          with one, add it in a local engine (llama.cpp/Atomic Chat/LM Studio, or Termux on this phone) and add
          that engine as a provider above.
        </p>
        <input ref={localFileRef} type="file" accept=".gguf" multiple hidden
          onChange={async (e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (!files.length) return;
            await props.onAddLocal(files.map((f) => describeLocalModel(uid('lm'), f.name, f.size)));
          }} />
        <button className={ghostCls} onClick={() => localFileRef.current?.click()}>＋ Register .gguf file(s)…</button>
        {props.localModels.map((m) => (
          <div key={m.id} className="rounded-xl border border-atlas-line bg-atlas-panel2 p-3 text-sm">
            <div className="flex items-center gap-2">
              <strong className="min-w-0 flex-1 truncate">{m.fileName}</strong>
              <button className="px-2 py-1 text-atlas-bad" aria-label="Remove model" onClick={() => props.onDeleteLocal(m.id)}>🗑</button>
            </div>
            <p className="mt-1 text-xs text-atlas-dim">
              {(m.sizeBytes / 1e9).toFixed(2)} GB{m.paramsB ? ` · ~${m.paramsB}B params` : ' · params unknown from filename'}
              {m.quant ? ` · ${m.quant}` : ''} · est. RAM {m.estRamGB} GB
            </p>
            <p className="mt-0.5 text-xs">{m.fitsNote}</p>
          </div>
        ))}
        {props.localModels.length === 0 && <p className="text-xs text-atlas-dim">No local models registered yet.</p>}
      </section>

      {props.resolved && (
        <p className="text-xs text-atlas-dim">Router now: <strong className="text-atlas-text">{props.resolved.provider.name} · {props.resolved.modelId}</strong> via {props.resolved.source}.</p>
      )}
    </div>
  );
}

// ─── APIs catalogue ─────────────────────────────────────────────────────────
function ApisView(props: {
  entries: CatalogueEntry[]; importedAt: number | null; online: boolean; allowPrivate: boolean;
  onImport: () => void; onImportFile: (f: File) => void; onPing: (e: CatalogueEntry) => void;
}) {
  const [filter, setFilter] = useState<CatalogueFilter>({ query: '', category: 'all', auth: 'all', httpsOnly: false, cors: 'all' });
  const [spec, setSpec] = useState<ApiRequestSpec>({ url: '', method: 'GET', queryText: '', bodyText: '' });
  const [preview, setPreview] = useState<ReturnType<typeof previewRequest> | null>(null);
  const [runResult, setRunResult] = useState<ApiResult | null>(null);
  const [runBusy, setRunBusy] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const filtered = useMemo(() => filterCatalogue(props.entries, filter), [props.entries, filter]);
  const categories = useMemo(() => catalogueCategories(props.entries), [props.entries]);
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-lg font-bold">API catalogue</h2>
      <p className="text-sm text-atlas-dim">
        Source: <span className="text-atlas-text">api.publicapis.org/entries</span> (the data behind free-apis.github.io).
        Listed ≠ free, live, or unrestricted — check each provider. The last imported catalogue stays on this
        phone and is searchable offline.
      </p>
      <div className="flex flex-wrap gap-2">
        <button className={btnCls} onClick={props.onImport} disabled={!props.online}>
          {props.online ? '⭳ Import / refresh catalogue' : 'Offline — will use cache'}
        </button>
        <button className={ghostCls} onClick={() => fileRef.current?.click()}>Import JSON file</button>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) props.onImportFile(f); e.target.value = ''; }} />
      </div>
      <p className="text-xs text-atlas-dim">
        {props.entries.length} APIs cached{props.importedAt ? ` · imported ${fmtTime(props.importedAt)}` : ''}.
        {!props.online && ' You are offline — showing the cached catalogue.'}
      </p>


      <section className="flex flex-col gap-2.5 rounded-2xl border border-atlas-line bg-atlas-panel p-3.5">
        <h3 className="font-bold">Try an API call — you confirm first</h3>
        <p className="text-xs text-atlas-dim">
          Catalogue links are documentation pages, not ready endpoints. Compose a request, preview exactly where
          it will go (SSRF-checked), then run it. Responses are capped at 20k characters. No key is stored by this tool.
        </p>
        <div className="flex gap-2">
          <select className="w-28 shrink-0 rounded-xl border border-atlas-line bg-atlas-panel px-2 py-2.5 text-[15px]"
            value={spec.method} onChange={(e) => { setSpec({ ...spec, method: e.target.value as ApiRequestSpec['method'] }); setPreview(null); }}>
            {HTTP_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <input className={inputCls} placeholder="https://api.example.com/v1/endpoint" value={spec.url} inputMode="url"
            onChange={(e) => { setSpec({ ...spec, url: e.target.value }); setPreview(null); }} />
        </div>
        <input className={inputCls} placeholder="Query e.g. q=owls&count=3 (optional)" value={spec.queryText ?? ''}
          onChange={(e) => { setSpec({ ...spec, queryText: e.target.value }); setPreview(null); }} />
        {spec.method !== 'GET' && spec.method !== 'DELETE' && (
          <textarea className={inputCls} rows={3} placeholder='JSON body e.g. {"hello":"world"}' value={spec.bodyText ?? ''}
            onChange={(e) => { setSpec({ ...spec, bodyText: e.target.value }); setPreview(null); }} />
        )}
        <div className="flex gap-2">
          <button className={ghostCls} onClick={() => setPreview(previewRequest(spec, props.allowPrivate))}>Preview request</button>
          <button className={btnCls} disabled={!preview?.ok || runBusy}
            onClick={async () => {
              setRunBusy(true); setRunError(null); setRunResult(null);
              try { setRunResult(await runApiRequest(spec, { allowPrivate: props.allowPrivate })); }
              catch (e) { setRunError(e instanceof Error ? e.message : String(e)); }
              finally { setRunBusy(false); }
            }}>{runBusy ? 'Running…' : '▶ Run request'}</button>
        </div>
        {preview && (
          preview.ok
            ? <p className="break-all text-xs text-atlas-good">Will call: {preview.finalUrl}</p>
            : <p className="text-xs text-atlas-bad">Blocked: {preview.reason}</p>
        )}
        {runError && <p className="text-xs text-atlas-bad">Error: {runError}</p>}
        {runResult && (
          <div className="rounded-xl border border-atlas-line bg-atlas-panel2 p-3">
            <p className="text-xs font-semibold">HTTP {runResult.status} {runResult.ok ? '' : '(error status)'} {runResult.contentType}</p>
            <pre className="scroll-thin mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{runResult.text}</pre>
          </div>
        )}
      </section>

      <input className={inputCls} placeholder="Search APIs…" value={filter.query}
        onChange={(e) => setFilter({ ...filter, query: e.target.value })} />
      <div className="grid grid-cols-2 gap-2">
        <select className={inputCls} value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })}>
          <option value="all">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select className={inputCls} value={filter.auth} onChange={(e) => setFilter({ ...filter, auth: e.target.value })}>
          <option value="all">Any auth</option><option value="none">No auth</option>
          <option value="apiKey">API key</option><option value="OAuth">OAuth</option><option value="any">Auth required</option>
        </select>
        <select className={inputCls} value={filter.cors} onChange={(e) => setFilter({ ...filter, cors: e.target.value })}>
          <option value="all">Any CORS</option><option value="yes">CORS: yes</option>
          <option value="no">CORS: no</option><option value="unknown">CORS: unknown</option>
        </select>
        <label className="flex min-h-[44px] items-center gap-2 rounded-xl border border-atlas-line bg-atlas-panel px-3 text-sm">
          <input type="checkbox" checked={!!filter.httpsOnly} onChange={(e) => setFilter({ ...filter, httpsOnly: e.target.checked })} />
          HTTPS only
        </label>
      </div>
      <p className="text-xs text-atlas-dim">{filtered.length} shown</p>

      <div className="flex flex-col gap-2">
        {filtered.slice(0, 150).map((e) => (
          <article key={e.id} className="rounded-2xl border border-atlas-line bg-atlas-panel p-3.5">
            <div className="flex items-start gap-2">
              <strong className="min-w-0 flex-1">{e.api}</strong>
              <span className="rounded-full bg-atlas-panel2 px-2 py-0.5 text-[11px] text-atlas-dim">{e.category}</span>
            </div>
            {e.description && <p className="mt-1 text-sm text-atlas-dim">{e.description}</p>}
            <p className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
              <span className="rounded-full border border-atlas-line px-2 py-0.5">{e.auth ? `🔑 ${e.auth}` : '🔓 No auth'}</span>
              <span className="rounded-full border border-atlas-line px-2 py-0.5">{e.https ? '🔒 HTTPS' : '⚠ HTTP only'}</span>
              <span className="rounded-full border border-atlas-line px-2 py-0.5">CORS: {e.cors}</span>
              {e.availability && <span className="rounded-full border border-atlas-line px-2 py-0.5">
                {e.availability === 'reachable' ? '● reachable' : e.availability === 'unreachable' ? '● unreachable' : '● unverifiable'}
                {e.checkedAt ? ` · ${fmtTime(e.checkedAt)}` : ''}
              </span>}
            </p>
            <div className="mt-2 flex gap-2">
              <a className="rounded-xl border border-atlas-line px-3 py-2 text-sm text-atlas-accent min-h-[44px] flex items-center"
                href={e.link} target="_blank" rel="noopener noreferrer">Docs ↗</a>
              <button className={ghostCls} onClick={() => props.onPing(e)}>Check availability</button>
              <button className={ghostCls} onClick={() => { setSpec((prev) => ({ ...prev, url: e.link })); setPreview(null); }}>Use as base URL ↑</button>
            </div>
          </article>
        ))}
        {props.entries.length === 0 && (
          <p className="rounded-xl border border-dashed border-atlas-line p-4 text-sm text-atlas-dim">
            No catalogue yet. Tap “Import / refresh catalogue” when online, or import a JSON file.
          </p>
        )}
      </div>
    </div>
  );
}

// ─── MCP tools ─────────────────────────────────────────────────────────────────
function ToolsView(props: {
  servers: McpServerConfig[]; onSave: (s: McpServerConfig[]) => Promise<void>; setBanner: (s: string) => void;
  mcpInChat: boolean; onToggleMcpInChat: (v: boolean) => void;
}) {
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<McpServerConfig['transport']>('http');
  const [url, setUrl] = useState('');

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-lg font-bold">MCP tools</h2>
      <p className="text-sm text-atlas-dim">
        Model Context Protocol servers extend ATLAS with tools. HTTP/SSE servers can connect from this phone;
        STDIO servers cannot run in a browser — put them behind an HTTP bridge on your LAN (the app will say so).
        Nothing runs unless you enable the server here, discover its tools, and confirm each call below.
      </p>
      <section className="rounded-2xl border border-atlas-line bg-atlas-panel p-3.5">
        <label className="flex items-start gap-2 text-sm font-semibold">
          <input type="checkbox" className="mt-1" checked={props.mcpInChat}
            onChange={(e) => props.onToggleMcpInChat(e.target.checked)} />
          Let the chat model call these tools
        </label>
        <p className="mt-1 text-sm text-atlas-dim">
          When ON, ATLAS offers enabled servers' tools to the model during chat and you confirm <strong>every</strong> tool
          call before it runs (max 4 rounds, results are shown in the reply). Needs a tool-calling-capable model;
          if the model or server can't, the chat says so instead of faking it. Manual calls below always stay available.
        </p>
      </section>
      {props.servers.map((s) => {
        const verdict = mcpServerVerdict(s);
        return (
          <div key={s.id} className="rounded-2xl border border-atlas-line bg-atlas-panel p-3.5">
            <div className="flex items-center gap-2">
              <strong className="min-w-0 flex-1 truncate">{s.name}</strong>
              <span className="rounded-full bg-atlas-panel2 px-2 py-0.5 text-[11px]">{s.transport.toUpperCase()}</span>
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={s.enabled}
                  onChange={(e) => void props.onSave(props.servers.map((x) => x.id === s.id ? { ...x, enabled: e.target.checked } : x))} />
                Enabled
              </label>
            </div>
            {s.url && <p className="mt-1 break-all text-xs text-atlas-dim">{s.url}</p>}
            {!verdict.ok && <p className="mt-1.5 text-xs text-atlas-warn">⚠ {verdict.reason}</p>}
            {s.discoveredTools.length > 0 && (
              <p className="mt-1.5 text-xs text-atlas-dim">Tools: {s.discoveredTools.join(', ')}</p>
            )}
            {s.lastError && <p className="mt-1 text-xs text-atlas-bad">{s.lastError}</p>}
            <div className="mt-2 flex gap-2">
              <button className={ghostCls} disabled={!verdict.ok}
                onClick={async () => {
                  try {
                    const list = await mcpRpc(s, 'tools/list');
                    const tools = parseToolNames(list);
                    await props.onSave(props.servers.map((x) => x.id === s.id ? { ...x, discoveredTools: tools, lastError: undefined } : x));
                    props.setBanner(`"${s.name}" reports ${tools.length} tool(s): ${tools.join(', ') || '(none listed)'}`);
                  } catch (e) {
                    const err = e instanceof Error ? e.message : String(e);
                    await props.onSave(props.servers.map((x) => x.id === s.id ? { ...x, lastError: err } : x));
                  }
                }}>Discover tools</button>
              <button className="rounded-xl border border-atlas-bad/50 px-3 py-2 text-sm text-atlas-bad min-h-[44px]"
                onClick={() => void props.onSave(props.servers.filter((x) => x.id !== s.id))}>Remove</button>
            </div>
            {verdict.ok && s.discoveredTools.length > 0 && <McpCallBox server={s} />}
          </div>
        );
      })}
      {props.servers.length === 0 && <p className="rounded-xl border border-dashed border-atlas-line p-4 text-sm text-atlas-dim">No MCP servers yet.</p>}

      <form className="flex flex-col gap-3 rounded-2xl border border-atlas-line bg-atlas-panel p-3.5"
        onSubmit={async (e) => {
          e.preventDefault();
          await props.onSave([...props.servers, {
            id: uid('mcp'), name: name.trim() || 'MCP server', transport,
            url: transport === 'stdio' ? undefined : url.trim() || undefined,
            enabled: true, discoveredTools: [],
          }]);
          setName(''); setUrl('');
        }}>
        <h3 className="font-bold">Add MCP server</h3>
        <div><label className={labelCls}>Name</label>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Files (local bridge)" /></div>
        <div><label className={labelCls}>Transport</label>
          <select className={inputCls} value={transport} onChange={(e) => setTransport(e.target.value as McpServerConfig['transport'])}>
            <option value="http">HTTP (JSON-RPC)</option>
            <option value="sse">SSE</option>
            <option value="stdio">STDIO (needs local bridge — not runnable in browser)</option>
          </select></div>
        {transport !== 'stdio' && (
          <div><label className={labelCls}>Server URL</label>
            <input className={inputCls} required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://192.168.1.50:4000/mcp" inputMode="url" /></div>
        )}
        <button className={btnCls} type="submit">Add server</button>
      </form>
    </div>
  );
}

function McpCallBox({ server }: { server: McpServerConfig }) {
  const [tool, setTool] = useState(server.discoveredTools[0] ?? '');
  const [argsText, setArgsText] = useState('{}');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<string | null>(null);
  return (
    <div className="mt-3 rounded-xl border border-atlas-line bg-atlas-panel2 p-3">
      <p className="text-xs font-semibold">Call a tool — confirm before it runs</p>
      <div className="mt-2 flex flex-col gap-2">
        <select className={inputCls} value={tool} onChange={(e) => setTool(e.target.value)}>
          {server.discoveredTools.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <textarea className={inputCls} rows={3} value={argsText} onChange={(e) => setArgsText(e.target.value)}
          placeholder='Arguments JSON e.g. {"path":"/notes.txt"}' />
        <button className={btnCls} disabled={busy || !tool || !server.enabled}
          onClick={async () => {
            let args: Record<string, unknown>;
            try { args = JSON.parse(argsText || '{}') as Record<string, unknown>; }
            catch { setOut('⚠️ Arguments must be valid JSON object.'); return; }
            setBusy(true); setOut(null);
            try {
              const result = await mcpCallTool(server, tool, args);
              setOut(parseToolCallText(result));
            } catch (e) {
              setOut(`⚠️ ${e instanceof Error ? e.message : String(e)}`);
            } finally { setBusy(false); }
          }}>{busy ? 'Calling…' : `▶ Call ${tool || 'tool'} on ${server.name}`}</button>
        {!server.enabled && <p className="text-xs text-atlas-warn">Server is disabled — enable it above to call tools.</p>}
        {out && <pre className="scroll-thin max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-atlas-panel p-2.5 text-xs">{out}</pre>}
      </div>
    </div>
  );
}

// ─── Assistants ─────────────────────────────────────────────────────────────
function AssistantsView(props: {
  assistants: Assistant[]; providers: ProviderProfile[]; activeId?: string;
  onSelect: (id: string) => void; onSave: (a: Assistant) => Promise<void>; onDelete: (id: string) => void;
}) {
  const blank = () => createAssistant();
  const [editing, setEditing] = useState<Assistant>(blank);

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-lg font-bold">Assistants</h2>
      <p className="text-sm text-atlas-dim">Each assistant has its own instructions, optional pinned model, and temperature. ATLAS (built-in) is the research assistant.</p>
      {props.assistants.map((a) => (
        <div key={a.id} className={`rounded-2xl border p-3.5 ${a.id === props.activeId ? 'border-atlas-accent bg-atlas-panel2' : 'border-atlas-line bg-atlas-panel'}`}>
          <div className="flex items-center gap-2">
            <strong className="min-w-0 flex-1 truncate">{a.name}{a.builtin ? ' · built-in' : ''}</strong>
            {a.id === props.activeId && <span className="text-xs text-atlas-accent font-semibold">Active in Chat</span>}
          </div>
          {a.description && <p className="mt-1 text-sm text-atlas-dim">{a.description}</p>}
          <p className="mt-1 text-xs text-atlas-dim">
            Model: {a.modelRef ?? 'follow chat/default'} · Temp {a.temperature}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className={ghostCls} onClick={() => props.onSelect(a.id)}>Use in Chat</button>
            <button className={ghostCls} onClick={() => setEditing(a)}>Edit</button>
            {!a.builtin && (
              <button className="rounded-xl border border-atlas-bad/50 px-3 py-2 text-sm text-atlas-bad min-h-[44px]"
                onClick={() => { if (confirm(`Delete assistant "${a.name}"?`)) props.onDelete(a.id); }}>Delete</button>
            )}
          </div>
        </div>
      ))}

      <form className="flex flex-col gap-3 rounded-2xl border border-atlas-line bg-atlas-panel p-3.5"
        onSubmit={async (e) => { e.preventDefault(); await props.onSave(editing); setEditing(blank()); }}>
        <h3 className="font-bold">{props.assistants.some((a) => a.id === editing.id) ? 'Edit assistant' : 'Create assistant'}</h3>
        <div><label className={labelCls}>Name</label>
          <input className={inputCls} required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></div>
        <div><label className={labelCls}>Description</label>
          <input className={inputCls} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></div>
        <div><label className={labelCls}>System prompt</label>
          <textarea className={inputCls} rows={5} value={editing.systemPrompt} onChange={(e) => setEditing({ ...editing, systemPrompt: e.target.value })} /></div>
        <div><label className={labelCls}>Pinned model (optional)</label>
          <select className={inputCls} value={editing.modelRef ?? ''} onChange={(e) => setEditing({ ...editing, modelRef: e.target.value || null })}>
            <option value="">Follow chat / default</option>
            {props.providers.map((p) => <option key={p.id} value={modelRefOf(p)}>{p.name} · {p.modelId}</option>)}
          </select></div>
        <div>
          <label className={labelCls}>Temperature: {editing.temperature.toFixed(1)}</label>
          <input type="range" min={0} max={2} step={0.1} className="w-full accent-[#5b8cff]"
            value={editing.temperature} onChange={(e) => setEditing({ ...editing, temperature: Number(e.target.value) })} />
        </div>
        <div className="flex gap-2">
          <button className={btnCls} type="submit">Save assistant</button>
          <button className={ghostCls} type="button" onClick={() => setEditing(blank())}>New blank</button>
        </div>
      </form>
    </div>
  );
}

// ─── Settings ───────────────────────────────────────────────────────────────
function SettingsView(props: {
  settings: Settings; onSettings: (s: Settings) => void;
  vaultOpen: boolean; passphrase: string; setPassphrase: (s: string) => void;
  onUnlock: () => void; onLock: () => void; onExportAll: () => void; onWipe: () => void;
}) {
  const { settings, onSettings } = props;
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-bold">Settings</h2>

      <section className="rounded-2xl border border-atlas-line bg-atlas-panel p-3.5 flex flex-col gap-3">
        <h3 className="font-bold">🔒 Credential vault</h3>
        <p className="text-sm text-atlas-dim">
          Your passphrase encrypts provider API keys on this device (AES-GCM + PBKDF2). Keys are never stored in
          plaintext and never sent to a model. Without a passphrase, keys live in memory for this session only.
          <strong className="text-atlas-warn"> If you forget the passphrase, saved keys cannot be recovered — you would re-enter them.</strong>
        </p>
        {props.vaultOpen ? (
          <div className="flex items-center gap-2">
            <span className="flex-1 text-sm text-atlas-good font-semibold">● Vault unlocked (this session)</span>
            <button className={ghostCls} onClick={props.onLock}>Lock vault</button>
          </div>
        ) : (
          <div className="flex gap-2">
            <input className={inputCls} type="password" autoComplete="off" placeholder="Passphrase (min 6 chars)"
              value={props.passphrase} onChange={(e) => props.setPassphrase(e.target.value)} />
            <button className={btnCls} onClick={props.onUnlock}>Unlock / set</button>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-atlas-line bg-atlas-panel p-3.5 flex flex-col gap-3">
        <h3 className="font-bold">Appearance &amp; requests</h3>
        <div><label className={labelCls}>Theme</label>
          <select className={inputCls} value={settings.theme}
            onChange={(e) => onSettings({ ...settings, theme: e.target.value as Settings['theme'] })}>
            <option value="dark">Dark</option><option value="light">Light</option><option value="system">System (applies on restart)</option>
          </select></div>
        <div><label className={labelCls}>Request timeout (seconds)</label>
          <input className={inputCls} type="number" min={15} max={600} value={Math.round(settings.requestTimeoutMs / 1000)}
            onChange={(e) => onSettings({ ...settings, requestTimeoutMs: Math.max(15, Number(e.target.value) || 120) * 1000 })} /></div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={settings.allowPrivateEndpoints}
            onChange={(e) => onSettings({ ...settings, allowPrivateEndpoints: e.target.checked })} />
          Allow private/LAN endpoints (needed for local engines; metadata hosts stay blocked)
        </label>
      </section>

      <section className="rounded-2xl border border-atlas-line bg-atlas-panel p-3.5 flex flex-col gap-2">
        <h3 className="font-bold">Your data</h3>
        <p className="text-sm text-atlas-dim">
          No account needed — everything lives in this browser's IndexedDB. Cloud sync is optional and off by
          default (planned via Supabase/Cloudflare in a later phase). Exported backups exclude API keys.
        </p>
        <div className="flex flex-wrap gap-2">
          <button className={ghostCls} onClick={props.onExportAll}>⭳ Export all data (JSON)</button>
          <button className="rounded-xl border border-atlas-bad/50 px-3 py-2 text-sm text-atlas-bad min-h-[44px]" onClick={props.onWipe}>Delete all ATLAS data</button>
        </div>
      </section>

      <section className="rounded-2xl border border-atlas-line bg-atlas-panel p-3.5 text-sm text-atlas-dim flex flex-col gap-1.5">
        <h3 className="font-bold text-atlas-text">About ATLAS AI v1.0</h3>
        <p>Built cloud-only for Xiaomi Redmi Note 10 Pro. PWA: install via browser menu → “Install app / Add to Home screen”.</p>
        <p>Offline: chats, API catalogue, assistants &amp; settings work; cloud models and catalogue refresh need internet. Local-engine models work offline while the engine runs.</p>
        <p>Tracking: Linear project “ATLAS AI” (IAN-73…IAN-84). Docs: ARCHITECTURE · LOCAL_INFERENCE · ANDROID · TESTING in the GitHub repo.</p>
      </section>
    </div>
  );
}

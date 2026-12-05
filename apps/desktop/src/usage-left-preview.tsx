// Actual composer and settings cards; account readings and context are local fixtures.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatSurface, UsageCard, providersForConfig, type GyroConfig, type ProviderId, type ProviderLedgerSummary, type ProviderUsageWindow, type SessionEvent } from "@gyro-dev/ui";
import "@gyro-dev/ui/styles.css";

const empty: GyroConfig = { commandProfiles: [], modelProviders: [], requireCommandApproval: true, requireFileEditApproval: true, telemetryEnabled: false };
const config: GyroConfig = { ...empty, selectedProviderId:"openai", modelProviders:providersForConfig(empty).filter(p => p.id === "openai" || p.id === "deepseek").map(p => ({ ...p, enabled:true, authStatus:"connected", ...(p.id === "openai" ? { defaultModelId:"gpt-6.1-sol" } : {}) })) };
const scenes: Record<string, { used?: number; status?: ProviderUsageWindow["status"]; context: number; unknownContext?: boolean; estimated?: boolean; quota?: boolean; windows?: (resetsAt: string) => ProviderUsageWindow[]; modelLabel?: string; providerId?: ProviderId; modelId?: string; heavyDay?: boolean; budget?: boolean }> = {
  quota: { used:1, context:234_000, quota:true },
  reported: { used:46, context:32_000 },
  twoWindows: {
    context: 194_000,
    windows: (resetsAt) => [
      { id: "five-hour", label: "5-hour window", usedPercent: 38, status: "ok", resetsAt: new Date(Date.now() + 2.5 * 3600_000).toISOString() },
      { id: "weekly", label: "Weekly window", usedPercent: 16, status: "ok", resetsAt },
    ],
  },
  multiPool: {
    context: 194_000,
    modelLabel: "Gemini 4 Neon",
    windows: (resetsAt) => [
      { id: "gemini-5h", label: "5-hour · Gemini", usedPercent: 25, status: "ok", resetsAt: new Date(Date.now() + 2.68 * 3600_000).toISOString() },
      { id: "gemini-weekly", label: "Weekly · Gemini", usedPercent: 7, status: "ok", resetsAt },
      { id: "3p-5h", label: "5-hour · Claude & GPT", usedPercent: 0, status: "ok", resetsAt: new Date(Date.now() + 1.9 * 3600_000).toISOString() },
      { id: "3p-weekly", label: "Weekly · Claude & GPT", usedPercent: 0, status: "ok", resetsAt },
    ],
  },
  nearlyEmpty: { used:99.6, context:474_900 },
  windowFull: { used:25, context:475_000, estimated:true },
  exhausted: { status:"exhausted", context:475_000 },
  unknown: { context:32_000, unknownContext:true },
  full: { used:0, context:0 },
  planNoLimits: { context:73_500, heavyDay:true, windows:() => [] },
  planBudget: { context:73_500, heavyDay:true, budget:true, windows:() => [] },
  apiKey: { context:73_500, heavyDay:true, windows:() => [], providerId:"deepseek", modelId:"deepseek-flash", modelLabel:"DeepSeek V4.1 Flash" },
};
function Preview() {
  const [scene, setScene] = useState(new URLSearchParams(location.search).get("scene") ?? "reported");
  const [light, setLight] = useState(new URLSearchParams(location.search).get("theme") !== "dark");
  const [draft, setDraft] = useState("");
  const [inspect, setInspect] = useState(false);
  document.documentElement.dataset.theme = light ? "light" : "dark";
  const state = scenes[scene]!;
  const resetsAt = new Date(Date.now() + 6 * 86400_000).toISOString();
  const windows: ProviderUsageWindow[] = state.windows
    ? state.windows(resetsAt)
    : [{ id:"weekly",label:"Weekly window",usedPercent:state.used,status:state.status,resetsAt }];
  const modelId = state.modelId ?? (state.unknownContext ? "unknown-model" : "gpt-6.1-sol");
  const providerId: ProviderId = state.providerId ?? (state.unknownContext ? "custom:fixture" : "openai");
  const spend = { calls:9, inputTokens:20_000_000, outputTokens:0, cachedInputTokens:0, reasoningTokens:0, totalTokens:20_000_000, byOrigin:[] } as unknown as ProviderLedgerSummary["week"];
  const ledger: ProviderLedgerSummary = { providerId, dailyReferenceTokens:2_000_000, fiveHour:spend, day:spend, week:spend, ...(state.budget ? { budget:{ providerId,usedTokens:20_000_000,maxTokens:100_000_000,percent:20,level:"ok" as const,windowHours:168,windowResetsAt:resetsAt,hasEstimates:false } } : {}) };
  const events: SessionEvent[] = [{ id:"fixture-reply",sessionId:"capacity-fixture",turnId:"fixture-turn",kind:"assistant-message",createdAt:new Date().toISOString(),message:"Capacity fixture. Plan readings and context counts are simulated.",payload:{providerId,modelId,contextUsage:{inputTokens:state.context,outputTokens:0,totalTokens:state.context,...(state.estimated ? {estimated:true} : {}),...(state.unknownContext ? {} : {modelContextWindow:475_000})}} }];
  if (state.quota) {
    events.unshift({ id:"fixture-user",sessionId:"capacity-fixture",turnId:"fixture-turn",kind:"user-message",createdAt:new Date(Date.now()-1_000).toISOString(),message:"Continue",payload:{} });
    events.push({ id:"fixture-quota",sessionId:"capacity-fixture",turnId:"fixture-turn",kind:"system-event",createdAt:new Date().toISOString(),message:"Quota exceeded. Check your plan and billing details.",payload:{kind:"provider-status",providerId,modelId,status:"failed",error:"Quota exceeded. Check your plan and billing details.",recoveryKind:"retry",recoveryMessage:"Retry the message. Gyro will preserve the conversation context."} });
  }
  return <main className={`usage-preview${inspect ? " is-inspecting" : ""}`}>
    <style>{`
      html,body,#root { height:100%; }
      .usage-preview { height:100dvh;display:grid;grid-template-rows:auto minmax(0,1fr);background:var(--gyro-app);color:var(--gyro-text);font-family:var(--gyro-font-sans); }
      .usage-preview *, .usage-preview *::before, .usage-preview *::after { animation:none !important;transition:none !important; }
      .usage-preview > header { display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:14px 18px;border-bottom:1px solid var(--gyro-border);font-size:12px; }
      .usage-preview > header strong { margin-right:auto; }
      .usage-preview > header button, .usage-preview > header select { font:inherit;color:inherit;border:1px solid var(--gyro-border);background:var(--gyro-pane);border-radius:6px;padding:6px 10px; }
      .usage-preview-content { display:grid;grid-template-columns:340px minmax(0,1fr);min-height:0; }
      .usage-preview-cards { padding:24px;overflow:auto;display:grid;align-content:start;gap:22px;border-right:1px solid var(--gyro-border); }
      .usage-preview-cards h2 { margin:0;font-size:13px; }
      .usage-preview-cards p { margin:0;color:var(--gyro-muted);font-size:12px; }
      .usage-preview-chat { min-height:0;min-width:0;position:relative; }
      .usage-preview-chat > .gyro-chat-surface { height:100%; }
      .usage-preview.is-inspecting .gyro-composer-context-tooltip { opacity:1;pointer-events:auto;visibility:visible;transform:none; }
      @media(max-width:800px) { .usage-preview-content { grid-template-columns:260px minmax(0,1fr); } .usage-preview-cards { padding:14px; } }
    `}</style>
    <header>
      <strong>Usage left · context used · actual components / fixture readings</strong>
      <select aria-label="Capacity scenario" value={scene} onChange={e => {setScene(e.target.value);setDraft("");}}>
        <option value="quota">Quota rejected · 99% weekly left</option>
        <option value="reported">Weekly only (full width) · 54% left</option>
        <option value="twoWindows">5-hour + Weekly (2-up)</option>
        <option value="multiPool">Multi-pool (Gemini + Claude &amp; GPT)</option>
        <option value="nearlyEmpty">Nearly empty</option><option value="windowFull">Window full · 75% plan left</option><option value="exhausted">Exhausted, no percentage</option><option value="unknown">Unknown limits</option><option value="full">Full allowance</option>
        <option value="planNoLimits">Subscription · heavy day, no limits reported</option><option value="planBudget">Subscription · ahead of token budget</option><option value="apiKey">API key · heavy day, no plan</option>
      </select>
      <button onClick={() => setInspect(!inspect)}>Inspect composer meter</button>
      <button onClick={() => setLight(!light)}>{light ? "Dark theme" : "Light theme"}</button>
    </header>
    <div className="usage-preview-content">
      <section className="usage-preview-cards" aria-label="Settings usage fixtures">
        <h2>Settings · bars</h2><UsageCard window={windows[0]} visualization="bars" />
        <h2>Settings · wheels</h2><UsageCard window={windows[0]} visualization="wheels" />
        <p>Plan usage shows what is left. Context shows tokens used. Unknown levels stay unmeasured.</p>
      </section>
      <section className="usage-preview-chat" aria-label="Composer usage fixture">
        <ChatSurface key={scene} events={events} config={config} draft={draft} onDraftChange={setDraft} onSend={() => undefined}
          sessionModel={{providerId,modelId,modelLabel:state.modelLabel ?? (state.unknownContext ? "Unknown model" : "GPT-6.1 Sol")}}
          providerUsageByProvider={{ [providerId]: {providerId,status:"available" as const,windows,fetchedAt:new Date().toISOString()} }}
          dailyPaceWarning={Boolean(state.heavyDay)} providerLedgerById={{ [providerId]: ledger }} shellReady />
      </section>
    </div>
  </main>;
}
if (import.meta.env.DEV) createRoot(document.getElementById("root")!).render(<Preview />);

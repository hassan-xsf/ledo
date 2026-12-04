// Service worker: opens the side panel on toolbar click, keeps polling in-flight builds
// (even with the panel closed) and notifies when a demo is ready.
import { call, ApiError } from "./api";
import { getStore, removeBuild } from "./storage";
import { IN_PROGRESS, isOfferUrl, type LeadCard } from "./types";
import type { DmSent, LeadUpdate } from "./dm";

const ALARM = "ledo-builds";

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  sync();
});
chrome.runtime.onStartup.addListener(sync);
chrome.storage.onChanged.addListener((changes) => {
  if (changes.builds || changes.on || changes.auth || changes.disabled) sync();
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) poll();
});

/** Alarm runs only while there is something to poll and Ledo mode is on. */
async function sync() {
  const s = await getStore();
  const active = s.auth && s.on !== false && !s.disabled && (s.builds?.length ?? 0) > 0;
  const existing = await chrome.alarms.get(ALARM);
  if (active && !existing) chrome.alarms.create(ALARM, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
  if (!active && existing) chrome.alarms.clear(ALARM);
}

async function poll() {
  const s = await getStore();
  if (!s.auth || s.on === false || s.disabled) return;
  for (const b of s.builds ?? []) {
    try {
      const { lead } = await call<{ lead: LeadCard }>(`/api/ext/leads/${b.kind}/${b.id}`);
      if (IN_PROGRESS.includes(lead.stage)) continue;
      await removeBuild(b.kind, b.id);
      notify(lead);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) await removeBuild(b.kind, b.id);
      if (e instanceof ApiError && (e.status === 401 || e.code === "extension_disabled")) return;
    }
  }
}

function notify(lead: LeadCard) {
  const ok = lead.stage !== "failed" && lead.stage !== "rejected";
  // Products mode: demoUrl is our own pitch page, not a demo built for them.
  const pitch = !!lead.demoUrl && isOfferUrl(lead.demoUrl);
  chrome.notifications.create(ok && lead.demoUrl && !pitch ? `demo:${lead.demoUrl}` : `lead:${lead.kind}:${lead.id}`, {
    type: "basic",
    iconUrl: "icons/128.png",
    title: ok ? `${pitch ? "Pitch" : "Demo"} ready for ${lead.name}` : `${pitch ? "Couldn't add" : "Build failed for"} ${lead.name}`,
    message: ok ? (pitch || !lead.demoUrl ? "Open Ledo to copy the message." : lead.demoUrl) : (lead.error ?? "Open Ledo to retry."),
  });
}

// One-press DM (dm.ts): the person pressed Send, so record Mark sent and tell the panel.
chrome.runtime.onMessage.addListener((msg: DmSent, sender) => {
  if (sender.id !== chrome.runtime.id || msg?.type !== "ledo-dm-sent") return;
  const { ref, text, channel } = msg;
  call<{ lead: LeadCard }>(`/api/ext/leads/${ref.kind}/${ref.id}/sent`, { body: { text, channel } }).then(
    ({ lead }) => chrome.runtime.sendMessage({ type: "ledo-lead", lead } satisfies LeadUpdate).catch(() => {}), // the panel shows the toast; it may be closed
    (e) => toastNote(`Couldn't mark ${ref.name} sent`, `${(e as Error).message}. Mark it sent in Ledo.`),
  );
});

const toastNote = (title: string, message: string) =>
  chrome.notifications.create({ type: "basic", iconUrl: "icons/128.png", title, message });

chrome.notifications.onClicked.addListener((id) => {
  if (id.startsWith("demo:")) chrome.tabs.create({ url: id.slice(5) });
  chrome.notifications.clear(id);
});

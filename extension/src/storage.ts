import type { Build, Store } from "./types";

export const getStore = () => chrome.storage.local.get(null) as Promise<Store>;
export const setStore = (patch: Partial<Store>) => chrome.storage.local.set(patch);

export async function addBuild(b: Build) {
  const { builds = [] } = await getStore();
  if (!builds.some((x) => x.kind === b.kind && x.id === b.id)) await setStore({ builds: [...builds, b] });
}

export async function removeBuild(kind: Build["kind"], id: number) {
  const { builds = [] } = await getStore();
  const next = builds.filter((x) => !(x.kind === kind && x.id === id));
  if (next.length !== builds.length) await setStore({ builds: next });
}

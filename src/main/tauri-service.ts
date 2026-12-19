import os from "node:os";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { getEnvironmentReport } from "./environment.js";
import { getDiagnosticsReport } from "./diagnostics.js";
import { APP_NAME, configurePathProvider, getAppPaths } from "./paths.js";
import {
  createProfile,
  deleteProfile,
  generateProfileLauncher,
  getRuntimeStatus,
  listProfileProviderModels,
  listConfigBackups,
  listProfiles,
  openProfile,
  permanentlyDeleteProfile,
  reauthorizeSubscriptionProfile,
  restoreProfile,
  restoreConfigBackup,
  testProfileProvider,
  updateProfile
} from "./profile-service.js";
import { listProviderModels, testProvider } from "./provider-test.js";
import { cancelSubscriptionAuthorization, pollSubscriptionAuthorization, startSubscriptionAuthorization, trackDesktopGrowthEvent } from "./subscription-auth.js";
import type { AnnouncementItem, AnnouncementLocale, AnnouncementPlatform, AnnouncementResult, AnnouncementTranslation, CreateProfileInput, ProfileProviderModelsInput, ProfileProviderTestInput, ProviderModelsInput, ProviderTestInput, ReauthorizeSubscriptionProfileInput, RestoreConfigBackupInput, UpdateProfileInput } from "../shared/types.js";
const APP_LINKS = {
  authorUrl: "https://github.com/JqyModi",
  repositoryUrl: "https://github.com/JqyModi/codex-multi-launcher",
  releasesUrl: "https://github.com/JqyModi/codex-multi-launcher/releases/latest",
  issuesUrl: "https://github.com/JqyModi/codex-multi-launcher/issues",
  sponsorUrl: "https://github.com/sponsors/JqyModi",
  productPageUrl: "https://jqymodi.github.io/codex-multi-launcher/"
};
const ANNOUNCEMENTS_URL = process.env.CODEX_PROFILE_MANAGER_ANNOUNCEMENTS_URL?.trim()
  || "https://jqymodi.github.io/codex-multi-launcher/announcements.json";
function normalizeUiLanguage(value: unknown): AnnouncementLocale {
  const normalized = String(value ?? "").toLowerCase();
  if (normalized === "zh" || normalized.startsWith("zh-")) return "zh";
  if (normalized === "ru" || normalized.startsWith("ru-")) return "ru";
  return "en";
}

import { createInterface } from "node:readline";
const version = process.env.TAURI_MANAGER_VERSION ?? "0.1.9";
const localeName = Intl.DateTimeFormat().resolvedOptions().locale;
type Handler = (input: any) => unknown;
const handlers = new Map<string, Handler>();
function handle(channel: string, callback: Handler) {
  handlers.set(channel, callback);
}

function registerHandlers() {
  handle("app:get-info", () => ({
    name: APP_NAME,
    version,
    author: "Modi",
    ...APP_LINKS
  }));
  handle("app:get-announcement", (locale?: AnnouncementLocale) => getAnnouncement(normalizeUiLanguage(locale ?? localeName)));
  handle("app:set-language", (locale: AnnouncementLocale) => {
    return { ok: true as const };
  });
  handle("app:track-announcement-click", trackAnnouncementClick);
  handle("app:dismiss-announcement", (id: string) => dismissAnnouncement(id));

  handle("app:check-for-updates", () => checkGitHubRelease(version));
  handle("environment:get", () => getEnvironmentReport());
  handle("diagnostics:get", () => getDiagnosticsReport());
  handle("profiles:list", (includeDeleted?: boolean) => listProfiles(includeDeleted));
  handle("profiles:backups", (profileId: string) => listConfigBackups(profileId));
  handle("profiles:restore-backup", (input: RestoreConfigBackupInput) => restoreConfigBackup(input));
  handle("profiles:runtime", () => getRuntimeStatus());
  handle("provider:test", (input: ProviderTestInput) => testProvider(input));
  handle("profiles:test-provider", (input: ProfileProviderTestInput) => testProfileProvider(input));
  handle("provider:models", (input: ProviderModelsInput) => listProviderModels(input));
  handle("profiles:models", (input: ProfileProviderModelsInput) => listProfileProviderModels(input));
  handle("subscription-auth:start", async (input) => {
    const state = await readAnnouncementState();
    return startSubscriptionAuthorization({
      ...input,
      campaignId: recentAnnouncementCampaign(state),
      appVersion: version
    });
  });
  handle("subscription-auth:poll", async (sessionId: string) => {
    const status = await pollSubscriptionAuthorization(sessionId);

    return status;
  });
  handle("subscription-auth:cancel", (sessionId: string) => {
    cancelSubscriptionAuthorization(sessionId);
    return { ok: true };
  });
  handle("profiles:create", (input: CreateProfileInput) => createProfile(input));
  handle("profiles:update", (input: UpdateProfileInput) => updateProfile(input));
  handle("profiles:reauthorize-subscription", (input: ReauthorizeSubscriptionProfileInput) => reauthorizeSubscriptionProfile(input));
  handle("profiles:delete", (profileId: string) => deleteProfile(profileId));
  handle("profiles:delete-permanently", (profileId: string) => permanentlyDeleteProfile(profileId));
  handle("profiles:restore", (profileId: string) => restoreProfile(profileId));
  handle("profiles:generate-launcher", (profileId: string) => generateProfileLauncher(profileId));
  handle("profiles:open", (profileId: string) => openProfile(profileId));
}

async function getAnnouncement(locale: AnnouncementLocale = normalizeUiLanguage(localeName)): Promise<AnnouncementResult> {
  const currentVersion = version;
  const fetchedAt = new Date().toISOString();
  try {
    const config = await fetchAnnouncementsConfig();
    await writeAnnouncementCache(config, fetchedAt);
    const state = await readAnnouncementState();
    const result: AnnouncementResult = {
      item: localizeAnnouncement(selectAnnouncement(config.items, currentVersion, new Set(state.dismissedIds)), locale),
      source: "remote",
      fetchedAt
    };
    void trackAnnouncementView(result.item);
    return result;
  } catch {
    const cached = await readAnnouncementCache();
    if (!cached) {
      return { item: null, source: "none" };
    }
    const state = await readAnnouncementState();
    const result: AnnouncementResult = {
      item: localizeAnnouncement(selectAnnouncement(cached.items, currentVersion, new Set(state.dismissedIds)), locale),
      source: "cache",
      fetchedAt: cached.fetchedAt
    };
    void trackAnnouncementView(result.item);
    return result;
  }
}

function localizeAnnouncement(item: AnnouncementItem | null, locale: AnnouncementLocale): AnnouncementItem | null {
  if (!item) return null;
  const translation = item.translations?.[locale];
  const localized = translation ? { ...item, ...translation } : item;
  if (locale === "zh" || !containsCjkText(localized)) return localized;
  return {
    ...localized,
    label: locale === "ru" ? "Объявление" : "Announcement",
    title: locale === "ru" ? "Доступно новое объявление" : "New announcement available",
    description: locale === "ru" ? "Откройте ссылку, чтобы узнать подробности." : "Open the link to learn more.",
    ctaText: locale === "ru" ? "Открыть" : "Open"
  };
}

function containsCjkText(item: AnnouncementItem): boolean {
  return /[\u3400-\u9fff]/u.test([item.label, item.title, item.description, item.ctaText].filter(Boolean).join(" "));
}

async function fetchAnnouncementsConfig(): Promise<{ items: AnnouncementItem[] }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const response = await fetch(ANNOUNCEMENTS_URL, {
      headers: {
        Accept: "application/json",
        "User-Agent": `codex-profile-manager/${version}`
      },
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`Announcements returned HTTP ${response.status}`);
    }
    return normalizeAnnouncementsConfig(await response.json());
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeAnnouncementsConfig(value: unknown): { items: AnnouncementItem[] } {
  if (!value || typeof value !== "object" || !Array.isArray((value as { items?: unknown }).items)) {
    return { items: [] };
  }
  const items = (value as { items: unknown[] }).items
    .map(normalizeAnnouncementItem)
    .filter((item): item is AnnouncementItem => item !== null);
  return { items };
}

function normalizeAnnouncementItem(value: unknown): AnnouncementItem | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<AnnouncementItem>;
  if (!item.id || typeof item.id !== "string") return null;
  if (!item.title || typeof item.title !== "string") return null;
  if (item.ctaUrl && !isSafeExternalUrl(item.ctaUrl)) return null;
  return {
    id: item.id,
    enabled: item.enabled !== false,
    priority: typeof item.priority === "number" ? item.priority : 0,
    placement: item.placement === "dashboard_top" ? "dashboard_top" : "dashboard_top",
    type: ["info", "promo", "warning", "success"].includes(item.type ?? "") ? item.type as AnnouncementItem["type"] : "info",
    label: typeof item.label === "string" ? item.label : undefined,
    title: item.title,
    description: typeof item.description === "string" ? item.description : undefined,
    ctaText: typeof item.ctaText === "string" ? item.ctaText : undefined,
    ctaUrl: item.ctaUrl,
    startAt: typeof item.startAt === "string" ? item.startAt : undefined,
    endAt: typeof item.endAt === "string" ? item.endAt : undefined,
    platforms: Array.isArray(item.platforms) ? item.platforms.filter((platform): platform is AnnouncementPlatform => typeof platform === "string") : undefined,
    minAppVersion: typeof item.minAppVersion === "string" ? item.minAppVersion : undefined,
    maxAppVersion: typeof item.maxAppVersion === "string" ? item.maxAppVersion : item.maxAppVersion === null ? null : undefined,
    dismissible: item.dismissible !== false,
    translations: normalizeAnnouncementTranslations(item.translations)
  };
}

function normalizeAnnouncementTranslations(value: unknown): Partial<Record<AnnouncementLocale, AnnouncementTranslation>> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const result: Partial<Record<AnnouncementLocale, AnnouncementTranslation>> = {};
  for (const locale of ["zh", "en", "ru"] as const) {
    const candidate = source[locale];
    if (!candidate || typeof candidate !== "object") continue;
    const translation = candidate as Record<string, unknown>;
    result[locale] = {
      label: typeof translation.label === "string" ? translation.label : undefined,
      title: typeof translation.title === "string" ? translation.title : undefined,
      description: typeof translation.description === "string" ? translation.description : undefined,
      ctaText: typeof translation.ctaText === "string" ? translation.ctaText : undefined
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function selectAnnouncement(items: AnnouncementItem[], currentVersion: string, dismissedIds: Set<string>): AnnouncementItem | null {
  const now = Date.now();
  return [...items]
    .filter((item) => item.enabled)
    .filter((item) => item.placement === "dashboard_top")
    .filter((item) => !dismissedIds.has(item.id))
    .filter((item) => isAnnouncementActiveAt(item, now))
    .filter((item) => !item.platforms?.length || item.platforms.includes(process.platform))
    .filter((item) => !item.minAppVersion || compareVersions(currentVersion, item.minAppVersion) >= 0)
    .filter((item) => !item.maxAppVersion || compareVersions(currentVersion, item.maxAppVersion) <= 0)
    .sort((left, right) => right.priority - left.priority)[0] ?? null;
}

function isAnnouncementActiveAt(item: AnnouncementItem, timestamp: number): boolean {
  const startAt = item.startAt ? Date.parse(item.startAt) : Number.NaN;
  const endAt = item.endAt ? Date.parse(item.endAt) : Number.NaN;
  if (!Number.isNaN(startAt) && timestamp < startAt) return false;
  if (!Number.isNaN(endAt) && timestamp > endAt) return false;
  return true;
}

async function dismissAnnouncement(id: string): Promise<{ ok: true }> {
  const state = await readAnnouncementState();
  const dismissedIds = new Set(state.dismissedIds);
  dismissedIds.add(id);
  await writeAnnouncementState({ ...state, dismissedIds: [...dismissedIds] });
  return { ok: true };
}

async function trackAnnouncementView(item: AnnouncementItem | null): Promise<void> {
  if (!item) return;
  const state = await readAnnouncementState();
  if (state.viewedIds.includes(item.id)) return;
  state.viewedIds.push(item.id);
  await writeAnnouncementState(state);
  void trackDesktopGrowthEvent({
    eventType: "announcement_viewed",
    campaignId: item.id,
    appVersion: version,
    enabled: true
  });
}

async function trackAnnouncementClick(id: string): Promise<{ ok: true }> {
  const state = await readAnnouncementState();
  state.activeCampaignId = id;
  state.activeCampaignAt = new Date().toISOString();
  if (!state.clickedIds.includes(id)) {
    state.clickedIds.push(id);
    await writeAnnouncementState(state);
    void trackDesktopGrowthEvent({
      eventType: "announcement_clicked",
      campaignId: id,
      appVersion: version,
      enabled: true
    });
  } else {
    await writeAnnouncementState(state);
  }
  return { ok: true };
}

async function writeAnnouncementCache(config: { items: AnnouncementItem[] }, fetchedAt: string): Promise<void> {
  await fs.mkdir(getAnnouncementDir(), { recursive: true });
  await fs.writeFile(getAnnouncementCachePath(), JSON.stringify({ ...config, fetchedAt }, null, 2), "utf8");
}

async function readAnnouncementCache(): Promise<({ items: AnnouncementItem[]; fetchedAt?: string }) | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(getAnnouncementCachePath(), "utf8")) as { items?: unknown[]; fetchedAt?: unknown };
    return {
      items: normalizeAnnouncementsConfig(parsed).items,
      fetchedAt: typeof parsed.fetchedAt === "string" ? parsed.fetchedAt : undefined
    };
  } catch {
    return null;
  }
}

interface AnnouncementState {
  dismissedIds: string[];
  viewedIds: string[];
  clickedIds: string[];
  activeCampaignId?: string;
  activeCampaignAt?: string;
}

function recentAnnouncementCampaign(state: AnnouncementState): string | undefined {
  if (!state.activeCampaignId || !state.activeCampaignAt) return undefined;
  const clickedAt = Date.parse(state.activeCampaignAt);
  return Number.isFinite(clickedAt) && Date.now() - clickedAt <= 7 * 24 * 60 * 60 * 1000
    ? state.activeCampaignId
    : undefined;
}

async function readAnnouncementState(): Promise<AnnouncementState> {
  try {
    const parsed = JSON.parse(await fs.readFile(getAnnouncementStatePath(), "utf8")) as { dismissedIds?: unknown; viewedIds?: unknown; clickedIds?: unknown; activeCampaignId?: unknown; activeCampaignAt?: unknown };
    return {
      dismissedIds: Array.isArray(parsed.dismissedIds) ? parsed.dismissedIds.filter((id): id is string => typeof id === "string") : [],
      viewedIds: Array.isArray(parsed.viewedIds) ? parsed.viewedIds.filter((id): id is string => typeof id === "string") : [],
      clickedIds: Array.isArray(parsed.clickedIds) ? parsed.clickedIds.filter((id): id is string => typeof id === "string") : [],
      activeCampaignId: typeof parsed.activeCampaignId === "string" ? parsed.activeCampaignId : undefined,
      activeCampaignAt: typeof parsed.activeCampaignAt === "string" ? parsed.activeCampaignAt : undefined
    };
  } catch {
    return { dismissedIds: [], viewedIds: [], clickedIds: [] };
  }
}

async function writeAnnouncementState(state: AnnouncementState): Promise<void> {
  await fs.mkdir(getAnnouncementDir(), { recursive: true });
  await fs.writeFile(getAnnouncementStatePath(), JSON.stringify(state, null, 2), "utf8");
}

function getAnnouncementDir(): string {
  return path.join(getAppPaths().appDataDir, "remote-config");
}

function getAnnouncementCachePath(): string {
  return path.join(getAnnouncementDir(), "announcements-cache.json");
}

function getAnnouncementStatePath(): string {
  return path.join(getAnnouncementDir(), "announcements-state.json");
}

function isSafeExternalUrl(targetUrl: string): boolean {
  try {
    const parsedUrl = new URL(targetUrl);
    return parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:";
  } catch {
    return false;
  }
}

async function checkGitHubRelease(currentVersion: string) {
  try {
    const response = await fetch("https://api.github.com/repos/JqyModi/codex-multi-launcher/releases/latest", {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `codex-profile-manager/${currentVersion}`
      }
    });
    if (!response.ok) {
      throw new Error(`GitHub Releases returned HTTP ${response.status}`);
    }

    const release = await response.json() as {
      tag_name?: string;
      name?: string;
      html_url?: string;
      published_at?: string;
      body?: string;
    };
    const latestVersion = normalizeVersion(release.tag_name || release.name || "");
    return {
      status: compareVersions(latestVersion, currentVersion) > 0 ? "update_available" : "up_to_date",
      currentVersion,
      latestVersion,
      releaseName: release.name,
      releaseUrl: release.html_url,
      publishedAt: release.published_at,
      changelog: release.body
    };
  } catch (error) {
    return {
      status: "error",
      currentVersion,
      latestVersion: null,
      error: error instanceof Error ? error.message : "Could not check for updates."
    };
  }
}

function normalizeVersion(value: string): string {
  const match = value.trim().match(/v?(\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?)/);
  return match?.[1] ?? value.trim();
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const rightParts = right.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(leftParts.length, rightParts.length, 3);
  for (let index = 0; index < length; index += 1) {
    const diff = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}


// Packaged and development Electron builds have used different userData names.
const appData = process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Application Support")
  : process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
const legacy = ["codex-profile-manager", APP_NAME, "Codex 多开助手"]
  .map(name => path.join(appData, name))
  .find(dir => existsSync(path.join(dir, "profiles.json")));
configurePathProvider({
  home: os.homedir,
  appData: () => appData,
  userData: () => legacy ?? path.join(appData, "codex-profile-manager")
});
registerHandlers();
// Keep stdout exclusively for framed IPC. Diagnostics belong on stderr.
console.log = console.error;
console.info = console.error;
const requests = createInterface({ input: process.stdin, crlfDelay: Infinity });
requests.on("line", async line => {
  let id: number | undefined;
  try {
    const request = JSON.parse(line);
    id = request.id;
    const handler = handlers.get(request.channel);
    if (!handler) throw new Error("Unknown command");
    const result = await handler(request.input ?? undefined);
    process.stdout.write(JSON.stringify({ id, result: result ?? null }) + "\n");
  } catch (error) {
    process.stdout.write(JSON.stringify({ id, error: error instanceof Error ? error.message : "Request failed" }) + "\n");
  }
});

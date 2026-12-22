import { callable } from "@decky/api";

export interface BackendState {
  server: string;
  userId: string;
  userName: string;
  serverName: string;
  signedIn: boolean;
  port: number;
  insecure: boolean;
  webLyrics: boolean;
}

export interface Result<T = any> {
  ok: boolean;
  data?: T;
  error?: string;
  status?: number;
}

export interface Item {
  Id: string;
  Name: string;
  Type: string;
  Album?: string;
  AlbumId?: string;
  AlbumArtist?: string;
  Artists?: string[];
  AlbumPrimaryImageTag?: string;
  ImageTags?: { Primary?: string };
  RunTimeTicks?: number;
  IndexNumber?: number;
  ProductionYear?: number;
  ChildCount?: number;
  SongCount?: number;
  AlbumCount?: number;
  UserData?: { IsFavorite?: boolean; PlayCount?: number };
}

export interface Lyrics {
  ok: boolean;
  source?: string;
  synced?: { t: number; text: string }[];
  plain?: string;
  none?: boolean;
  error?: string;
}

export const getState = callable<[], BackendState>("get_state");
export const login = callable<[string, string, string, boolean], Result & { state?: BackendState }>("login");
export const logout = callable<[], Result>("logout");
export const saveSettings = callable<[Record<string, any>], Result>("save_settings");
export const lyrics = callable<[string, string, string, string, number], Lyrics>("lyrics");
const apiRaw = callable<[string, string, Record<string, any> | null, any], Result>("api");

export function api<T = any>(path: string, params?: Record<string, any>, method = "GET", body: any = null) {
  return apiRaw(method, path, params ?? null, body) as Promise<Result<T>>;
}

const FIELDS = "PrimaryImageAspectRatio,ChildCount,SongCount,AlbumCount";

export interface Page {
  items: Item[];
  total: number;
}

export async function items(params: Record<string, any>): Promise<Page> {
  const r = await api<{ Items: Item[]; TotalRecordCount: number }>("/Items", {
    userId: "{userId}",
    Recursive: "true",
    Fields: FIELDS,
    ImageTypeLimit: 1,
    EnableTotalRecordCount: "true",
    ...params,
  });
  if (!r.ok || !r.data) throw new Error(r.error || "Request failed");
  return { items: r.data.Items ?? [], total: r.data.TotalRecordCount ?? 0 };
}

export async function listFrom(path: string, params: Record<string, any>): Promise<Page> {
  const r = await api<{ Items: Item[]; TotalRecordCount: number }>(path, {
    userId: "{userId}",
    Fields: FIELDS,
    EnableTotalRecordCount: "true",
    ...params,
  });
  if (!r.ok || !r.data) throw new Error(r.error || "Request failed");
  return { items: r.data.Items ?? [], total: r.data.TotalRecordCount ?? 0 };
}

// Newest songs by date added. Not /Items/Latest: that leaves out songs you've
// already played (Jellyfin's "hide played in latest", on by default).
export const NEWEST = { IncludeItemTypes: "Audio", SortBy: "DateCreated,SortName", SortOrder: "Descending" };

/** Newest additions: an album when several of its songs are new, else the song. */
export async function latestAlbums(limit = 16): Promise<Item[]> {
  const songs = (await items({ ...NEWEST, Limit: 200, EnableTotalRecordCount: "false" })).items;
  const count = new Map<string, number>();
  for (const s of songs) if (s.AlbumId) count.set(s.AlbumId, (count.get(s.AlbumId) || 0) + 1);
  const out: Item[] = [];
  const seen = new Set<string>();
  for (const s of songs) {
    if (out.length >= limit) break;
    if (!s.AlbumId || count.get(s.AlbumId) === 1) { out.push(s); continue; }
    if (seen.has(s.AlbumId)) continue;
    seen.add(s.AlbumId);
    out.push({
      Id: s.AlbumId, Name: s.Album || "Album", Type: "MusicAlbum", AlbumArtist: s.AlbumArtist,
      ProductionYear: s.ProductionYear, ImageTags: s.AlbumPrimaryImageTag ? { Primary: s.AlbumPrimaryImageTag } : undefined,
    });
  }
  return out;
}

export async function instantMix(id: string, limit = 100): Promise<Item[]> {
  const r = await api<{ Items: Item[] }>(`/Items/${id}/InstantMix`, { userId: "{userId}", Limit: limit });
  if (!r.ok || !r.data) throw new Error(r.error || "Request failed");
  return r.data.Items ?? [];
}

/** All songs in an album, playlist, artist or genre, in play order. */
export async function songsOf(item: Item, shuffle = false): Promise<Item[]> {
  const base: Record<string, any> = { IncludeItemTypes: "Audio", Limit: 500 };
  if (shuffle) base.SortBy = "Random";
  switch (item.Type) {
    case "MusicAlbum":
      return (await items({ ...base, ParentId: item.Id, SortBy: shuffle ? "Random" : "ParentIndexNumber,IndexNumber,SortName" })).items;
    case "Playlist":
      return (await items({ ...base, ParentId: item.Id, Recursive: "false", SortBy: shuffle ? "Random" : undefined })).items;
    case "MusicArtist":
      return (await items({ ...base, ArtistIds: item.Id, SortBy: shuffle ? "Random" : "Album,ParentIndexNumber,IndexNumber" })).items;
    case "MusicGenre":
      return (await items({ ...base, GenreIds: item.Id, SortBy: shuffle ? "Random" : "Album,ParentIndexNumber,IndexNumber" })).items;
    case "Audio":
      return [item];
    default:
      return (await items({ ...base, ParentId: item.Id })).items;
  }
}

export async function setFavourite(id: string, fav: boolean): Promise<boolean> {
  const method = fav ? "POST" : "DELETE";
  let r = await api(`/UserFavoriteItems/${id}`, { userId: "{userId}" }, method);
  if (!r.ok && r.status === 404) r = await api(`/Users/{userId}/FavoriteItems/${id}`, undefined, method);
  return r.ok;
}

export function report(kind: "start" | "progress" | "stop", body: Record<string, any>) {
  const path = kind === "start" ? "/Sessions/Playing" : kind === "progress" ? "/Sessions/Playing/Progress" : "/Sessions/Playing/Stopped";
  return api(path, undefined, "POST", body).catch(() => undefined);
}

// ---- helpers -------------------------------------------------------------

let proxyPort = 0;
export const setPort = (p: number) => (proxyPort = p);

export function artUrl(item: Item | null | undefined, w = 160): string | null {
  if (!item || !proxyPort) return null;
  let id: string | undefined;
  if (item.ImageTags?.Primary) id = item.Id;
  else if (item.AlbumId && item.AlbumPrimaryImageTag) id = item.AlbumId;
  if (!id) return null;
  return `http://127.0.0.1:${proxyPort}/image/${id}?w=${w}`;
}

export type Quality = "original" | "320" | "256" | "192" | "128";
export const audioUrl = (id: string, q: Quality = "original") =>
  `http://127.0.0.1:${proxyPort}/audio/${id}` + (q === "original" ? "" : `?q=${q}`);

export const artistOf = (i: Item) => i.AlbumArtist || i.Artists?.join(", ") || "";

export function fmtTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// ---- downloads -----------------------------------------------------------

export interface SavedSong { item: Item; size: number; quality: string; added: number }
export interface ActiveDownload { item: Item; got: number; total: number; state: "queued" | "downloading" | "error"; error: string | null }
export interface DownloadInfo {
  ok: boolean;
  saved: SavedSong[];
  active: ActiveDownload[];
  bytes: number;
  dir: string;
  quality: Quality;
  preferDownloads: boolean;
}

export const download = callable<[Item[]], { ok: boolean; added: number }>("download");
export const getDownloads = callable<[], DownloadInfo>("get_downloads");
export const downloadedIds = callable<[], string[]>("downloaded_ids");
export const deleteDownloads = callable<[string[]], { ok: boolean; removed: number }>("delete_downloads");
export const cancelDownloads = callable<[], Result>("cancel_downloads");
export const clearFailedDownloads = callable<[], Result>("clear_failed_downloads");
export const setDownloadSettings = callable<[Record<string, any>], DownloadInfo>("set_download_settings");

export function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`;
  return `${n} B`;
}

// ---- updates ---------------------------------------------------------------

export interface UpdateInfo {
  ok: boolean;
  current?: string;
  latest?: string | null;
  available?: boolean;
  url?: string;
  sha256?: string;
  notes?: string;
  error?: string;
}

export const checkUpdate = callable<[], UpdateInfo>("check_update");

/** Hand the new release to Decky. Decky asks the user to confirm, checks the
 *  zip's SHA-256, installs it and reloads the plugin. */
export async function installUpdate(u: UpdateInfo) {
  const decky = (window as any).DeckyBackend;
  if (!decky?.call || !u.url) {
    throw new Error("This Decky version can't update plugins this way. Get the zip from GitHub instead.");
  }
  await decky.call("utilities/install_plugin", u.url, "DeckTunes", u.latest, u.sha256 || "", 2 /* UPDATE */);
}

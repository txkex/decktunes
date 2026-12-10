// The player lives at module level, so music keeps going while the Quick
// Access Menu is closed and while you are in a game.

import { useEffect, useState } from "react";
import * as B from "./backend";
import type { Item, Lyrics } from "./backend";

export type Repeat = "off" | "all" | "one";

export const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  "Bass Boost": [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  "Bass Reducer": [-6, -5, -4, -2, 0, 0, 0, 0, 0, 0],
  "Treble Boost": [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  Vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  Rock: [5, 4, 2, -1, -2, -1, 2, 3, 4, 4],
  Pop: [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
  Jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
  Classical: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
  Electronic: [5, 4, 1, 0, -2, 1, 0, 1, 4, 5],
  "Hip-Hop": [5, 4, 1, 3, -1, -1, 1, -1, 2, 3],
  Acoustic: [4, 3, 2, 1, 2, 2, 3, 3, 2, 1],
  Loudness: [6, 4, 0, 0, -2, 0, -1, -4, 5, 1],
};

export const ACCENTS: Record<string, string> = {
  "Steam Blue": "#1a9fff",
  "Jellyfin Purple": "#aa5cc3",
  Rose: "#fa456b",
  Mint: "#2bbd6e",
  Amber: "#f5a623",
  Coral: "#ff6b5a",
  Ice: "#7fd6ff",
  Violet: "#7c4dff",
};

export interface Settings {
  accent: string;
  volume: number;
  eqOn: boolean;
  eqPreset: string;
  eqGains: number[];
  preamp: number;
  webLyrics: boolean;
  report: boolean;
  resume: boolean;
  quality: B.Quality;
  autoUpdate: boolean;
}

const DEFAULTS: Settings = {
  accent: "Steam Blue",
  volume: 0.8,
  eqOn: false,
  eqPreset: "Flat",
  eqGains: [...EQ_PRESETS.Flat],
  preamp: 0,
  webLyrics: true,
  report: true,
  resume: true,
  quality: "original",
  autoUpdate: true,
};

const STORE_KEY = "decktunes:v1";
const POS_KEY = "decktunes:pos"; // small, written often

interface Saved {
  settings?: Partial<Settings>;
  queue?: Item[];
  index?: number;
  position?: number;
  order?: number[];
  shuffle?: boolean;
  repeat?: Repeat;
  recent?: Item[];
}

function readSaved(): Saved {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
  } catch {
    return {};
  }
}

// keep only what is needed to show and play an item again
export function slim(i: Item): Item {
  return {
    Id: i.Id, Name: i.Name, Type: i.Type, Album: i.Album, AlbumId: i.AlbumId, AlbumArtist: i.AlbumArtist,
    Artists: i.Artists, AlbumPrimaryImageTag: i.AlbumPrimaryImageTag, ImageTags: i.ImageTags,
    RunTimeTicks: i.RunTimeTicks, IndexNumber: i.IndexNumber, UserData: i.UserData,
  };
}

class Player {
  audio: HTMLAudioElement;
  queue: Item[] = [];
  /** play order: indices into queue (shuffled or not) */
  order: number[] = [];
  pos = -1; // position inside order
  shuffle = false;
  repeat: Repeat = "off";
  playing = false;
  loading = false;
  error: string | null = null;
  settings: Settings = { ...DEFAULTS };
  recent: Item[] = [];
  /** ids of songs saved on the Deck */
  downloaded = new Set<string>();
  lyrics: Lyrics | null = null;
  lyricsFor: string | null = null;

  private ctx: AudioContext | null = null;
  private filters: BiquadFilterNode[] = [];
  private pre: GainNode | null = null;
  private listeners = new Set<() => void>();
  private timeListeners = new Set<() => void>();
  private lastReport = 0;
  private lastSave = 0;
  private resumeAt = 0;

  constructor() {
    this.audio = new Audio();
    this.audio.crossOrigin = "anonymous"; // needed for the equalizer
    this.audio.preload = "auto";
    const a = this.audio;
    a.addEventListener("playing", () => { this.playing = true; this.loading = false; this.emit(); });
    a.addEventListener("pause", () => { this.playing = false; this.emit(); this.report("progress"); this.savePos(); });
    a.addEventListener("waiting", () => { this.loading = true; this.emit(); });
    a.addEventListener("canplay", () => { this.loading = false; this.emit(); });
    a.addEventListener("loadedmetadata", () => {
      if (this.resumeAt > 0) { a.currentTime = this.resumeAt; this.resumeAt = 0; }
    });
    a.addEventListener("ended", () => this.onEnded());
    a.addEventListener("error", () => {
      if (!a.src) return;
      this.error = "Couldn't play this song";
      this.loading = false;
      this.emit();
      setTimeout(() => this.next(true), 1500);
    });
    a.addEventListener("timeupdate", () => {
      this.timeListeners.forEach((f) => f());
      const now = Date.now();
      if (this.playing && now - this.lastReport > 10000) { this.lastReport = now; this.report("progress"); }
      // only the play position is saved this often (a few bytes), not the queue
      if (now - this.lastSave > 10000) { this.lastSave = now; this.savePos(); }
    });
  }

  // ---- state -------------------------------------------------------------

  load() {
    const s = readSaved();
    this.settings = { ...DEFAULTS, ...(s.settings || {}) };
    this.audio.volume = this.settings.volume;
    this.recent = s.recent || [];
    this.shuffle = !!s.shuffle;
    this.repeat = s.repeat || "off";
    let pos: { index?: number; position?: number } = {};
    try { pos = JSON.parse(localStorage.getItem(POS_KEY) || "{}"); } catch { /* ignore */ }
    if (this.settings.resume && s.queue?.length) {
      this.queue = s.queue;
      const n = this.queue.length;
      this.order = s.order && s.order.length === n && s.order.every((i) => i >= 0 && i < n) ? s.order : this.queue.map((_, i) => i);
      const index = Math.min(Math.max(pos.index ?? s.index ?? 0, 0), n - 1);
      this.pos = Math.max(0, this.order.indexOf(index));
      this.resumeAt = pos.position ?? s.position ?? 0;
      this.audio.src = B.audioUrl(this.current!.Id, this.settings.quality);
      this.audio.load();
    }
    if (this.settings.eqOn) this.applyEq();
    this.emit();
  }

  /** Save the play position only. Cheap enough to run during games. */
  savePos() {
    try {
      localStorage.setItem(POS_KEY, JSON.stringify({ index: this.order[this.pos] ?? 0, position: this.audio.currentTime || 0 }));
    } catch { /* full */ }
  }

  /** Save everything. Only called when the queue or settings change. */
  persist() {
    this.savePos();
    const cur = this.order[this.pos];
    const keep = this.queue.length <= 500;
    const saved: Saved = {
      settings: this.settings,
      queue: (keep ? this.queue : this.queue.slice(0, 500)).map(slim),
      order: keep ? this.order : undefined,
      index: cur ?? 0,
      shuffle: this.shuffle,
      repeat: this.repeat,
      recent: this.recent.slice(0, 12).map(slim),
    };
    try { localStorage.setItem(STORE_KEY, JSON.stringify(saved)); } catch { /* full */ }
  }

  subscribe(f: () => void) { this.listeners.add(f); return () => { this.listeners.delete(f); }; }
  subscribeTime(f: () => void) { this.timeListeners.add(f); return () => { this.timeListeners.delete(f); }; }
  emit() { this.listeners.forEach((f) => f()); }

  get current(): Item | null {
    const i = this.order[this.pos];
    return i === undefined ? null : this.queue[i] ?? null;
  }

  get upNext(): Item[] {
    return this.order.slice(this.pos + 1).map((i) => this.queue[i]);
  }

  // ---- queue -------------------------------------------------------------

  /** Replace the queue and start playing. */
  playList(list: Item[], start = 0, shuffle?: boolean, from?: Item) {
    if (!list.length) return;
    this.queue = list.slice();
    if (shuffle !== undefined) this.shuffle = shuffle;
    this.buildOrder(start);
    if (from) this.addRecent(from);
    this.start();
  }

  playNext(items: Item[]) {
    if (!this.current) return this.playList(items);
    const base = this.queue.length;
    this.queue.push(...items);
    this.order.splice(this.pos + 1, 0, ...items.map((_, k) => base + k));
    this.persist();
    this.emit();
  }

  addToQueue(items: Item[]) {
    if (!this.current) return this.playList(items);
    const base = this.queue.length;
    this.queue.push(...items);
    this.order.push(...items.map((_, k) => base + k));
    this.persist();
    this.emit();
  }

  jumpTo(orderPos: number) {
    if (orderPos < 0 || orderPos >= this.order.length) return;
    this.report("stop");
    this.pos = orderPos;
    this.start();
  }

  removeAt(orderPos: number) {
    if (orderPos <= this.pos) return;
    this.order.splice(orderPos, 1);
    this.persist();
    this.emit();
  }

  clearUpNext() {
    this.order = this.order.slice(0, this.pos + 1);
    this.persist();
    this.emit();
  }

  private buildOrder(startIdx: number) {
    const idx = this.queue.map((_, i) => i);
    if (this.shuffle) {
      const rest = idx.filter((i) => i !== startIdx);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      this.order = [startIdx, ...rest];
      this.pos = 0;
    } else {
      this.order = idx;
      this.pos = startIdx;
    }
  }

  toggleShuffle() {
    const cur = this.order[this.pos] ?? 0;
    this.shuffle = !this.shuffle;
    if (this.queue.length) {
      const played = this.order.slice(0, this.pos);
      this.buildOrder(cur);
      if (this.shuffle) {
        // keep history before the current song
        this.order = [...played, ...this.order.filter((i) => !played.includes(i))];
        this.pos = played.length;
      }
    }
    this.persist();
    this.emit();
  }

  cycleRepeat() {
    this.repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    this.persist();
    this.emit();
  }

  // ---- transport ---------------------------------------------------------

  private start() {
    const cur = this.current;
    if (!cur) return;
    this.error = null;
    this.loading = true;
    this.lyrics = null;
    this.lyricsFor = null;
    this.audio.src = B.audioUrl(cur.Id, this.settings.quality);
    this.ensureCtx();
    this.audio.play().catch(() => undefined);
    this.lastReport = Date.now();
    this.report("start");
    this.persist();
    this.emit();
  }

  toggle() {
    if (!this.current) return;
    if (this.audio.paused) {
      this.ensureCtx();
      if (!this.audio.src) this.audio.src = B.audioUrl(this.current.Id, this.settings.quality);
      this.audio.play().catch(() => undefined);
    } else this.audio.pause();
  }

  pause() { this.audio.pause(); }

  next(auto = false) {
    if (!this.order.length) return;
    this.report("stop");
    if (this.pos + 1 < this.order.length) this.pos++;
    else if (this.repeat === "all" || !auto) this.pos = 0;
    else { this.audio.pause(); this.audio.currentTime = 0; this.emit(); return; }
    this.start();
  }

  prev() {
    if (!this.order.length) return;
    if (this.audio.currentTime > 4 || this.pos === 0) { this.audio.currentTime = 0; return; }
    this.report("stop");
    this.pos--;
    this.start();
  }

  seek(sec: number) {
    if (isFinite(sec)) this.audio.currentTime = sec;
  }

  get duration(): number {
    const d = this.audio.duration;
    if (isFinite(d) && d > 0) return d;
    return (this.current?.RunTimeTicks ?? 0) / 1e7;
  }

  setVolume(v: number) {
    this.audio.volume = Math.min(1, Math.max(0, v));
    this.settings.volume = this.audio.volume;
    this.persist();
    this.emit();
  }

  private onEnded() {
    if (this.repeat === "one") { this.audio.currentTime = 0; this.audio.play().catch(() => undefined); return; }
    this.next(true);
  }

  stopAll() {
    this.report("stop");
    this.persist();
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }

  // ---- extras ------------------------------------------------------------

  async refreshDownloaded() {
    try {
      this.downloaded = new Set(await B.downloadedIds());
      this.emit();
    } catch { /* backend busy */ }
  }

  addRecent(item: Item) {
    this.recent = [item, ...this.recent.filter((r) => r.Id !== item.Id)].slice(0, 12);
  }

  setFavLocal(id: string, fav: boolean) {
    for (const q of this.queue) if (q.Id === id) q.UserData = { ...(q.UserData || {}), IsFavorite: fav };
    this.emit();
  }

  async loadLyrics() {
    const cur = this.current;
    if (!cur || this.lyricsFor === cur.Id) return;
    this.lyricsFor = cur.Id;
    this.lyrics = null;
    this.emit();
    const res = await B.lyrics(cur.Id, B.artistOf(cur), cur.Name, cur.Album || "", (cur.RunTimeTicks || 0) / 1e7)
      .catch((e) => ({ ok: false, error: String(e) }) as Lyrics);
    if (this.lyricsFor === cur.Id) { this.lyrics = res; this.emit(); }
  }

  private report(kind: "start" | "progress" | "stop") {
    const cur = this.current;
    if (!cur || !this.settings.report) return;
    B.report(kind, {
      ItemId: cur.Id,
      PositionTicks: Math.floor((this.audio.currentTime || 0) * 1e7),
      IsPaused: this.audio.paused,
      CanSeek: true,
      PlayMethod: "DirectStream",
      VolumeLevel: Math.round(this.audio.volume * 100),
    });
  }

  // ---- equalizer (Web Audio) ---------------------------------------------

  private ensureCtx() {
    if (this.ctx) { if (this.ctx.state === "suspended") this.ctx.resume().catch(() => undefined); return; }
    if (!this.settings.eqOn) return; // no audio graph until the EQ is wanted
    try {
      const ctx = new AudioContext();
      const src = ctx.createMediaElementSource(this.audio);
      this.pre = ctx.createGain();
      this.filters = EQ_FREQS.map((f, i) => {
        const b = ctx.createBiquadFilter();
        b.type = i === 0 ? "lowshelf" : i === EQ_FREQS.length - 1 ? "highshelf" : "peaking";
        b.frequency.value = f;
        b.Q.value = 1.1;
        return b;
      });
      let node: AudioNode = src.connect(this.pre);
      for (const f of this.filters) node = node.connect(f);
      node.connect(ctx.destination);
      this.ctx = ctx;
    } catch (e) {
      console.error("DeckTunes: equalizer unavailable", e);
    }
  }

  applyEq() {
    if (this.settings.eqOn) this.ensureCtx();
    if (!this.ctx) return;
    const on = this.settings.eqOn;
    this.filters.forEach((f, i) => (f.gain.value = on ? this.settings.eqGains[i] ?? 0 : 0));
    if (this.pre) this.pre.gain.value = on ? Math.pow(10, this.settings.preamp / 20) : 1;
  }

  updateSettings(p: Partial<Settings>) {
    this.settings = { ...this.settings, ...p };
    if ("eqOn" in p || "eqGains" in p || "preamp" in p) this.applyEq();
    if ("quality" in p && this.current && this.audio.src) {
      const wasPlaying = !this.audio.paused;
      this.resumeAt = this.audio.currentTime || 0;
      this.audio.src = B.audioUrl(this.current.Id, this.settings.quality);
      if (wasPlaying) this.audio.play().catch(() => undefined);
      else this.audio.load();
    }
    if ("webLyrics" in p) { B.saveSettings({ webLyrics: this.settings.webLyrics }); this.lyricsFor = null; }
    this.persist();
    this.emit();
  }
}

export const player = new Player();

/** Re-render on any player change. */
export function usePlayer() {
  const [, set] = useState(0);
  useEffect(() => player.subscribe(() => set((n) => n + 1)), []);
  return player;
}

/** Current time, updated a few times a second. */
export function useTime() {
  const [t, setT] = useState(player.audio.currentTime);
  useEffect(() => player.subscribeTime(() => setT(player.audio.currentTime)), []);
  return t;
}

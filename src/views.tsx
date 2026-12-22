import {
  ButtonItem,
  ConfirmModal,
  DialogButton,
  DropdownItem,
  Focusable,
  Menu,
  MenuItem,
  Navigation,
  PanelSection,
  PanelSectionRow,
  QuickAccessTab,
  SliderField,
  Spinner,
  TextField,
  ToggleField,
  showContextMenu,
  showModal,
  useQuickAccessVisible,
} from "@decky/ui";
import { openFilePicker, toaster } from "@decky/api";
import { memo, useEffect, useMemo, useRef, useState, ReactNode, CSSProperties } from "react";
import {
  FaCheckCircle, FaChevronLeft, FaClock, FaCog, FaCompactDisc, FaDownload, FaFolderOpen, FaHeart, FaHistory,
  FaListUl, FaMagic, FaMicrophoneAlt, FaMusic, FaPause, FaPlay, FaRandom, FaRedo, FaRegHeart, FaSearch,
  FaSlidersH, FaStar, FaStepBackward, FaStepForward, FaSync, FaTags, FaTrash, FaUser, FaVolumeUp,
} from "react-icons/fa";
import * as B from "./backend";
import type { Item, BackendState } from "./backend";
import { ACCENTS, EQ_FREQS, EQ_PRESETS, player, slim, usePlayer, useTime } from "./player";
import { syncLibrary, useSync } from "./sync";

// --------------------------------------------------------------------------
// navigation (module level, so the page survives closing the menu)
// --------------------------------------------------------------------------

type ListKind = "albums" | "artists" | "songs" | "genres" | "playlists" | "favourites" | "played" | "latest";
type View =
  | { kind: "home" }
  | { kind: "list"; list: ListKind; title: string }
  | { kind: "detail"; item: Item }
  | { kind: "now" }
  | { kind: "lyrics" }
  | { kind: "queue" }
  | { kind: "search" }
  | { kind: "eq" }
  | { kind: "downloads" }
  | { kind: "settings" };

let stack: View[] = [{ kind: "home" }];
const navListeners = new Set<() => void>();
const navEmit = () => navListeners.forEach((f) => f());
export const go = (v: View) => { stack = [...stack, v]; navEmit(); };
export const back = () => { if (stack.length > 1) { stack = stack.slice(0, -1); navEmit(); } };
const goHome = () => { stack = [{ kind: "home" }]; navEmit(); };

function useNav() {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set((n) => n + 1); navListeners.add(f); return () => { navListeners.delete(f); }; }, []);
  return stack[stack.length - 1];
}

// --------------------------------------------------------------------------
// style
// --------------------------------------------------------------------------

const ell: CSSProperties = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
const accent = () => ACCENTS[player.settings.accent] || ACCENTS["Steam Blue"];

// Steam marks the focused control with .gpfocus. Coloured buttons only keep
// their colour while unfocused, so the focus highlight always shows.
const CSS = `
.dt-btn { min-width: 0 !important; padding: 0 !important; margin: 0 !important; display: flex !important;
  align-items: center; justify-content: center; gap: 6px; border-radius: 10px !important; height: 38px;
  flex: 1; font-size: 12px; line-height: 1 !important; box-sizing: border-box; overflow: hidden; }
.dt-btn > span { line-height: 1 !important; white-space: nowrap; }
.dt-btn.dt-tool { flex-direction: column; gap: 4px; height: 44px; }
.dt-btn.dt-tool > span:last-child { font-size: 10px; opacity: .8; }
.dt-btn.dt-round { border-radius: 50% !important; flex: none; position: relative; overflow: visible; }
.dt-btn.dt-primary:not(.gpfocus) { background: var(--dt-accent) !important; color: #fff !important; }
.dt-btn .dt-on { color: var(--dt-accent); }
.dt-btn.gpfocus .dt-on { color: inherit; }
.dt-dot { position: absolute; bottom: 3px; left: 50%; width: 4px; height: 4px; margin-left: -2px;
  border-radius: 50%; background: var(--dt-accent); }
.dt-row { line-height: normal !important; box-sizing: border-box; }
.dt-lyrics { scrollbar-width: none; }
.dt-lyrics::-webkit-scrollbar { display: none; }
.dt-line { transition: opacity .3s ease, transform .3s ease, background .15s; transform-origin: center;
  border-radius: 8px; cursor: pointer; }
.dt-line.dt-lfocus { background: rgba(255,255,255,.12); opacity: 1 !important; }
`;

// --------------------------------------------------------------------------
// buttons
// --------------------------------------------------------------------------

function Btn(props: {
  icon?: ReactNode; label?: ReactNode; onClick: () => void; primary?: boolean; tool?: boolean;
  round?: number; active?: boolean; disabled?: boolean; style?: CSSProperties;
}) {
  const { icon, label, onClick, primary, tool, round, active, disabled, style } = props;
  const cls = ["dt-btn", primary && "dt-primary", tool && "dt-tool", round && "dt-round"].filter(Boolean).join(" ");
  const size = round ? { width: round, height: round, minWidth: round } : {};
  return (
    <DialogButton className={cls} onClick={onClick} disabled={disabled} style={{ ...size, ...style }}>
      {icon && <span className={active ? "dt-on" : undefined} style={{ display: "flex", fontSize: "inherit", opacity: 1 }}>{icon}</span>}
      {label && <span>{label}</span>}
      {round && active && <div className="dt-dot" />}
    </DialogButton>
  );
}

const BtnRow = ({ children, style }: { children: ReactNode; style?: CSSProperties }) => (
  <PanelSectionRow>
    <Focusable style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "nowrap", padding: "3px 0", ...style }} flow-children="horizontal">{children}</Focusable>
  </PanelSectionRow>
);

// --------------------------------------------------------------------------
// small building blocks
// --------------------------------------------------------------------------

function Art({ item, size, round }: { item: Item | null | undefined; size: number; round?: boolean }) {
  const url = B.artUrl(item, Math.max(96, size * 2));
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [url]);
  const style: CSSProperties = {
    width: size, height: size, minWidth: size, borderRadius: round ? "50%" : 6, objectFit: "cover",
    background: "rgba(255,255,255,0.08)", display: "flex", alignItems: "center", justifyContent: "center",
  };
  if (!url || bad) {
    const Icon = item?.Type === "MusicArtist" ? FaUser : item?.Type === "MusicAlbum" ? FaCompactDisc : FaMusic;
    return <div style={style}><Icon size={size * 0.4} style={{ opacity: 0.5 }} /></div>;
  }
  return <img src={url} style={style} loading="lazy" onError={() => setBad(true)} />;
}

function Row(props: {
  item?: Item; title: ReactNode; sub?: ReactNode; onClick: () => void; round?: boolean; active?: boolean;
  icon?: ReactNode; onOptions?: () => void; onSecondary?: () => void; secondaryLabel?: string; right?: ReactNode; action?: ReactNode;
}) {
  const { item, title, sub, onClick, round, active, icon, onOptions, onSecondary, secondaryLabel, right, action } = props;
  const row = (
      <DialogButton
        className="dt-row"
        onClick={onClick}
        onOptionsButton={onOptions}
        onOptionsActionDescription={onOptions ? "More" : undefined}
        onSecondaryButton={onSecondary}
        onSecondaryActionDescription={onSecondary ? secondaryLabel || "Add to queue" : undefined}
        style={{
          display: "flex", alignItems: "center", gap: 10, padding: "5px 8px", minWidth: 0, width: "100%",
          textAlign: "left", margin: action ? 0 : "0 0 3px 0", borderRadius: 8, ...(action ? { flex: 1 } : {}),
          ...(active ? { boxShadow: `inset 3px 0 0 ${accent()}` } : {}),
        }}
      >
        {icon ?? (item ? <Art item={item} size={38} round={round} /> : null)}
        <div style={{ flex: 1, minWidth: 0, lineHeight: "17px" }}>
          <div style={{ ...ell, fontSize: 14, color: active ? accent() : undefined }}>{title}</div>
          {sub ? <div style={{ ...ell, fontSize: 11, opacity: 0.65 }}>{sub}</div> : null}
        </div>
        {right}
      </DialogButton>
  );
  return (
    <PanelSectionRow>
      {action
        ? <Focusable style={{ display: "flex", gap: 4, alignItems: "stretch", marginBottom: 3 }} flow-children="horizontal">{row}{action}</Focusable>
        : row}
    </PanelSectionRow>
  );
}

function Header({ title }: { title: string }) {
  return (
    <BtnRow>
      <Btn icon={<FaChevronLeft />} onClick={back} style={{ flex: "none", width: 40, height: 34 }} />
      <div style={{ ...ell, flex: 1, fontWeight: "bold", fontSize: 15 }}>{title}</div>
      <Btn icon={<FaMusic />} onClick={goHome} style={{ flex: "none", width: 40, height: 34 }} />
    </BtnRow>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <PanelSectionRow><div style={{ fontSize: 12, opacity: 0.7, padding: "4px 0" }}>{children}</div></PanelSectionRow>
);

const Loading = () => <PanelSectionRow><div style={{ display: "flex", justifyContent: "center", padding: 10 }}><Spinner style={{ width: 28 }} /></div></PanelSectionRow>;

function subOf(i: Item): string {
  switch (i.Type) {
    case "Audio": return [B.artistOf(i), i.Album].filter(Boolean).join(" · ");
    case "MusicAlbum": return [i.AlbumArtist, i.ProductionYear].filter(Boolean).join(" · ");
    case "MusicArtist": return i.AlbumCount ? `${i.AlbumCount} albums` : "Artist";
    case "Playlist": return i.ChildCount ? `${i.ChildCount} songs` : "Playlist";
    case "MusicGenre": return "Genre";
    default: return "";
  }
}

const toast = (body: string, title = "DeckTunes") => toaster.toast({ title, body });
const errText = (e: unknown) => String((e as Error)?.message || e);

async function withSongs(item: Item, fn: (songs: Item[]) => void, shuffle = false) {
  try {
    const songs = await B.songsOf(item, shuffle);
    if (!songs.length) { toast("Nothing to play here"); return; }
    fn(songs);
  } catch (e) {
    toast(errText(e));
  }
}

async function startMix(item: Item) {
  try {
    const mix = await B.instantMix(item.Id);
    if (mix.length) player.playList(mix, 0, false, item);
    else toast("No mix for this one");
  } catch (e) {
    toast(errText(e));
  }
}

async function toggleFav(item: Item) {
  const fav = !item.UserData?.IsFavorite;
  if (await B.setFavourite(item.Id, fav)) {
    item.UserData = { ...(item.UserData || {}), IsFavorite: fav };
    player.setFavLocal(item.Id, fav);
    toast(item.Name, fav ? "Added to favourites" : "Removed from favourites");
  }
}

// ---- downloads (shared) ----------------------------------------------------

let watching = false;
let pending = new Set<string>(); // songs waiting or downloading

/** While downloads run, check on them now and then; stops by itself. */
function watchDownloads() {
  if (watching) return;
  watching = true;
  const tick = async () => {
    try {
      const d = await B.getDownloads();
      pending = new Set(d.active.filter((a) => a.state !== "error").map((a) => a.item.Id));
      await player.refreshDownloaded();
      const running = d.active.some((a) => a.state !== "error");
      if (running) { setTimeout(tick, 3000); return; }
      const failed = d.active.filter((a) => a.state === "error").length;
      toast(failed ? `Downloads finished, ${failed} failed` : "Downloads finished");
    } catch { /* try again later */ setTimeout(tick, 5000); return; }
    watching = false;
  };
  setTimeout(tick, 1500);
}

async function downloadItem(item: Item) {
  await withSongs(item, async (songs) => {
    const r = await B.download(songs.map(slim));
    toast(r.added ? `Downloading ${r.added} song${r.added > 1 ? "s" : ""}` : "Already downloaded");
    if (r.added) {
      for (const s of songs) if (!player.downloaded.has(s.Id)) pending.add(s.Id);
      player.emit();
      watchDownloads();
    }
  });
}

/** Download button beside a song, album or playlist. */
function DownloadBtn({ item }: { item: Item }) {
  const p = usePlayer();
  const saved = p.downloaded.has(item.Id);
  const busy = !saved && pending.has(item.Id);
  return (
    <Btn
      icon={saved ? <FaCheckCircle size={14} /> : busy ? <Spinner style={{ width: 16 }} /> : <FaDownload size={13} />}
      active={saved}
      onClick={() => (saved ? itemMenu(item) : busy ? go({ kind: "downloads" }) : downloadItem(item))}
      style={{ flex: "none", width: 38, height: "auto" }}
    />
  );
}

function itemMenu(item: Item) {
  const isSong = item.Type === "Audio";
  const saved = isSong && player.downloaded.has(item.Id);
  showContextMenu(
    <Menu label={item.Name}>
      <MenuItem onClick={() => withSongs(item, (s) => player.playList(s, 0, false, item))}>Play</MenuItem>
      {!isSong && <MenuItem onClick={() => withSongs(item, (s) => player.playList(s, 0, true, item), true)}>Shuffle</MenuItem>}
      <MenuItem onClick={() => withSongs(item, (s) => player.playNext(s))}>Play next</MenuItem>
      <MenuItem onClick={() => withSongs(item, (s) => player.addToQueue(s))}>Add to queue</MenuItem>
      <MenuItem onClick={() => startMix(item)}>Instant mix</MenuItem>
      {isSong && item.AlbumId && (
        <MenuItem onClick={() => go({ kind: "detail", item: { Id: item.AlbumId!, Name: item.Album || "Album", Type: "MusicAlbum", AlbumArtist: item.AlbumArtist, ImageTags: item.AlbumPrimaryImageTag ? { Primary: item.AlbumPrimaryImageTag } : undefined } })}>
          Go to album
        </MenuItem>
      )}
      <MenuItem onClick={() => toggleFav(item)}>{item.UserData?.IsFavorite ? "Remove from favourites" : "Add to favourites"}</MenuItem>
      {saved
        ? <MenuItem tone="destructive" onClick={async () => { await B.deleteDownloads([item.Id]); player.refreshDownloaded(); }}>Remove download</MenuItem>
        : <MenuItem onClick={() => downloadItem(item)}>Download</MenuItem>}
    </Menu>,
  );
}

/** One row for any kind of item. Songs play inside `context` when given. */
function ItemRow({ item, context, index }: { item: Item; context?: Item[]; index?: number; key?: string }) {
  const p = usePlayer();
  const isSong = item.Type === "Audio";
  const open = () => {
    if (isSong) {
      if (context && index !== undefined && index >= 0) p.playList(context, index, false);
      else p.playList([item], 0, false);
    } else go({ kind: "detail", item });
  };
  const canSave = isSong || item.Type === "MusicAlbum" || item.Type === "Playlist";
  return (
    <Row
      item={item}
      title={item.Name}
      sub={subOf(item)}
      round={item.Type === "MusicArtist"}
      active={isSong && p.current?.Id === item.Id}
      onClick={open}
      onOptions={() => itemMenu(item)}
      onSecondary={() => withSongs(item, (s) => { p.addToQueue(s); toast(item.Name, "Added to queue"); })}
      right={isSong ? (
        <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, opacity: 0.6 }}>
          {item.RunTimeTicks ? B.fmtTime(item.RunTimeTicks / 1e7) : null}
        </span>
      ) : null}
      action={canSave ? <DownloadBtn item={item} /> : undefined}
    />
  );
}

// --------------------------------------------------------------------------
// paged lists
// --------------------------------------------------------------------------

const PAGE = 40;

function usePaged(load: (start: number) => Promise<B.Page>, key: string) {
  const [items, setItems] = useState<Item[]>([]);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const more = async (reset = false) => {
    setBusy(true);
    try {
      const page = await load(reset ? 0 : items.length);
      setItems((old) => (reset ? page.items : [...old, ...page.items]));
      setTotal(page.total);
      setErr(null);
    } catch (e) {
      setErr(errText(e));
    }
    setBusy(false);
  };
  useEffect(() => { setItems([]); more(true); }, [key]);
  return { items, total, busy, err, more: () => more(false) };
}

function loaderFor(list: ListKind) {
  return (start: number): Promise<B.Page> => {
    const page = { StartIndex: start, Limit: PAGE };
    switch (list) {
      case "albums": return B.items({ ...page, IncludeItemTypes: "MusicAlbum", SortBy: "SortName" });
      case "songs": return B.items({ ...page, IncludeItemTypes: "Audio", SortBy: "SortName" });
      case "artists": return B.listFrom("/Artists/AlbumArtists", { ...page, SortBy: "SortName" });
      case "genres": return B.listFrom("/MusicGenres", { ...page, SortBy: "SortName", Recursive: "true" });
      case "playlists": return B.items({ ...page, IncludeItemTypes: "Playlist", MediaTypes: "Audio", SortBy: "SortName" });
      case "favourites": return B.items({ ...page, IncludeItemTypes: "Audio,MusicAlbum,MusicArtist,Playlist", Filters: "IsFavorite", SortBy: "SortName" });
      case "played": return B.items({ ...page, IncludeItemTypes: "Audio", Filters: "IsPlayed", SortBy: "DatePlayed", SortOrder: "Descending" });
      case "latest": return B.items({ ...page, ...B.NEWEST });
    }
  };
}

function ListView({ list, title }: { list: ListKind; title: string }) {
  const { items, total, busy, err, more } = usePaged(loaderFor(list), list);
  const songs = items.filter((i) => i.Type === "Audio");
  return (
    <PanelSection>
      <Header title={title} />
      {list === "songs" && (
        <BtnRow><Btn primary icon={<FaRandom />} label="Shuffle all songs" onClick={shuffleAll} /></BtnRow>
      )}
      {items.map((i) => (
        <ItemRow key={i.Id} item={i} context={i.Type === "Audio" ? songs : undefined} index={songs.indexOf(i)} />
      ))}
      {busy && <Loading />}
      {err && <Note>{err}</Note>}
      {!busy && !err && !items.length && <Note>Nothing here yet.</Note>}
      {!busy && items.length < total && (
        <PanelSectionRow><ButtonItem layout="below" onClick={more}>Load more ({total - items.length} left)</ButtonItem></PanelSectionRow>
      )}
    </PanelSection>
  );
}

async function shuffleAll() {
  try {
    const r = await B.items({ IncludeItemTypes: "Audio", SortBy: "Random", Limit: 300 });
    if (r.items.length) player.playList(r.items, 0, false);
  } catch (e) {
    toast(errText(e));
  }
}

// --------------------------------------------------------------------------
// album / artist / playlist / genre page
// --------------------------------------------------------------------------

function DetailView({ item }: { item: Item }) {
  const isArtist = item.Type === "MusicArtist";
  const isGenre = item.Type === "MusicGenre";
  const loader = (start: number): Promise<B.Page> => {
    if (isArtist) return B.items({ StartIndex: start, Limit: PAGE, IncludeItemTypes: "MusicAlbum", AlbumArtistIds: item.Id, SortBy: "ProductionYear,SortName", SortOrder: "Descending" });
    if (isGenre) return B.items({ StartIndex: start, Limit: PAGE, IncludeItemTypes: "MusicAlbum", GenreIds: item.Id, SortBy: "SortName" });
    if (item.Type === "Playlist") return B.items({ StartIndex: start, Limit: 200, ParentId: item.Id, Recursive: "false" });
    return B.items({ StartIndex: start, Limit: 200, ParentId: item.Id, IncludeItemTypes: "Audio", SortBy: "ParentIndexNumber,IndexNumber,SortName" });
  };
  const { items, total, busy, err, more } = usePaged(loader, item.Id);
  const p = usePlayer();
  const songs = items.filter((i) => i.Type === "Audio");
  const totalSec = songs.reduce((s, i) => s + (i.RunTimeTicks || 0) / 1e7, 0);
  const allSaved = songs.length > 0 && songs.every((s) => p.downloaded.has(s.Id));
  const [fav, setFav] = useState(!!item.UserData?.IsFavorite);

  return (
    <PanelSection>
      <Header title={item.Name} />
      <PanelSectionRow>
        <div style={{ display: "flex", gap: 12, alignItems: "center", padding: "4px 0 8px" }}>
          <Art item={item} size={96} round={isArtist} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: "bold", fontSize: 15, lineHeight: "18px" }}>{item.Name}</div>
            <div style={{ fontSize: 12, opacity: 0.7, marginTop: 3 }}>{subOf(item)}</div>
            {songs.length > 0 && <div style={{ fontSize: 11, opacity: 0.55, marginTop: 2 }}>{songs.length} songs · {Math.round(totalSec / 60)} min</div>}
          </div>
        </div>
      </PanelSectionRow>
      <BtnRow>
        <Btn primary icon={<FaPlay size={12} />} label="Play" onClick={() => withSongs(item, (s) => player.playList(s, 0, false, item))} />
        <Btn icon={<FaRandom size={12} />} label="Shuffle" onClick={() => withSongs(item, (s) => player.playList(s, 0, true, item), true)} />
      </BtnRow>
      <BtnRow style={{ marginTop: 4 }}>
        <Btn tool icon={<FaMagic />} label="Mix" onClick={() => startMix(item)} />
        <Btn tool icon={fav ? <FaHeart /> : <FaRegHeart />} active={fav} label="Favourite"
          onClick={async () => { await toggleFav(item); setFav(!!item.UserData?.IsFavorite); }} />
        <Btn tool icon={allSaved ? <FaCheckCircle /> : <FaDownload />} active={allSaved} label={allSaved ? "Saved" : "Download"}
          onClick={() => (allSaved ? go({ kind: "downloads" }) : downloadItem(item))} />
      </BtnRow>
      {items.map((i, n) => (
        i.Type === "Audio"
          ? <ItemRow key={i.Id + n} item={i} context={songs} index={songs.indexOf(i)} />
          : <ItemRow key={i.Id} item={i} />
      ))}
      {busy && <Loading />}
      {err && <Note>{err}</Note>}
      {!busy && items.length < total && (
        <PanelSectionRow><ButtonItem layout="below" onClick={more}>Load more</ButtonItem></PanelSectionRow>
      )}
    </PanelSection>
  );
}

// --------------------------------------------------------------------------
// now playing
// --------------------------------------------------------------------------

function Progress() {
  const t = useTime();
  const d = player.duration;
  return (
    <div>
      <SliderField
        value={Math.min(t, d || 0)}
        min={0}
        max={Math.max(1, Math.floor(d))}
        step={1}
        minimumDpadGranularity={5}
        bottomSeparator="none"
        onChange={(v) => player.seek(v)}
      />
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, opacity: 0.65, lineHeight: "14px" }}>
        <span>{B.fmtTime(t)}</span><span>-{B.fmtTime(Math.max(0, d - t))}</span>
      </div>
    </div>
  );
}

function PlayIcon({ size }: { size: number }) {
  const p = usePlayer();
  if (p.loading && !p.playing && p.current) return <Spinner style={{ width: size + 4 }} />;
  return p.playing ? <FaPause size={size} /> : <FaPlay size={size} style={{ marginLeft: size * 0.15 }} />;
}

function Transport({ big }: { big?: boolean }) {
  const p = usePlayer();
  if (!big) {
    return (
      <BtnRow>
        <Btn icon={<FaStepBackward size={14} />} onClick={() => p.prev()} />
        <Btn primary icon={<PlayIcon size={15} />} onClick={() => p.toggle()} style={{ flex: 1.3 }} />
        <Btn icon={<FaStepForward size={14} />} onClick={() => p.next()} />
      </BtnRow>
    );
  }
  return (
    <BtnRow style={{ justifyContent: "space-between" }}>
      <Btn round={34} icon={<FaRandom size={13} />} active={p.shuffle} onClick={() => p.toggleShuffle()} />
      <Btn round={42} icon={<FaStepBackward size={15} />} onClick={() => p.prev()} />
      <Btn round={52} primary icon={<PlayIcon size={19} />} onClick={() => p.toggle()} />
      <Btn round={42} icon={<FaStepForward size={15} />} onClick={() => p.next()} />
      <Btn
        round={34}
        active={p.repeat !== "off"}
        onClick={() => p.cycleRepeat()}
        icon={
          <span style={{ position: "relative", display: "flex" }}>
            <FaRedo size={13} />
            {p.repeat === "one" && <span style={{ position: "absolute", right: -7, top: -7, fontSize: 9, fontWeight: "bold" }}>1</span>}
          </span>
        }
      />
    </BtnRow>
  );
}

function MiniPlayer() {
  const p = usePlayer();
  const cur = p.current;
  if (!cur) return null;
  return (
    <>
      <Row item={cur} title={cur.Name} sub={p.error || B.artistOf(cur)} onClick={() => go({ kind: "now" })} active />
      <Transport />
    </>
  );
}

function NowView() {
  const p = usePlayer();
  const cur = p.current;
  if (!cur) return <PanelSection><Header title="Now playing" /><Note>Nothing is playing.</Note></PanelSection>;
  const fav = !!cur.UserData?.IsFavorite;
  const saved = p.downloaded.has(cur.Id);
  const saving = !saved && pending.has(cur.Id);
  return (
    <PanelSection>
      <Header title="Now playing" />
      <PanelSectionRow>
        <div style={{ display: "flex", justifyContent: "center", padding: "2px 0 6px" }}>
          <div style={{ boxShadow: `0 4px 18px ${accent()}44`, borderRadius: 8 }}><Art item={cur} size={150} /></div>
        </div>
      </PanelSectionRow>
      <PanelSectionRow>
        <div style={{ textAlign: "center", lineHeight: "18px" }}>
          <div style={{ ...ell, fontWeight: "bold", fontSize: 15 }}>{cur.Name}</div>
          <div style={{ ...ell, fontSize: 12, opacity: 0.7 }}>{[B.artistOf(cur), cur.Album].filter(Boolean).join(" · ")}</div>
          {p.error && <div style={{ fontSize: 11, color: "#ff6b6b" }}>{p.error}</div>}
        </div>
      </PanelSectionRow>
      <PanelSectionRow><Progress /></PanelSectionRow>
      <Transport big />
      <BtnRow>
        <Btn tool icon={fav ? <FaHeart /> : <FaRegHeart />} active={fav} label="Like" onClick={() => toggleFav(cur)} />
        <Btn tool icon={saved ? <FaCheckCircle /> : saving ? <Spinner style={{ width: 13 }} /> : <FaDownload />} active={saved} label={saved ? "Saved" : "Save"}
          onClick={() => (saved ? itemMenu(cur) : saving ? go({ kind: "downloads" }) : downloadItem(cur))} />
        <Btn tool icon={<FaMicrophoneAlt />} label="Lyrics" onClick={() => go({ kind: "lyrics" })} />
        <Btn tool icon={<FaListUl />} label="Queue" onClick={() => go({ kind: "queue" })} />
        <Btn tool icon={<FaMagic />} label="Mix" onClick={() => startMix(cur)} />
        <Btn tool icon={<FaSlidersH />} active={p.settings.eqOn} label="EQ" onClick={() => go({ kind: "eq" })} />
      </BtnRow>
      <PanelSectionRow>
        <SliderField
          icon={<FaVolumeUp />}
          value={Math.round(p.settings.volume * 100)}
          min={0} max={100} step={1}
          bottomSeparator="none"
          onChange={(v) => p.setVolume(v / 100)}
        />
      </PanelSectionRow>
    </PanelSection>
  );
}

// --------------------------------------------------------------------------
// lyrics
// --------------------------------------------------------------------------
// Kept light: the page only re-renders when the sung line changes (not on
// every time tick), each line is memoised, and the list moves with a GPU
// transform instead of scrolling.

type Line = { t: number; text: string };

function findLine(lines: Line[], t: number): number {
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function useActiveLine(lines: Line[]): number {
  const [idx, setIdx] = useState(() => findLine(lines, player.audio.currentTime + 0.2));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      const t = player.audio.currentTime + 0.2;
      const i = findLine(lines, t);
      setIdx((old) => (old === i ? old : i));
      // wake exactly when the next line starts, instead of waiting for the next tick
      const next = lines[i + 1];
      if (next && !player.audio.paused) {
        const ms = ((next.t - t) / (player.audio.playbackRate || 1)) * 1000;
        if (ms > 0 && ms < 15000) timer = setTimeout(update, ms + 10);
      }
    };
    update();
    const unsub = player.subscribeTime(update);
    return () => { unsub(); clearTimeout(timer); };
  }, [lines]);
  return idx;
}

const LyricLine = memo(function LyricLine({ text, t, dist, onPick }: { text: string; t: number; dist: number; onPick: (t: number) => void }) {
  const active = dist === 0;
  return (
    <Focusable
      className="dt-line"
      focusClassName="dt-lfocus"
      noFocusRing
      onActivate={() => onPick(t)}
      onClick={() => onPick(t)}
      style={{
        fontSize: 16,
        lineHeight: "21px",
        padding: "6px 8px",
        textAlign: "center",
        fontWeight: active ? "bold" : "normal",
        color: active ? "#fff" : undefined,
        opacity: active ? 1 : dist <= 2 ? 0.5 : 0.25,
        transform: active ? "scale(1.05)" : "scale(0.95)",
        textShadow: active ? `0 0 14px ${accent()}` : undefined,
      }}
    >
      {text || "\u266a"}
    </Focusable>
  );
});

function SyncedLyrics({ lines }: { lines: Line[] }) {
  const active = useActiveLine(lines);
  const box = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false); // a line has controller focus: stop following
  // follow the song: centre the sung line
  useEffect(() => {
    if (picking) return;
    const b = box.current;
    const el = b?.firstElementChild?.children[Math.max(0, active)] as HTMLElement | undefined;
    if (b && el) b.scrollTo({ top: el.offsetTop - b.clientHeight / 2 + el.offsetHeight / 2, behavior: "smooth" });
  }, [active, picking]);
  const pick = useMemo(() => (t: number) => {
    player.seek(t);
    if (player.audio.paused) player.toggle();
    setPicking(false);
  }, []);
  return (
    <div
      ref={box}
      className="dt-lyrics"
      onFocus={() => setPicking(true)}
      onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node)) setPicking(false); }}
      style={{ height: 300, overflowY: "auto", position: "relative" }}
    >
      <div style={{ padding: "130px 0" }}>
        {lines.map((l, i) => (
          <LyricLine key={i} text={l.text} t={l.t} dist={Math.min(3, Math.abs(i - active))} onPick={pick} />
        ))}
      </div>
    </div>
  );
}

/** Song and play controls, kept at the top so they're always in view. */
function LyricsBar() {
  const p = usePlayer();
  const cur = p.current!;
  return (
    <BtnRow style={{ gap: 8 }}>
      <Art item={cur} size={36} />
      <div style={{ flex: 1, minWidth: 0, lineHeight: "16px" }}>
        <div style={{ ...ell, fontSize: 13, fontWeight: "bold" }}>{cur.Name}</div>
        <div style={{ ...ell, fontSize: 11, opacity: 0.65 }}>{B.artistOf(cur)}</div>
      </div>
      <Btn round={34} icon={<FaStepBackward size={12} />} onClick={() => p.prev()} />
      <Btn round={42} primary icon={<PlayIcon size={15} />} onClick={() => p.toggle()} />
      <Btn round={34} icon={<FaStepForward size={12} />} onClick={() => p.next()} />
    </BtnRow>
  );
}

function LyricsView() {
  const p = usePlayer();
  const cur = p.current;
  useEffect(() => { p.loadLyrics(); }, [cur?.Id]);
  const ly = p.lyrics;
  const lines = useMemo(() => ly?.synced || [], [ly]);

  return (
    <PanelSection>
      <Header title="Lyrics" />
      {!cur && <Note>Nothing is playing.</Note>}
      {cur && <LyricsBar />}
      {cur && !ly && <Loading />}
      {ly && (ly.none || ly.error) && <Note>{ly.error ? ly.error : "No lyrics found for this song."}</Note>}
      {lines.length > 0 && <PanelSectionRow><SyncedLyrics lines={lines} /></PanelSectionRow>}
      {ly?.plain && (
        <PanelSectionRow>
          <div style={{ whiteSpace: "pre-wrap", fontSize: 13, lineHeight: "19px", opacity: 0.9 }}>{ly.plain}</div>
        </PanelSectionRow>
      )}
      {lines.length > 0 && <Note>Tap a line, or pick one with the D-pad and press A, to jump there.</Note>}
      {ly?.source && <Note>Lyrics from {ly.source}</Note>}
    </PanelSection>
  );
}

// --------------------------------------------------------------------------
// queue
// --------------------------------------------------------------------------

function QueueView() {
  const p = usePlayer();
  const cur = p.current;
  const next = p.upNext;
  return (
    <PanelSection>
      <Header title="Queue" />
      {cur && <Note>Now playing</Note>}
      {cur && <Row item={cur} title={cur.Name} sub={B.artistOf(cur)} active onClick={() => go({ kind: "now" })} />}
      <Note>Up next · {next.length} songs{p.shuffle ? " · shuffled" : ""}</Note>
      {next.slice(0, 100).map((i, k) => (
        <Row
          key={i.Id + k}
          item={i}
          title={i.Name}
          sub={B.artistOf(i)}
          onClick={() => p.jumpTo(p.pos + 1 + k)}
          onSecondary={() => p.removeAt(p.pos + 1 + k)}
          secondaryLabel="Remove"
          onOptions={() => showContextMenu(
            <Menu label={i.Name}>
              <MenuItem onClick={() => p.jumpTo(p.pos + 1 + k)}>Play now</MenuItem>
              <MenuItem tone="destructive" onClick={() => p.removeAt(p.pos + 1 + k)}>Remove from queue</MenuItem>
            </Menu>,
          )}
        />
      ))}
      {next.length > 100 && <Note>…and {next.length - 100} more</Note>}
      {next.length > 0 && <BtnRow><Btn icon={<FaTrash size={12} />} label="Clear up next" onClick={() => p.clearUpNext()} /></BtnRow>}
    </PanelSection>
  );
}

// --------------------------------------------------------------------------
// search
// --------------------------------------------------------------------------

let lastQuery = "";

// Typed in a window of its own: Steam's keyboard opens behind the side menu.
function SearchModal({ closeModal }: { closeModal?: () => void }) {
  const [q, setQ] = useState(lastQuery);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) { lastQuery = q.trim(); navEmit(); }
    closeModal?.();
    setTimeout(() => Navigation.OpenQuickAccessMenu(QuickAccessTab.Decky), 200); // back to the results
  };
  return (
    <ConfirmModal strTitle="Search" strOKButtonText="Search" onOK={() => finish(true)} onCancel={() => finish(false)} closeModal={closeModal}>
      <TextField label="Artists, albums, songs" value={q} focusOnMount bShowClearAction
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") finish(true); }} />
    </ConfirmModal>
  );
}

function askSearch() {
  showModal(<SearchModal />);
  Navigation.CloseSideMenus();
}

function SearchView() {
  const q = lastQuery;
  const [res, setRes] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setRes([]); setBusy(false); return; }
    let live = true;
    setBusy(true);
    const h = setTimeout(async () => {
      try {
        const [artists, rest] = await Promise.all([
          B.listFrom("/Artists", { searchTerm: q, Limit: 6 }),
          B.items({ searchTerm: q, IncludeItemTypes: "MusicAlbum,Audio,Playlist", Limit: 40 }),
        ]);
        if (live) setRes([...artists.items, ...rest.items]);
      } catch { if (live) setRes([]); }
      if (live) setBusy(false);
    }, 350);
    return () => { live = false; clearTimeout(h); };
  }, [q]);
  const groups: [string, Item[]][] = [
    ["Artists", res.filter((i) => i.Type === "MusicArtist")],
    ["Albums", res.filter((i) => i.Type === "MusicAlbum")],
    ["Songs", res.filter((i) => i.Type === "Audio")],
    ["Playlists", res.filter((i) => i.Type === "Playlist")],
  ];
  return (
    <PanelSection>
      <Header title="Search" />
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={askSearch}><FaSearch size={12} /> {q || "Artists, albums, songs"}</ButtonItem>
      </PanelSectionRow>
      {busy && <Loading />}
      {!busy && q.trim().length >= 2 && !res.length && <Note>No results.</Note>}
      {groups.map(([name, list]) => list.length ? (
        <div key={name}>
          <Note>{name}</Note>
          {list.map((i) => <ItemRow key={i.Id} item={i} context={name === "Songs" ? list : undefined} index={list.indexOf(i)} />)}
        </div>
      ) : null)}
    </PanelSection>
  );
}

// --------------------------------------------------------------------------
// downloads
// --------------------------------------------------------------------------

function DownloadsView() {
  const p = usePlayer();
  const [info, setInfo] = useState<B.DownloadInfo | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    B.getDownloads().then((d) => { if (live) setInfo(d); }).catch(() => undefined);
    return () => { live = false; };
  }, [tick]);
  const running = !!info?.active.some((a) => a.state !== "error");
  useEffect(() => {
    if (!running) { p.refreshDownloaded(); return; }
    const h = setInterval(() => setTick((n) => n + 1), 1000); // only while something downloads
    return () => clearInterval(h);
  }, [running]);

  if (!info) return <PanelSection><Header title="Downloads" /><Loading /></PanelSection>;

  const songs = info.saved
    .map((s) => s.item)
    .sort((a, b) => (B.artistOf(a) + (a.Album || "")).localeCompare(B.artistOf(b) + (b.Album || "")) || (a.IndexNumber || 0) - (b.IndexNumber || 0));
  const failed = info.active.filter((a) => a.state === "error");
  const queued = info.active.filter((a) => a.state !== "error");
  const remove = async (ids: string[]) => { await B.deleteDownloads(ids); setTick((n) => n + 1); p.refreshDownloaded(); };

  return (
    <PanelSection>
      <Header title="Downloads" />
      <Note>{songs.length} songs · {B.fmtBytes(info.bytes)} · {info.quality === "original" ? "Original quality" : `MP3 ${info.quality} kbps`}</Note>
      {songs.length > 0 && (
        <BtnRow>
          <Btn primary icon={<FaPlay size={12} />} label="Play" onClick={() => p.playList(songs, 0, false)} />
          <Btn icon={<FaRandom size={12} />} label="Shuffle" onClick={() => p.playList(songs, Math.floor(Math.random() * songs.length), true)} />
        </BtnRow>
      )}

      {queued.length > 0 && (
        <>
          <Note>Downloading · {queued.length} left</Note>
          {queued.slice(0, 5).map((a) => {
            const pct = a.total ? Math.round((a.got / a.total) * 100) : 0;
            return (
              <PanelSectionRow key={a.item.Id}>
                <div style={{ padding: "2px 0 6px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                    <span style={{ ...ell, flex: 1 }}>{a.item.Name}</span>
                    <span style={{ opacity: 0.6, marginLeft: 6 }}>
                      {a.state === "queued" ? "Waiting" : a.total ? `${pct}%` : B.fmtBytes(a.got)}
                    </span>
                  </div>
                  <div style={{ height: 3, borderRadius: 2, background: "rgba(255,255,255,0.12)", marginTop: 4, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${a.total ? pct : a.state === "downloading" ? 50 : 0}%`, background: accent(), transition: "width .5s" }} />
                  </div>
                </div>
              </PanelSectionRow>
            );
          })}
          <BtnRow><Btn label="Cancel downloads" onClick={async () => { await B.cancelDownloads(); setTick((n) => n + 1); }} /></BtnRow>
        </>
      )}

      {failed.length > 0 && (
        <>
          <Note><span style={{ color: "#ff6b6b" }}>{failed.length} failed: {failed[0].error}</span></Note>
          <BtnRow>
            <Btn label="Try again" onClick={async () => { await B.download(failed.map((f) => f.item)); setTick((n) => n + 1); }} />
            <Btn label="Clear" onClick={async () => { await B.clearFailedDownloads(); setTick((n) => n + 1); }} />
          </BtnRow>
        </>
      )}

      {!songs.length && !queued.length && (
        <Note>Nothing downloaded yet. Press the download button next to a song, album or playlist.</Note>
      )}
      {songs.map((s, i) => (
        <Row
          key={s.Id}
          item={s}
          title={s.Name}
          sub={subOf(s)}
          active={p.current?.Id === s.Id}
          onClick={() => p.playList(songs, i, false)}
          onSecondary={() => remove([s.Id])}
          secondaryLabel="Remove download"
          onOptions={() => showContextMenu(
            <Menu label={s.Name}>
              <MenuItem onClick={() => p.playNext([s])}>Play next</MenuItem>
              <MenuItem onClick={() => p.addToQueue([s])}>Add to queue</MenuItem>
              <MenuItem tone="destructive" onClick={() => remove([s.Id])}>Remove download</MenuItem>
              {s.AlbumId && (
                <MenuItem tone="destructive" onClick={() => remove(songs.filter((x) => x.AlbumId === s.AlbumId).map((x) => x.Id))}>
                  Remove the whole album
                </MenuItem>
              )}
            </Menu>,
          )}
        />
      ))}
      <Note>Saved in {info.dir}</Note>
    </PanelSection>
  );
}

// --------------------------------------------------------------------------
// equalizer
// --------------------------------------------------------------------------

function EqView() {
  const p = usePlayer();
  const s = p.settings;
  return (
    <PanelSection>
      <Header title="Equalizer" />
      <PanelSectionRow>
        <ToggleField label="Equalizer" checked={s.eqOn} onChange={(v) => p.updateSettings({ eqOn: v })} />
      </PanelSectionRow>
      <PanelSectionRow>
        <DropdownItem
          label="Preset"
          rgOptions={[...Object.keys(EQ_PRESETS), "Custom"].map((k) => ({ data: k, label: k }))}
          selectedOption={s.eqPreset}
          onChange={(o) => {
            if (o.data === "Custom") p.updateSettings({ eqPreset: "Custom" });
            else p.updateSettings({ eqPreset: o.data, eqGains: [...EQ_PRESETS[o.data]], eqOn: true });
          }}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <SliderField label="Preamp" value={s.preamp} min={-12} max={12} step={1} showValue valueSuffix=" dB"
          onChange={(v) => p.updateSettings({ preamp: v })} />
      </PanelSectionRow>
      {EQ_FREQS.map((f, i) => (
        <PanelSectionRow key={f}>
          <SliderField
            label={f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`}
            value={s.eqGains[i] ?? 0}
            min={-12} max={12} step={1} showValue valueSuffix=" dB"
            disabled={!s.eqOn}
            onChange={(v) => {
              const g = [...s.eqGains];
              g[i] = v;
              p.updateSettings({ eqGains: g, eqPreset: "Custom" });
            }}
          />
        </PanelSectionRow>
      ))}
    </PanelSection>
  );
}

// --------------------------------------------------------------------------
// settings
// --------------------------------------------------------------------------

const QUALITIES: [B.Quality, string][] = [
  ["original", "Original (lossless)"],
  ["320", "MP3 320 kbps"],
  ["256", "MP3 256 kbps"],
  ["192", "MP3 192 kbps"],
  ["128", "MP3 128 kbps"],
];

function DownloadSettings() {
  const [info, setInfo] = useState<B.DownloadInfo | null>(null);
  useEffect(() => { B.getDownloads().then(setInfo).catch(() => undefined); }, []);
  if (!info) return <Loading />;
  const set = async (s: Record<string, any>) => setInfo(await B.setDownloadSettings(s));
  const pickFolder = async () => {
    try {
      // 1 = folder picker
      const r = await openFilePicker(1 as any, info.dir, false, true);
      if (r?.path) await set({ dir: r.path });
    } catch { /* closed without picking */ }
  };
  return (
    <>
      <PanelSectionRow>
        <DropdownItem
          label="Download quality"
          description={info.quality === "original"
            ? "Original files (FLAC for formats the Deck can't play)"
            : `MP3 at up to ${info.quality} kbps. Takes less space.`}
          rgOptions={QUALITIES.map(([k, label]) => ({ data: k, label }))}
          selectedOption={info.quality}
          onChange={(o) => set({ quality: o.data })}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <ToggleField label="Play downloaded copies" description="Use the saved file instead of streaming. Saves data and works offline."
          checked={info.preferDownloads} onChange={(v) => set({ preferDownloads: v })} />
      </PanelSectionRow>
      <PanelSectionRow>
        <div style={{ fontSize: 12, opacity: 0.75, wordBreak: "break-all", padding: "2px 0 6px" }}>Folder: {info.dir}</div>
      </PanelSectionRow>
      <BtnRow>
        <Btn icon={<FaFolderOpen size={13} />} label="Change folder" onClick={pickFolder} />
        <Btn label="Default" onClick={() => set({ dir: "" })} style={{ flex: 0.6 }} />
      </BtnRow>
      <Note>Songs you already saved stay where they are when the folder changes. Pick a folder on the SD card to keep the internal drive free.</Note>
    </>
  );
}

// ---- updates ---------------------------------------------------------------

let updateInfo: B.UpdateInfo | null = null;
const UPDATE_KEY = "decktunes:lastUpdateCheck";

/** Once a day at most, look for a new release and mention it. */
export async function autoCheckUpdate() {
  if (!player.settings.autoUpdate) return;
  const last = Number(localStorage.getItem(UPDATE_KEY) || 0);
  if (Date.now() - last < 24 * 3600 * 1000) return;
  localStorage.setItem(UPDATE_KEY, String(Date.now()));
  const u = await B.checkUpdate().catch(() => null);
  if (u?.ok && u.available) {
    updateInfo = u;
    toast(`Version ${u.latest} is out. Update it from Settings.`, "DeckTunes update");
  }
}

function UpdateSettings() {
  const p = usePlayer();
  const [u, setU] = useState<B.UpdateInfo | null>(updateInfo);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    const r = await B.checkUpdate().catch((e) => ({ ok: false, error: errText(e) }) as B.UpdateInfo);
    localStorage.setItem(UPDATE_KEY, String(Date.now()));
    updateInfo = r;
    setU(r);
    setBusy(false);
  };
  const install = async () => {
    if (!u) return;
    try {
      await B.installUpdate(u); // Decky shows "Update DeckTunes?" next
    } catch (e) {
      toast(errText(e));
    }
  };
  let status = "";
  if (u && !u.ok) status = u.error || "Couldn't check for updates";
  else if (u?.available) status = `Version ${u.latest} is available (you have ${u.current}).`;
  else if (u) status = u.latest ? `You're up to date (${u.current}).` : "No releases yet.";
  return (
    <>
      <PanelSectionRow>
        <ToggleField label="Check for updates" description="Looks for a new version on GitHub once a day"
          checked={p.settings.autoUpdate} onChange={(v) => p.updateSettings({ autoUpdate: v })} />
      </PanelSectionRow>
      {status && <Note>{status}</Note>}
      {u?.available && u.notes && (
        <PanelSectionRow>
          <div style={{ fontSize: 11, opacity: 0.7, whiteSpace: "pre-wrap", maxHeight: 120, overflow: "hidden" }}>{u.notes}</div>
        </PanelSectionRow>
      )}
      <BtnRow>
        {u?.available
          ? <Btn primary icon={<FaDownload size={12} />} label={`Update to ${u.latest}`} onClick={install} />
          : <Btn label={busy ? "Checking…" : "Check now"} disabled={busy} onClick={check} />}
      </BtnRow>
    </>
  );
}

function SettingsView({ state, onSignOut }: { state: BackendState; onSignOut: () => void }) {
  const p = usePlayer();
  const s = p.settings;
  return (
    <>
      <PanelSection>
        <Header title="Settings" />
        <Note>Signed in to {state.serverName || state.server} as {state.userName}</Note>
        <PanelSectionRow>
          <DropdownItem
            label="Accent colour"
            rgOptions={Object.keys(ACCENTS).map((k) => ({ data: k, label: <span><span style={{ color: ACCENTS[k] }}>●</span> {k}</span> }))}
            selectedOption={s.accent}
            onChange={(o) => p.updateSettings({ accent: o.data })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <DropdownItem
            label="Streaming quality"
            description={s.quality === "original"
              ? "Original files. Formats the Deck can't play are converted to lossless FLAC."
              : `MP3 at up to ${s.quality} kbps. Uses less data; lower quality.`}
            rgOptions={QUALITIES.map(([k, label]) => ({ data: k, label }))}
            selectedOption={s.quality}
            onChange={(o) => p.updateSettings({ quality: o.data })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField label="Lyrics from the web" description="Use LRCLIB when your server has no lyrics" checked={s.webLyrics}
            onChange={(v) => p.updateSettings({ webLyrics: v })} />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField label="Report plays to Jellyfin" description="Play counts and 'recently played'" checked={s.report}
            onChange={(v) => p.updateSettings({ report: v })} />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField label="Remember the queue" description="Pick up where you left off after a restart" checked={s.resume}
            onChange={(v) => p.updateSettings({ resume: v })} />
        </PanelSectionRow>
        <BtnRow><Btn icon={<FaSlidersH size={13} />} label="Equalizer" onClick={() => go({ kind: "eq" })} /></BtnRow>
      </PanelSection>
      <PanelSection title="Downloads">
        <DownloadSettings />
      </PanelSection>
      <PanelSection title="Updates">
        <UpdateSettings />
      </PanelSection>
      <PanelSection>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={onSignOut}>Sign out</ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}

// --------------------------------------------------------------------------
// home
// --------------------------------------------------------------------------

function Shelf({ title, load, rev }: { title: string; load: () => Promise<Item[]>; rev?: unknown }) {
  const [items, setItems] = useState<Item[] | null>(null);
  useEffect(() => { if (rev !== null) load().then(setItems).catch(() => setItems((old) => old ?? [])); }, [rev]);
  if (items && !items.length) return null;
  return (
    <>
      <Note>{title}</Note>
      <PanelSectionRow>
        <Focusable style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }} flow-children="horizontal">
          {items === null ? <Spinner style={{ width: 24 }} /> : items.map((i) => (
            <DialogButton
              key={i.Id}
              onClick={() => (i.Type === "Audio" ? player.playList([i], 0) : go({ kind: "detail", item: i }))}
              onOptionsButton={() => itemMenu(i)}
              style={{ minWidth: 84, width: 84, padding: 4, display: "flex", flexDirection: "column", alignItems: "center", gap: 4, borderRadius: 8 }}
            >
              <Art item={i} size={74} round={i.Type === "MusicArtist"} />
              <div style={{ ...ell, width: 76, fontSize: 11, textAlign: "center" }}>{i.Name}</div>
            </DialogButton>
          ))}
        </Focusable>
      </PanelSectionRow>
    </>
  );
}

function HomeView({ onSettings }: { onSettings: () => void }) {
  const p = usePlayer();
  const s = useSync();
  const visible = useQuickAccessVisible(); // reload when the menu is opened again
  const lib: [ListKind, string, ReactNode][] = [
    ["albums", "Albums", <FaCompactDisc />],
    ["artists", "Artists", <FaUser />],
    ["songs", "Songs", <FaMusic />],
    ["genres", "Genres", <FaTags />],
    ["playlists", "Playlists", <FaListUl />],
    ["favourites", "Favourites", <FaStar />],
    ["played", "Recently played", <FaHistory />],
    ["latest", "Recently added", <FaClock />],
  ];
  return (
    <>
      {p.current && <PanelSection title="Now playing"><MiniPlayer /></PanelSection>}
      <PanelSection>
        <BtnRow>
          <Btn tool icon={<FaSearch />} label="Search" onClick={() => { go({ kind: "search" }); if (!lastQuery) askSearch(); }} />
          <Btn tool icon={<FaRandom />} label="Shuffle" onClick={shuffleAll} />
          <Btn tool icon={<FaDownload />} label="Downloads" onClick={() => go({ kind: "downloads" })} />
          <Btn tool icon={<FaCog />} label="Settings" onClick={onSettings} />
        </BtnRow>
        <Shelf rev={visible ? s.rev : null} title="Recently added" load={() => B.latestAlbums(12)} />
        {p.recent.length > 0 && <Shelf title="Jump back in" load={async () => p.recent} />}
      </PanelSection>
      <PanelSection title="Library">
        <BtnRow>
          <Btn icon={<FaSync size={12} />} disabled={s.busy}
            label={!s.busy ? "Sync library" : s.pct === null ? "Syncing…" : `Scanning… ${s.pct}%`}
            onClick={async () => { const m = await syncLibrary(); if (m) toast(m); }} />
        </BtnRow>
        {lib.map(([k, title, icon]) => (
          <Row key={k} title={title} icon={<div style={{ width: 22, display: "flex", justifyContent: "center", color: accent() }}>{icon}</div>}
            onClick={() => go({ kind: "list", list: k, title })} />
        ))}
      </PanelSection>
    </>
  );
}

// --------------------------------------------------------------------------
// sign in
// --------------------------------------------------------------------------

function LoginView({ state, onDone }: { state: BackendState | null; onDone: (s: BackendState) => void }) {
  const [server, setServer] = useState(state?.server || "");
  const [user, setUser] = useState(state?.userName || "");
  const [pass, setPass] = useState("");
  const [insecure, setInsecure] = useState(!!state?.insecure);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    const r = await B.login(server, user, pass, insecure).catch((e) => ({ ok: false, error: String(e) }) as B.Result);
    setBusy(false);
    if (r.ok && (r as any).state) { setPass(""); onDone((r as any).state); }
    else setErr(r.error || "Sign in failed");
  };
  return (
    <PanelSection title="Sign in to Jellyfin">
      <PanelSectionRow>
        <TextField label="Server address" description="e.g. 192.168.1.20:8096 or https://jellyfin.example.com" value={server} onChange={(e) => setServer(e.target.value)} />
      </PanelSectionRow>
      <PanelSectionRow>
        <TextField label="Username" value={user} onChange={(e) => setUser(e.target.value)} />
      </PanelSectionRow>
      <PanelSectionRow>
        <TextField label="Password" bIsPassword value={pass} onChange={(e) => setPass(e.target.value)} />
      </PanelSectionRow>
      <PanelSectionRow>
        <ToggleField label="Allow self-signed certificate" checked={insecure} onChange={setInsecure} />
      </PanelSectionRow>
      <BtnRow>
        <Btn primary label={busy ? "Signing in…" : "Sign in"} disabled={busy || !server || !user} onClick={submit} />
      </BtnRow>
      {err && <Note><span style={{ color: "#ff6b6b" }}>{err}</span></Note>}
      <Note>Your password is only used to sign in. DeckTunes keeps the session token, not the password.</Note>
    </PanelSection>
  );
}

// --------------------------------------------------------------------------
// root
// --------------------------------------------------------------------------

let cachedState: BackendState | null = null;
export const setCachedState = (s: BackendState | null) => { cachedState = s; if (s) B.setPort(s.port); };

function Page({ state, setState }: { state: BackendState; setState: (s: BackendState) => void }) {
  const view = useNav();
  if (!state.signedIn) {
    return <LoginView state={state} onDone={(s) => { setCachedState(s); setState(s); player.load(); player.refreshDownloaded(); goHome(); }} />;
  }
  const signOut = async () => {
    player.stopAll();
    player.queue = []; player.order = []; player.pos = -1; player.persist();
    await B.logout();
    const s = await B.getState();
    setCachedState(s); setState(s); goHome();
  };
  switch (view.kind) {
    case "list": return <ListView key={view.list} list={view.list} title={view.title} />;
    case "detail": return <DetailView key={view.item.Id} item={view.item} />;
    case "now": return <NowView />;
    case "lyrics": return <LyricsView />;
    case "queue": return <QueueView />;
    case "search": return <SearchView />;
    case "eq": return <EqView />;
    case "downloads": return <DownloadsView />;
    case "settings": return <SettingsView state={state} onSignOut={signOut} />;
    default: return <HomeView onSettings={() => go({ kind: "settings" })} />;
  }
}

export function Content() {
  const [state, setState] = useState<BackendState | null>(cachedState);
  usePlayer(); // re-colour when the accent changes
  useEffect(() => {
    if (!cachedState) B.getState().then((s) => { setCachedState(s); setState(s); });
  }, []);
  return (
    <div style={{ "--dt-accent": accent() } as CSSProperties}>
      <style>{CSS}</style>
      {state ? <Page state={state} setState={setState} /> : <PanelSection><Loading /></PanelSection>}
    </div>
  );
}

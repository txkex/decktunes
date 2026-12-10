<div align="center">

<img src="assets/logo.svg" width="120" alt="DeckTunes logo">

# DeckTunes

**Your Jellyfin music in the Steam Deck's Quick Access Menu.**

[![Release](https://img.shields.io/github/v/release/txkex/decktunes?style=for-the-badge&color=66c0f4&label=release)](https://github.com/txkex/decktunes/releases/latest)
[![Steam Deck](https://img.shields.io/badge/Steam%20Deck-Decky%20Loader-1a9fff?style=for-the-badge&logo=steamdeck&logoColor=white)](https://decky.xyz)
[![Jellyfin](https://img.shields.io/badge/Jellyfin-supported-00a4dc?style=for-the-badge&logo=jellyfin&logoColor=white)](https://jellyfin.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-2bbd6e?style=for-the-badge)](LICENSE)

### [⬇️ Download](https://github.com/txkex/decktunes/releases/latest) &nbsp;·&nbsp; [📦 Install](#install) &nbsp;·&nbsp; [🐞 Report a problem](https://github.com/txkex/decktunes/issues)

</div>

<br>

## Features

<table>
<tr>
<td width="50%" valign="top">

### 🎮 Plays while you game
Music keeps going after you close the menu.

</td>
<td width="50%" valign="top">

### 📚 Your whole library
Albums, artists, playlists, favourites and search.

</td>
</tr>
<tr>
<td valign="top">

### 🎤 Synced lyrics
From your server or LRCLIB.

</td>
<td valign="top">

### 🎚️ Equalizer
10 bands and 13 presets.

</td>
</tr>
<tr>
<td valign="top">

### ⬇️ Offline downloads
Save music to the Deck or SD card.

</td>
<td valign="top">

### 💎 Lossless streaming
Or MP3, to save data.

</td>
</tr>
</table>

## Install

Needs [Decky Loader](https://decky.xyz).

1. In Decky's settings, turn on **Developer mode**.
2. **Developer → Install plugin from URL**, and paste:
   ```
   https://github.com/txkex/decktunes/releases/latest/download/DeckTunes.zip
   ```
3. Open **DeckTunes** and sign in to your Jellyfin server.

Updates show up in **Settings → Updates**.

## Controls

| Button | Action |
|---|---|
| <kbd>A</kbd> | Play / open |
| <kbd>X</kbd> | Add to queue |
| <kbd>≡</kbd> | More options |

## Building

```sh
pnpm install
pnpm build
```

## License

[MIT](LICENSE)

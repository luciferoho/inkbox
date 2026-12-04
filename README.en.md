<div align="center">

![](./docs/banner.svg)

[Download latest](https://github.com/luciferoho/inkbox/releases/latest) · [Issues](https://github.com/luciferoho/inkbox/issues) · [Design Spec](./DESIGN.md)

</div>

***

简体中文 | [English](./README.en.md)

***

## Introduction

Inkbox (墨匣) is a local-first desktop Markdown editor — live WYSIWYG rendering, a multi-tab workspace, deep table editing, and a Typora theme ecosystem. Built on Electron + Vue 3 + TypeScript.

The interface follows a "workbench" layout: a persistent **ink rail** on the left edge, collapsible side panels, and multiple tabs — everything can be tucked away with one click while writing. Visually it is grounded in warm cream paper with a single teal accent: the accent color only appears on "colored elements" such as heading beads, links, and table headers, while everything else stays neutrally papery. The full design spec lives in [DESIGN.md](./DESIGN.md).

## UI Preview

All screenshots below are captured from the bundled [showcase document](./samples/展示样张.md):

<table>
  <tr>
    <th width="50%">WYSIWYG · Light</th>
    <th width="50%">Split · Light (source ⇄ preview sync)</th>
  </tr>
  <tr>
    <td align="center"><img src="./docs/shot-wysiwyg-light.png" width="100%" alt="WYSIWYG mode, light" /></td>
    <td align="center"><img src="./docs/shot-split-light.png" width="100%" alt="Split mode, light" /></td>
  </tr>
  <tr>
    <th width="50%">WYSIWYG · Dark</th>
    <th width="50%">Preview · Dark</th>
  </tr>
  <tr>
    <td align="center"><img src="./docs/shot-wysiwyg-dark.png" width="100%" alt="WYSIWYG mode, dark" /></td>
    <td align="center"><img src="./docs/shot-preview-dark.png" width="100%" alt="Preview mode, dark" /></td>
  </tr>
</table>

## Typora Theme Compatibility

Inkbox is compatible with popular Typora themes: drop a downloaded theme into the theme folder (**Settings → Theme → Open theme folder** in the app) and switch to it in Settings. Light/dark variant following and multi-swatch color families are supported.

| Theme           | Variants        | Official                                                                                          | Download                                                                                    |
| --------------- | --------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| phycat          | 11 color swatches | [sumruler/typora-theme-phycat](https://github.com/sumruler/typora-theme-phycat)                   | [Releases](https://github.com/sumruler/typora-theme-phycat/releases)                         |
| esther-inspired | Light / Dark    | [lisitan/esther-obsidian-typora-themes](https://github.com/lisitan/esther-obsidian-typora-themes) | [Releases](https://github.com/lisitan/esther-obsidian-typora-themes/releases)                |
| eyes-green      | Light / Dark    | [aqimake/typora-eyes-green-theme](https://github.com/aqimake/typora-eyes-green-theme)             | [Releases](https://github.com/aqimake/typora-eyes-green-theme/releases)                      |
| vue             | Light / Dark    | [blinkfox/typora-vue-theme](https://github.com/blinkfox/typora-vue-theme)                         | [Direct download](https://codeload.github.com/blinkfox/typora-vue-theme/zip/master)          |
| morandigarden   | Light           | [Kitsunee-CN/MorandiGarden](https://github.com/Kitsunee-CN/MorandiGarden)                         | [Releases](https://github.com/Kitsunee-CN/MorandiGarden/releases)                            |
| orangeheart     | Light           | [evgo2017/typora-theme-orange-heart](https://github.com/evgo2017/typora-theme-orange-heart)       | [Direct download](https://github.com/evgo2017/typora-theme-orange-heart/blob/master/orangeheart.css) |
| kiro            | Dark            | [mooonu/typora-kiro-theme](https://github.com/mooonu/typora-kiro-theme)                           | [Releases](https://github.com/mooonu/typora-kiro-theme/releases)                             |
| sonnet          | Light / Dark    | —                                                                                                 | [Direct download](https://codeload.github.com/bexino/sonnet/zip/refs/heads/main)             |
| claude-like     | Light / Dark / Grey | [Muyiiiii/Typora_Claude-Like_Theme](https://github.com/Muyiiiii/Typora_Claude-Like_Theme)     | [Releases](https://github.com/Muyiiiii/Typora_Claude-Like_Theme/releases)                    |
| lightmind       | Light / Dark    | [SunMoonTrain/LightMindTheme](https://github.com/SunMoonTrain/LightMindTheme)                     | [Releases](https://github.com/SunMoonTrain/LightMindTheme/releases)                          |

Theme screenshots below are captured from the bundled [showcase document](./samples/展示样张.md) (WYSIWYG mode + outline sidebar):

<table>
  <tr>
    <td width="50%" align="center"><strong>phycat</strong> · caramel (light)<br /><img src="./docs/themes/phycat-caramel.png" width="100%" alt="phycat · caramel" /></td>
    <td width="50%" align="center"><strong>phycat</strong> · vampire (dark)<br /><img src="./docs/themes/phycat-vampire.png" width="100%" alt="phycat · vampire" /></td>
  </tr>
  <tr>
    <td width="50%" align="center"><strong>esther-inspired</strong> · Light<br /><img src="./docs/themes/esther-inspired-light.png" width="100%" alt="esther-inspired light" /></td>
    <td width="50%" align="center"><strong>esther-inspired</strong> · Dark<br /><img src="./docs/themes/esther-inspired-dark.png" width="100%" alt="esther-inspired dark" /></td>
  </tr>
  <tr>
    <td width="50%" align="center"><strong>eyes-green</strong> · Light<br /><img src="./docs/themes/eyes-green-light.png" width="100%" alt="eyes-green light" /></td>
    <td width="50%" align="center"><strong>eyes-green</strong> · Dark<br /><img src="./docs/themes/eyes-green-dark.png" width="100%" alt="eyes-green dark" /></td>
  </tr>
  <tr>
    <td width="50%" align="center"><strong>vue</strong> · Light<br /><img src="./docs/themes/vue-light.png" width="100%" alt="vue light" /></td>
    <td width="50%" align="center"><strong>vue</strong> · Dark<br /><img src="./docs/themes/vue-dark.png" width="100%" alt="vue dark" /></td>
  </tr>
  <tr>
    <td width="50%" align="center"><strong>sonnet</strong> · Light<br /><img src="./docs/themes/sonnet-light.png" width="100%" alt="sonnet light" /></td>
    <td width="50%" align="center"><strong>sonnet</strong> · Dark<br /><img src="./docs/themes/sonnet-dark.png" width="100%" alt="sonnet dark" /></td>
  </tr>
  <tr>
    <td width="50%" align="center"><strong>claude-like</strong> · Light<br /><img src="./docs/themes/claude-like-light.png" width="100%" alt="claude-like light" /></td>
    <td width="50%" align="center"><strong>claude-like</strong> · Dark<br /><img src="./docs/themes/claude-like-dark.png" width="100%" alt="claude-like dark" /></td>
  </tr>
  <tr>
    <td width="50%" align="center"><strong>lightmind</strong> · Light<br /><img src="./docs/themes/lightmind-light.png" width="100%" alt="lightmind light" /></td>
    <td width="50%" align="center"><strong>lightmind</strong> · Dark<br /><img src="./docs/themes/lightmind-dark.png" width="100%" alt="lightmind dark" /></td>
  </tr>
</table>

<table>
  <tr>
    <td width="33.3%" align="center"><strong>morandigarden</strong><br /><img src="./docs/themes/morandigarden-light.png" width="100%" alt="morandigarden" /></td>
    <td width="33.3%" align="center"><strong>orangeheart</strong><br /><img src="./docs/themes/orangeheart-light.png" width="100%" alt="orangeheart" /></td>
    <td width="33.4%" align="center"><strong>kiro</strong><br /><img src="./docs/themes/kiro-dark.png" width="100%" alt="kiro" /></td>
  </tr>
</table>

## Features

**Editor**

- Four editing modes: WYSIWYG (live rendering) / Source / Split / Preview, one-click switching
- Vim mode (Source & Split), typewriter mode, focus mode
- Smart list continuation, backspace removes list markers, block toolbar, emoji shortcode completion
- Code block language picker and one-click formatting; pause after typing ` ``` ` to create a block
- Insert date (calendar picker), in-place editing of links/images, PicGo image upload
- Chinese/English spell check (red squiggles, optional)
- Unified find & replace across all modes (regex, case, whole word)
- App-wide custom keybindings + searchable shortcut panel

**Tables**

- Visual editing: column width dragging, drag-or-right-click to move columns, column settings panel
- Auto-renumbering sequence column, cell fill & text colors (persisted in the document)
- Copy as Markdown / TSV, paste across tables cell-by-cell (WPS-style semantics)
- Wide tables collapse into horizontal scrolling instead of breaking the layout

**Rendering**

- Math (KaTeX, lazy-loaded), Mermaid diagrams (re-rendered with theme polarity), code highlighting
- Task lists, multi-level heading outline, image viewer with zoom, image size modifiers
- GitHub/Typora alerts (`> [!NOTE]` and friends), `==highlight==`, footnotes, Front Matter
- Whitelisted HTML table rendering, block-level sync scrolling in Split mode

**Themes**

- Typora theme compatibility: light/dark variant auto-following, multi-swatch color families, quick switching from the status bar
- Built-in theme: warm cream paper × teal accent, in both light and dark
- Outline sidebar follows the theme (auto numbering, active item highlight); the whole app re-skins with the theme

**Productivity**

- Workspace-wide search, multiple tabs, Quick Open, Zen mode
- File tree management (create/rename/delete), recent files
- Pasted/dropped local images are saved automatically into an assets folder next to the document
- Autosave and crash recovery

**Export**

- PDF / HTML / PNG / LaTeX / ePub / OPML
- PDF footer page numbers, orientation, and margins; live preview before export

**Plugins**

- Plugin system: register commands (bindable to shortcuts), read/replace the current document
- Bundled typography plugins: Pangu spacing, heading shift, table formatter, Front Matter

**Window & System**

- Multiple windows, tab tearing across windows, cross-window file de-duplication
- Custom-drawn top menu bar (File / Edit / Paragraph / Format / View / Theme / Help)
- Always on top (titlebar pin), session restore (tabs + folders), crash recovery
- Tray and close-behavior settings (quit / minimize to tray), launch at startup, single instance
- English & Chinese UI, in-app auto update

## Download

Grab a build from [Releases](https://github.com/luciferoho/inkbox/releases/latest):

| File                         | Description                                        |
| ---------------------------- | -------------------------------------------------- |
| `Inkbox-<version>-setup.exe`    | Installer (recommended, choose install dir, auto-update) |
| `Inkbox-<version>-portable.exe` | Portable, single executable                        |

- Requires Windows 10 or later (x64)
- Builds are not code-signed yet; if SmartScreen appears on first launch, choose "More info → Run anyway"

## Keybindings (excerpt)

| Shortcut                      | Action                          |
| ----------------------------- | ------------------------------- |
| `Ctrl+N` / `Ctrl+S`           | New / Save                      |
| `Ctrl+P`                      | Quick Open                      |
| `Ctrl+F` / `Ctrl+H`           | Find / Replace                  |
| `Ctrl+Shift+F`                | Workspace-wide search           |
| `Ctrl+E`                      | Export                          |
| `Ctrl+,`                      | Preferences                     |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab             |
| `F1`                          | Markdown reference              |
| `F8` / `F9`                   | Focus mode / Typewriter mode    |
| `Ctrl+\`                      | Cycle editing mode              |

See the in-app **Shortcuts** panel for the full list (fully remappable).

## Build from Source

```bash
git clone https://github.com/luciferoho/inkbox.git
cd inkbox
npm install          # If the Electron binary was not downloaded: node node_modules/electron/install.js
npm run dev          # Development mode (HMR)
npm run typecheck    # Type checking (main + renderer)
npm run dist         # Package: NSIS installer + portable (release/pkg/)
```

- Electron and NSIS binaries default to the npmmirror mirror (`.npmrc` and `electron-builder.yml`)
- The app icon is drawn programmatically by `scripts/make-icon.mjs`; run `npm run icons` after changing the design

## Plugin Development

A plugin is a folder containing `plugin.json` and `main.js`; drop it into the plugins folder and it will be discovered (Settings → Plugins → Reload). Bundled plugins live in [`builtin-plugins/`](./builtin-plugins) and double as templates.

## Project Structure

```
├─ src/main/               Main process: windows, menu, tray, IPC, file watching, session, updates
│  └─ ipc/                 IPC handlers (config / fs / export / search / plugins …)
├─ src/preload/            Preload scripts: typed contextBridge API allow-list
├─ src/renderer/           Renderer process (Vue 3)
│  ├─ components/          Editor / sidebar / dialog components
│  ├─ editor/              CodeMirror & ProseMirror integration
│  ├─ services/            Markdown pipeline, export, plugin host
│  └─ stores/              Pinia stores (documents / UI / workspace)
├─ src/shared/             Shared types and the shortcut registry
├─ builtin-plugins/        Bundled typography plugins
├─ samples/                Sample documents
├─ scripts/                Build helpers (icon drawing)
└─ DESIGN.md               UI design spec
```

## Tech Stack

Electron · Vue 3 · Pinia · TypeScript · CodeMirror 6 · Milkdown (ProseMirror) · markdown-it · KaTeX · Mermaid · highlight.js · Turndown · electron-updater

## License

[MIT](./LICENSE) © [Lucifer](https://github.com/luciferoho)

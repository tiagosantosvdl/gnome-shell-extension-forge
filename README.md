# Forge (modified version)

[![GNOME 45–51](https://img.shields.io/badge/GNOME-45--51-blue.svg)](metadata.json)
[![License: GPL v3 or later](https://img.shields.io/badge/License-GPLv3%2B-blue.svg)](LICENSE)

A modified version of [Forge](https://github.com/forge-ext/forge), a tiling window manager for GNOME Shell with split,
tabbed and stacked groups.

This repository is a published copy. It takes no issues or contributions.

## What is different

- Layouts are remembered for each monitor and workspace, and restored when windows, sessions or monitors return.
- Tabs are drawn in the style of the Shell theme, show the title and icon of their window, and can take the color of its
  title bar. Dragging a tab moves its window or reorders the group; a right click opens the window menu.
- While you drag, the preview shows exactly where the window will go.
- The corners of all windows can be rounded, in the same radius as the focus border.
- Ubuntu's Tiling Assistant can stay enabled: Forge pauses it while tiling is on.
- Shortcuts that conflict with GNOME's are reported and can be changed in the settings.
- Files are read and written in the background, so a slow disk does not freeze the desktop.
- It contains fixes from 34 pull requests to the original. The source names their authors and numbers.

## Installation

Download the package and `SHA256SUMS` from the
[latest release](https://github.com/tiagosantosvdl/gnome-shell-extension-forge/releases/latest), and check it with
`sha256sum --check --ignore-missing SHA256SUMS`.

- **Debian and Ubuntu:** `sudo apt install ./gnome-shell-extension-forge-tiagosantosvdl_<version>_all.deb`
- **Other distributions:** run
  `gnome-extensions install gnome-shell-extension-forge-tiagosantosvdl_<version>.zip`

This version uses the settings of the original Forge, so disable the original first. Log out and back in, then run:

```sh
gnome-extensions disable forge@jmmaranan.com
gnome-extensions enable forge@tiagosantosvdl.github.io
```

## Use

```sh
gnome-extensions prefs forge@tiagosantosvdl.github.io
```

### Remembered layouts

Forge remembers where the windows of each application were: monitor, workspace, group and split direction. It does not
start applications. Sizes are kept until you log out.

- A new window opens on the monitor where it was started, in the place that its application has there.
- When a monitor is disconnected, its windows move to their places on the other monitors. They return with the monitor,
  unless you moved them meanwhile.
- Windows are recognized by their application, not by their title. Several windows of one application share a place, as
  tabs.
- Groups can contain splits, but no other tabbed or stacked groups.

To start again, disable Forge, delete `~/.local/state/forge/layouts.json` and enable Forge.

### Window corners

**Appearance → Border radius** rounds the corners of windows, focus borders and previews. Fullscreen and maximized windows
stay square, and 0 switches it off. For this, Forge adds a marked block to `gtk.css` in `~/.config/gtk-3.0` and
`~/.config/gtk-4.0`, and a style sheet to existing qt5ct and qt6ct settings. Disabling Forge removes them. Some
applications must be restarted to follow a change.

### Files

| Content | File |
| --- | --- |
| Window rules | `~/.config/forge/config/windows.json` |
| Changed styles | `~/.config/forge/stylesheet/forge/stylesheet.css` |
| Remembered layouts | `~/.local/state/forge/layouts.json` |

Messages are in the journal:

```sh
journalctl --user --boot --grep '\[Forge\]'
```

### Keyboard shortcuts

These are the defaults; shortcuts that you saved stay. **Keyboard** in the settings changes them, and **Apply recommended
shortcuts** there sets all of them to this table. A shortcut that GNOME already uses is switched off, and a notification
says so.

| Action                                                         | Shortcut                                          |
| -------------------------------------------------------------- | ------------------------------------------------- |
| Increase active window size left                               | `<Ctrl> + <Super> + y`                            |
| Decrease active window size left                               | `<Ctrl> + <Shift> + <Super> + o`                  |
| Increase active window size bottom                             | `<Ctrl> + <Super> + u`                            |
| Decrease active window size bottom                             | `<Ctrl> + <Shift> + <Super> + i`                  |
| Increase active window size top                                | `<Ctrl> + <Super> + i`                            |
| Decrease active window size top                                | `<Ctrl> + <Shift> + <Super> + u`                  |
| Increase active window size right                              | `<Ctrl> + <Super> + o`                            |
| Decrease active window size right                              | `<Ctrl> + <Shift> + <Super> + y`                  |
| Open preferences                                               | `<Super> + period`                                |
| Toggle tiling mode                                             | `<Super> + w`                                     |
| Focus left                                                     | `<Alt> + <Super> + h`                             |
| Focus right                                                    | `<Alt> + <Super> + l`                             |
| Focus up                                                       | `<Alt> + <Super> + k`                             |
| Focus down                                                     | `<Alt> + <Super> + j`                             |
| Swap current window with last active                           | `<Super> + Return`                                |
| Swap active window left                                        | `<Alt> + <Ctrl> + <Super> + h`                    |
| Swap active window right                                       | `<Alt> + <Ctrl> + <Super> + l`                    |
| Swap active window up                                          | `<Alt> + <Ctrl> + <Super> + k`                    |
| Swap active window down                                        | `<Alt> + <Ctrl> + <Super> + j`                    |
| Move active window left                                        | `<Alt> + <Shift> + <Super> + h`                   |
| Move active window right                                       | `<Alt> + <Shift> + <Super> + l`                   |
| Move active window up                                          | `<Alt> + <Shift> + <Super> + k`                   |
| Move active window down                                        | `<Alt> + <Shift> + <Super> + j`                   |
| Split container horizontally                                   | `<Super> + z`                                     |
| Split container vertically                                     | `<Ctrl> + <Alt> + <Super> + v`                    |
| Toggle split container                                         | `<Super> + g`                                     |
| Gap increase                                                   | `<Ctrl> + <Super> + Plus`                         |
| Gap decrease                                                   | `<Ctrl> + <Super> + Minus`                        |
| Toggle focus hint                                              | `<Super> + x`                                     |
| Toggle active workspace tiling                                 | `<Shift> + <Super> + w`                           |
| Toggle stacked layout                                          | `<Ctrl> + <Alt> + <Super> + s`                    |
| Toggle tabbed layout                                           | `<Shift> + <Super> + t`                           |
| Show/hide tab decoration                                       | `<Ctrl> + <Alt> + y`                              |
| Activate tile drag-drop                                        | `Start dragging - Mod key configuration in prefs` |
| Snap active window to center                                   | `<Ctrl> + <Alt> + <Super> + c`                    |
| Snap active window left two thirds                             | `<Ctrl> + <Alt> + <Super> + e`                    |
| Snap active window right two thirds                            | `<Ctrl> + <Alt> + <Super> + t`                    |
| Snap active window left third                                  | `<Ctrl> + <Alt> + <Super> + d`                    |
| Snap active window right third                                 | `<Ctrl> + <Alt> + <Super> + g`                    |
| Persist toggle floating for active window                      | `<Super> + c`                                     |
| Persist toggle floating for active window and its window class | `<Super><Shift> + c`                              |

## Build from source

On Debian and Ubuntu:

```sh
sudo apt install git gettext libglib2.0-bin make python3 dpkg-dev
git clone https://github.com/tiagosantosvdl/gnome-shell-extension-forge.git
cd gnome-shell-extension-forge
make release
```

The packages are written to `dist/`. `make install` then installs the extension for your user only.

## Credits and license

Forge is by [Jose Maranan and contributors](https://github.com/forge-ext/forge), including Benny Powers. The About window
names them.

Licensed under [GPL-3.0-or-later](LICENSE). [NOTICE](NOTICE) lists the authors, the changes and the licenses of the parts.

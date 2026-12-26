# Forge Tests

## Configurations and Preferences

### Preferences #39

- [ ] - Should open prefs.js via `<Super> + Period` in GNOME 3.3x+.

On opening Production Mode Preferences window:

- [ ] - Should close prefs.js via `Esc` in GNOME 3.3x+.
- [ ] - Should show `Home, Appearance, Workspace, Keyboard, Experimental,` on the parent-level settings list.
- [ ] - Should show `Appearance` right-arrow indicator, since Appearance have child-level settings options.
- [ ] - Should show `Keyboard` right-arrow indicator, since Keyboard have child-level settings options.

On opening Development Mode Preferences window, _includes_ all of Production Mode checks plus below:

- [ ] - Should show `Development, About,` on the parent-level settings list.

On navigating `Home` parent item,

- [ ] - Should show a _work in progress_ panel showing Forge version information depending if it was built using Production or Development mode.

On navigating `Appearance` parent item,

- [ ] - Should transition to sub-list which includes: `Windows,`. The initial sub-item's panel box  should show immediately.
- [ ] - Should show the `back button` on the header bar of the Preferences Window.
- [ ] - Should update the header bar `title` of the Preferences Window and appends `- Windows`.

### Production and Dev Modes

## Window Effects

When changing Appearance > Border radius:

- [ ] Existing and newly opened GTK, Qt, and custom-decorated windows use the selected radius.
- [ ] Floating windows and dialogs round independently of the focused-window border toggle.
- [ ] Resizing and moving between differently scaled monitors keeps clipping aligned with the frame.
- [ ] VirtualBox guest resolution changes leave the host window undistorted, including its status bar, without switching focus.
- [ ] With Forge tiling enabled, VirtualBox guest resolution changes restore its assigned tile without switching focus, including while another window is maximized or focus is absent.
- [ ] Radius 8 with focus widths 1, 2, and 3 has no gap between the focus stroke and GTK window corners; split hints share the outer edge.
- [ ] Changing the radius or border width updates the focused outline immediately.
- [ ] A popover, menu or tooltip that extends past the focused window's edge is drawn over its focus border, and a pop-up over a neighbouring group's tab bar is drawn over the tab bar.
- [ ] Clipping remains aligned on windows with client-side shadows and during overview animations.
- [ ] Firefox and Edge web apps at 100% scale have no faint window-colored tips or abrupt shadow cutoffs at the frame boundary.
- [ ] Inkscape has no extra rounded cut-outs at the menu bar below its titlebar, both focused and unfocused; outer window corners remain rounded.
- [ ] Native rounded edges are not smoothed twice; translucent windows retain their opacity.
- [ ] Shadows follow all four rounded corners; windows without shadow buffers do not acquire colored corner pixels.
- [ ] Fullscreen and maximized windows have square corners, including after changing the radius.
- [ ] Leaving fullscreen or unmaximizing restores the selected radius.
- [ ] Radius 0 disables clipping; resetting restores radius 14.
- [ ] Disabling Forge removes its effects and managed GTK/Qt overrides without removing user CSS or Qt settings.
- [ ] Qt overrides register with existing qt5ct/qt6ct setups without changing the selected style.

When changing Preferences on Appearance > Colors:

- [ ] - Tiled Focus Hint updates border size and color
- [ ] - Tiled Focus Hint color updates also updates preview tiled hint
- [ ] - Tiled Focus Hint color updates also updates overview and workspace thumbnail hints
- [ ] - Tiled Focus Hint updates can be reset
- [ ] - Floated Focus Hint updates border size and color
- [ ] - Stacked Focus Hint updates border size and color
- [ ] - Stacked Focus Hint color updates also updates preview stacked hint
- [ ] - Stacked Focus Hint updates can be reset
- [ ] - Tabbed Focus Hint updates border size and color
- [ ] - Tabbed Focus Hint color updates also updates preview tabbed hint
- [ ] - Tabbed Focus Hint updates can be reset
- [ ] - With "Tabbed border uses the system accent color" on (GNOME 47+), the tabbed focus border and the outline around the selected tab follow the desktop accent color, also after changing the accent in Settings; off, they use the stored tabbed color
- [ ] - Clicking the desktop with a tabbed group visible leaves the tab bar above the desktop icons

Tabs and stack rows, in the dark and the light style:

- [ ] - Tabs use the Shell theme's button colours, and hover lightens (dark) or darkens (light) the tab under the pointer; switching between the dark and the light style while tabs show recolours them at once
- [ ] - Tabs have sides sloped by 12°, top corners and bottom flares with the window corner radius, and overlap their neighbours by 9px (radius 12, border 2), each lying over the one on its right; every meeting of two tabs looks the same
- [ ] - The tabs start and end twice the corner radius in from the window's sides, and the outer flares stay clear of the window's rounded corners; the first and last tab's icon and title sit in their tabs as the others' do
- [ ] - The selected tab is opaque, 1px taller than the others and lies over both neighbours; the others are translucent with grey icons, and where they overlap one another nothing shows through
- [ ] - The selected tab follows the window shown in the group, also when focus moves to another group
- [ ] - With the focus in the group, the focus border runs around the selected tab and its flares into the border line, and the tab opens into the window, for border widths 1, 2 and 3, radii 0, 8 and 12, and window gaps 3 and 8; at gap 0 there is no outline and the selected tab sits on the window; off ("Focus border surrounds the selected tab"), the tab sits on the border; a selected tab holding a split has no outline
- [ ] - Moving the focus in and out of a group, and changing the selected tab, moves no tab's side edge, icon or title
- [ ] - The focus border line beside the selected tab keeps its colour, also under the other tabs
- [ ] - In a group without focus the tabs reach the window, with no see-through strip under them; when it gains focus the border fills that strip
- [ ] - Tab widths follow their titles, but no tab is more than 1.5 times as wide as another, also while titles change; with many tabs they share the bar equally; icons and titles stay clear of the neighbours lying over a tab
- [ ] - Clicking anywhere on a tab, including next to an overlap, selects that tab's window; tabs have no close button and middle click closes nothing
- [ ] - Changing the border width or the corner radius in preferences moves the tab bar and the stack rows at once
- [ ] - "Inactive tab opacity" changes the unselected tabs and stack rows at once
- [ ] - At fractional and 200% scaling the tabs keep their shape and overlaps
- [ ] - Stack rows are rounded, as far apart as windows, and the selected row's shadow stays clear of the windows and their border; the list ends that same distance above the focus border
- [ ] - With small gaps, check whether a stack's selected row's shadow falls on a neighbouring window
- [ ] - Dragging a tab or stack row a few pixels moves its window as dragging its title bar does, with the same previews and drops; a click without a drag still selects the tab, and no click follows a drag
- [ ] - Dragging a tab that is not selected: the window comes out from behind, the group keeps showing the window it showed with its tab selected, and the dragged tab stays in the bar, drawn as not selected, while the pointer is away from the bars
- [ ] - Dragging the selected tab (or its window's title bar) out: the tab of the window that shows in its place becomes selected
- [ ] - Let go on its own tab (dragged by its tab or its title bar), a window stays where it was, as the group's selected tab
- [ ] - Dragged over a group's tabs or a stack's rows, the other tabs show where they will be after the drop, and the highlight covers the window area below the bar and the dragged tab, in one colour without an edge between them; nothing moves at the drop itself. The bar shows above the dragged window. When the pointer leaves it or the drag ends, every bar shows its tabs as before
- [ ] - Let go on a bar, a window goes where its tab is shown: a tab of the same group moves (reorder), a window from elsewhere or from a split among the tabs becomes a tab there, selected; in the strip above the bar too; just below the bar the drop edges apply as before (above the group in the middle of its top band)
- [ ] - Let go in the middle of its own group, a window keeps its place among the tabs; giving a drag up (Escape, or Forge's cancel shortcut) hides the preview at once and drops nothing
- [ ] - Right to left, the places follow the tabs' order; after changing the preview colour in the preferences, both parts of the highlight take it; with the drag preview off, nothing is shown and the window goes to the same place
- [ ] - A split's tab is not dragged
- [ ] - Right-clicking a tab or stack row selects its window and opens the window menu at the pointer, as on its title bar; Move and Resize from it work; on a split's tab it is the menu of the window the tab shows
- [ ] - Neither a drag nor the menu starts while the overview or a Shell dialog shows

Title bar colours ("Selected tab uses the title bar color"):

- [ ] - The selected tab takes the colour at the top of its window for GTK header bars, Firefox, Edge, VS Code and a terminal; the tabs that are not selected keep the theme's colours
- [ ] - VS Code (or another app that changes with focus): moving the focus in and out shows the colour for each state, at once once both are known
- [ ] - Switching a group's selected tab back and forth shows each window's colour at once, without the theme's colour in between
- [ ] - On a light title bar colour in the dark style (and a dark one in the light style) the selected tab's text turns dark (light)
- [ ] - A notification banner, a Shell menu or the overview over the window does not change the tab's colour; neither does opening a new window or switching workspaces
- [ ] - Off, the selected tab takes the theme's colour at once
- [ ] - Switching focus between groups causes no visible stutter

## Tiling Mode

For shortcut conflict warnings:

- [ ] After its banner closes, the warning remains in the notification list under Forge.
- [ ] Clicking the warning or Open Preferences opens Forge Preferences.
- [ ] Resolving all conflicts removes the warning; updated conflicts replace the previous warning.
- [ ] Disabling Forge removes its shortcut warning.
- [ ] With conflict-free shortcuts, drag a window, then lock/unlock several times; Forge shortcuts keep working without registration-failed warnings.
- [ ] A window floated with Super+C still floats after locking and unlocking.
- [ ] Windows arranged right before logging out are back in their places at the next login.
- [ ] A colour changed in the preferences right before closing their window is applied.

With Ubuntu Tiling Assistant enabled:

- [ ] Enabling Forge tiling keeps Tiling Assistant enabled while suppressing edge previews, group resizing, shortcuts, popups, focus hints, and its layout indicator.
- [ ] Turning Forge tiling off restores the exact previous assistance settings and shortcuts, including defaults without explicit user values.
- [ ] Disabling Forge also restores Tiling Assistant's assistance.
- [ ] Layouts, gaps, and appearance settings remain unchanged.
- [ ] Editing assistance preferences while paused keeps assistance off and restores the edited preferences when Forge tiling is disabled.
- [ ] Enabling Tiling Assistant after Forge, locking/unlocking, and restarting Shell preserve the saved preferences and pause the current handlers.
- [ ] Toggling during a drag or resize waits for the grab to finish before switching ownership.

When dragging a window:

- [ ] - Should show a preview hint where the window would be tiled. If Tile Modifier is set, Super or Ctrl or Alt would show preview otherwise shows preview automatically:
  - [ ] - For split layout, should show preview hint left/right on horizontal, top/bottom on vertical following the mouse pointer.
  - [ ] - On a tabbed or stacked group, center shows the whole group and joins it; left/right shows half of the group and places the dragged window beside it; top/bottom shows half and places it above/below it.
  - [ ] - Repeat over a group member containing a split. Edge drops keep all remaining members, internal splits and unrelated sibling shares intact.
  - [ ] - Crossing monitors keeps fitting previews available even while the pointer and dragged window report different monitors. Minimized or hidden tabs do not mask the current visible target, and hovering the group title bar still shows its edge preview.
  - [ ] - There should be the following preview hint regions: LEFT, TOP, RIGHT, BOTTOM and CENTER
- [ ] - On dropping, should tile the window on the preview hint position shown before dropping.
- [ ] - On dropping to a different monitor, should tile based on the preview hint position shown unless empty monitor.
  - [ ] - Empty monitors will not show a preview hint.

## Monitor History and Launch Placement

- [ ] Reopen an app in a saved tabbed/stacked group while an unrelated split is focused. The new window first appears in its final group, and unrelated windows do not briefly shrink and grow.
- [ ] Open a second window of an already running app. It joins that app's live group directly, preserving the group's outer share and unrelated split sizes.
- [ ] Open an app without a saved slot. Normal automatic splitting and explicitly chosen split directions still work, with one final layout change.
- [ ] Repeat with slow-starting Wayland and X11 apps, and with several apps starting together. Each new window and its focus border appear at the requested frame once ready; an unresponsive or unidentified client becomes visible within one second.
- [ ] Open floating apps, non-resizable windows and transient dialogs, and open windows on a skipped workspace or with global tiling off. Their presentation is not delayed by initial tiling placement.
- [ ] While an app starts, change focus, drag an existing window, or disconnect a display. The existing drag/layout restoration remains intact, and the new app cannot remain invisible beyond the bounded wait.
- [ ] Close an app or disable Forge during its initial placement wait. All actor holds, signals and timers are released and remaining windows stay usable.
- [ ] On first loading timestamped state version 3, untimestamped version 1/2 histories are discarded. Arrange a fresh baseline and confirm valid app placement timestamps are saved.
- [ ] Close all Edge apps in a saved group, leaving one member, then reopen them in different orders. Automatic exit from tabs must preserve the saved group, its order and timestamps. Repeat after closing every member and with stacked groups.
- [ ] Explicitly ungroup after automatic single-tab exit; the new split arrangement replaces the old group and receives newer placement timestamps.
- [ ] Keep older app slots on another workspace, then create a newer grouped arrangement. Undock and dock; displaced windows follow the newest matching arrangement on available displays/workspaces, even when it is on another display than their original one.
- [ ] Edit an unrelated group and change focus repeatedly; retained closed-app slots must keep their timestamps. A newer timestamp on an unavailable workspace must not attract displaced windows.
- [ ] Open a new window where local history exists while another display/workspace has newer history for that app; only the local arrangement is restored.
- [ ] Save and reload repeatedly; each display/workspace retains one current tree without duplicate app slots or superseded snapshots. Workspace renumbering keeps the newest snapshot when saved locations collide.
- [ ] Reopen both saved groups in quick succession, including Teams or Outlook first, so multiple windows await restoration. Both groups retain their members and ordering; repeat with some members already open and unrelated split windows present.
- [ ] Group Edge and Firefox on one external display, and Teams, WhatsApp and Outlook in a separate group. Log out/in, then reopen in different orders on that display; each application joins its saved group.
- [ ] Launch Outlook from a menu on the right display while Edge is already running on the left; Outlook opens on the right and joins its local saved group.
- [ ] Repeat from the dash, app grid and keyboard launcher; changing focus or moving the pointer while the application starts must not change its launch monitor.
- [ ] Activating an existing application, opening a transient dialog, or opening an unrelated background application must not move it to another application's launch monitor.
- [ ] Add a third display, then disconnect it; groups, ordering and resize shares on the two surviving displays remain intact, including if GNOME renumbers their indices.
- [ ] Disconnect a display with open windows. Displaced windows use matching saved positions on remaining displays; otherwise they distribute by tiled-window count, preferring larger displays on a tie.
- [ ] Reconnect the display; its displaced windows return to its groups. Unknown fallback apps must not become permanent slots on their temporary host.
- [ ] Undock with the built-in display enabled; applications use its saved groups and workspaces. Dock again with the built-in display disabled; external monitor layouts return.
- [ ] Move a temporarily displaced window deliberately to another monitor; reconnecting its old display does not undo that move.
- [ ] Disable Forge while apps are starting; launch hooks are removed, and existing windows remain usable.

For the temporary `dock-v2` diagnostic build:

- [ ] After installation and a session reload, confirm a `[dock-diag]` JSON record with `event: "ready"` and `build: "dock-v2"` in the Shell journal. Logging must be enabled at DEBUG (5) or TRACE (6); production builds emit no docking diagnostics.
- [ ] Set up the intended groups, monitors and workspaces. Wait for a `stable` record, disconnect the dock, wait for restoration to settle, then reconnect and wait again. Leave windows untouched until the capture is complete.
- [ ] Capture `[dock-diag]` messages from `journalctl -b _COMM=gnome-shell -o cat`. Records include ordered events, a monotonic timestamp, transition generations, the last stable baseline, native/tree locations, group paths, candidate destinations, ownership clearing, saved history, and render guards. Display aliases are session-local and workspace indices start at zero.
- [ ] Compare `monitors-changed`, `monitor-detach`, `relocate-choice`, `home-cleared`/`ownership-cleared`, `apply-plan`, window-location events and the final `stable` record. Explain every window that changes its monitor, workspace or group.
- [ ] Diagnostic records contain app classes and stable window IDs, without window titles or raw display identities. Existing non-diagnostic Forge logs may still contain titles; filter captures to `[dock-diag]` when sharing them.

## Floating Mode

## Layout Mode

## Focus

While alternating between windows, the mouse cursor position should follow the focus:

- [ ] - when moving the focus to another window with keyboard or mouse.
- [ ] - when swapping two windows positions.
- [ ] - when alternating to a new window using `Alt+Tab` or `Super+Tab`.
- [ ] - when exiting on Overview mode.
- [ ] - at the same position it was previouly on the window.

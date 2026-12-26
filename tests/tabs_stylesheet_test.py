"""Tabs and stack rows in a real St theme: the Shell theme colours them, resources/tabs.css shapes them.

Builds St.Theme and St.ThemeNode headlessly with gjs, with a small Shell-like theme stylesheet (its
"button" rules) as the theme and the user's and Forge's stylesheets loaded as the Shell loads them;
skipped when gjs or the Shell typelibs are missing.
"""
import glob
import re
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# The button colours of Yaru's dark and light Shell styles
THEMES = {
    "dark": ("#48484b", "#515155", "#ffffff"),
    "light": ("#e4e4e4", "#d9d9d9", "#222222"),
}
THEME = """
.button {{ min-height: 1.5em; padding: 3px 24px; border-radius: 8px; font-weight: bold;
  color: {fg}; background-color: {bg}; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); }}
.button:hover {{ color: {fg}; background-color: {hover}; }}
.button:active {{ background-gradient-direction: vertical; background-gradient-start: {bg};
  background-gradient-end: {hover}; }}
"""

SCRIPT = """
import St from 'gi://St';
import Gio from 'gi://Gio';
const [themeCss, user, tabs, paintsNothing] = ARGV;
const theme = new St.Theme({ theme_stylesheet: Gio.File.new_for_path(themeCss) });
theme.load_stylesheet(Gio.File.new_for_path(user));
theme.load_stylesheet(Gio.File.new_for_path(tabs));
const context = new St.ThemeContext();
context.set_theme(theme);
// as Tree.syncTabs styles a tab of a tabbed group
const drawn = `${paintsNothing} padding-top: 2px; padding-bottom: 2px; padding-left: 5px; padding-right: 5px;`;
const cases = [
  ['tab', 'button forge-tab', null, ''],
  ['hover', 'button forge-tab', 'hover', ''],
  ['selected', 'button forge-tab forge-tab-selected', null, ''],
  ['selected-hover', 'button forge-tab forge-tab-selected', 'hover', ''],
  ['active', 'button forge-tab', 'active', ''],
  ['drawn', 'button forge-tab', null, drawn],
  ['drawn-hover', 'button forge-tab', 'hover', drawn],
  ['drawn-active', 'button forge-tab forge-tab-selected', 'active', drawn],
  ['drawn-text', 'button forge-tab forge-tab-selected', null, `${drawn} color: rgba(0, 0, 0, 1);`],
  ['row', 'button forge-tab forge-stack-row forge-tab-selected', null, ''],
  ['row-other', 'button forge-tab forge-stack-row', null, ''],
];
for (const [name, cls, pseudo, inline] of cases) {
  const n = St.ThemeNode.new(context, null, theme, St.BoxLayout.$gtype, null, cls, pseudo, inline);
  const s = n.get_box_shadow();
  const sides = [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT];
  print(['RESULT', name, n.get_background_color().to_string(),
    n.get_border_radius(St.Corner.TOPLEFT), n.get_border_radius(St.Corner.BOTTOMLEFT),
    sides.map((side) => n.get_border_width(side)).join(','), n.get_border_color(St.Side.LEFT).to_string(),
    n.get_margin(St.Side.TOP), [St.Side.TOP, St.Side.RIGHT, St.Side.LEFT, St.Side.BOTTOM].map((side) => n.get_padding(side)).join(','),
    s ? [s.inset, s.xoffset, s.blur, s.spread].join(',') : 'none',
    n.get_background_gradient()[0], n.get_foreground_color().to_string()].join(' '));
}
"""


def paints_nothing():
    """The inline style Tree.syncTabs gives a tab of a tabbed group (TAB_PAINTS_NOTHING)."""
    source = (ROOT / "lib/extension/tree.js").read_text()
    match = re.search(r'const TAB_PAINTS_NOTHING =\s*"([^"]+)"', source)
    return match.group(1)


def environment():
    mutter = sorted(glob.glob("/usr/lib/*/mutter-*"))
    if not shutil.which("gjs") or not os.path.exists("/usr/lib/gnome-shell/St-18.typelib") or not mutter:
        return None
    paths = ["/usr/lib/gnome-shell", mutter[-1]]
    return dict(os.environ, GI_TYPELIB_PATH=":".join(paths), LD_LIBRARY_PATH=":".join(paths))


class TabsStylesheetTest(unittest.TestCase):
    def styles(self, style):
        env = environment()
        if env is None:
            self.skipTest("gjs or the GNOME Shell 50 typelibs are unavailable")
        bg_colour, hover_colour, fg_colour = THEMES[style]
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory) / "tabs.mjs"
            script.write_text(SCRIPT)
            theme = Path(directory) / "theme.css"
            theme.write_text(THEME.format(bg=bg_colour, hover=hover_colour, fg=fg_colour))
            run = subprocess.run(
                ["gjs", "-m", str(script), str(theme), str(ROOT / "stylesheet.css"),
                 str(ROOT / "resources/tabs.css"), paints_nothing()],
                env=env, capture_output=True, text=True, timeout=60,
            )
        rows = {line.split()[1]: line.split()[2:] for line in run.stdout.splitlines()
                if line.startswith("RESULT ")}
        if not rows:
            self.skipTest("St could not build a theme here: " + run.stderr.strip()[:200])
        return rows

    def test_tabs_take_the_theme_colours_in_both_styles(self):
        for style, (normal, hover, _) in THEMES.items():
            with self.subTest(style=style):
                rows = self.styles(style)
                self.assertEqual(rows["tab"][0], normal + "ff")
                self.assertEqual(rows["hover"][0], hover + "ff")
                self.assertEqual(rows["selected"][0], normal + "ff")
                self.assertEqual(rows["selected-hover"][0], hover + "ff")

    def test_tabs_shape(self):
        rows = self.styles("dark")
        (bg, top_left, bottom_left, borders, border_colour, margin_top, padding, shadow, gradient,
         foreground) = range(10)
        # tabs.css shapes them, over the theme's button shape; TabShapes reads the border of a
        # tab from it
        self.assertEqual(rows["tab"][borders], "1,1,1,1")
        self.assertEqual(rows["tab"][border_colour], "#00000040")
        self.assertEqual(rows["tab"][padding], "0,0,0,0")
        self.assertEqual(rows["tab"][margin_top], "0")
        # stack rows are rounded all round; the selected one casts a shadow
        self.assertEqual(rows["row"][top_left], "8")
        self.assertEqual(rows["row"][bottom_left], "8")
        self.assertEqual(rows["row"][borders], "1,1,1,1")
        self.assertEqual(rows["row"][margin_top], "0")
        self.assertEqual(rows["row"][shadow], "false,0,7,0")

    def test_a_drawn_tab_paints_nothing_of_its_own(self):
        for style in THEMES:
            with self.subTest(style=style):
                rows = self.styles(style)
                bg, borders, margin_top, padding, shadow, gradient, foreground = 0, 3, 5, 6, 7, 8, 9
                for name in ("drawn", "drawn-hover", "drawn-active", "drawn-text"):
                    self.assertEqual(rows[name][bg], "#00000000", name)
                    self.assertEqual(rows[name][borders], "0,0,0,0", name)
                    self.assertEqual(rows[name][shadow], "none", name)
                    self.assertEqual(rows[name][gradient], "0", name)
                    self.assertEqual(rows[name][margin_top], "0", name)
                    # top, right, left, bottom
                    self.assertEqual(rows[name][padding], "2,5,5,2", name)
                # what the theme would draw otherwise
                self.assertNotEqual(rows["active"][gradient], "0")
                self.assertNotEqual(rows["tab"][shadow], "none")
                # the text keeps the theme's colour unless Forge sets one that reads better
                self.assertEqual(rows["drawn"][foreground], THEMES[style][2] + "ff")
                self.assertEqual(rows["drawn-text"][foreground], "#000000ff")


if __name__ == "__main__":
    unittest.main()

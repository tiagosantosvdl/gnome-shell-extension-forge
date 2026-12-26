"""The tabs as cairo draws them (lib/extension/tab-shapes.js), checked pixel by pixel.

gjs draws scenes with real cairo to PNG files, laid over a focus border band as the bar lies over
the focus border; skipped when gjs or its cairo module is missing.
"""
import json
import shutil
import struct
import subprocess
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

ORANGE = (233, 84, 32, 255)
TITLE = (34, 34, 38, 255)
FILL = (0, 0, 200, 255)
HOVER = (200, 0, 0, 255)
BORDER = (0, 0, 0, 64)
WIDTH = 1300
HEIGHT = 35

SCRIPT = """
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import { drawOutline, drawTabShapes, selectedTabOutline, tabRadius, tabScene } from '%s';
const [file, out] = ARGV;
const scenes = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(file)[1]));
for (const [name, { spec, highlight, width, height, band }] of Object.entries(scenes)) {
  const shapes = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
  const cr = new Cairo.Context(shapes);
  if (highlight) {
    // as Tree.selectedOutline() has it drawn over the selected tab
    const { bases, selected, outset, step, borderWidth: border } = spec;
    const [x1, x2] = bases[selected];
    const radius = tabRadius(spec.radius, height, outset, step, border);
    const outline = selectedTabOutline({ x1, x2, height, outset, border, radius });
    drawOutline(cr, outline, highlight);
  } else {
    drawTabShapes(cr, tabScene(spec));
  }
  cr.$dispose();
  // the focus border's top edge, under the bar's bottom `band` px
  const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
  const out_cr = new Cairo.Context(surface);
  if (band > 0) {
    out_cr.setSourceRGBA(%f, %f, %f, 1);
    out_cr.rectangle(0, height - band, width, band);
    out_cr.fill();
  }
  out_cr.setSourceSurface(shapes, 0, 0);
  out_cr.paint();
  out_cr.$dispose();
  surface.writeToPNG(`${out}/${name}.png`);
}
print('DONE');
"""


def colour(rgba):
    red, green, blue, alpha = rgba
    return {"red": red, "green": green, "blue": blue, "alpha": alpha}


def read_png(path):
    """The pixels of an 8-bit RGBA PNG, as rows of (r, g, b, a)."""
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos, chunks, header = 8, b"", None
    while pos < len(data):
        (length,) = struct.unpack(">I", data[pos:pos + 4])
        kind = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + length]
        if kind == b"IHDR":
            header = struct.unpack(">IIBBBBB", body)
        elif kind == b"IDAT":
            chunks += body
        pos += 12 + length
    width, height, depth, colour_type = header[:4]
    assert depth == 8 and colour_type == 6, header
    raw = zlib.decompress(chunks)
    stride = width * 4
    rows, previous = [], bytearray(stride)
    for y in range(height):
        kind = raw[y * (stride + 1)]
        line = bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            left = line[i - 4] if i >= 4 else 0
            up = previous[i]
            corner = previous[i - 4] if i >= 4 else 0
            if kind == 1:
                line[i] = (line[i] + left) & 255
            elif kind == 2:
                line[i] = (line[i] + up) & 255
            elif kind == 3:
                line[i] = (line[i] + (left + up) // 2) & 255
            elif kind == 4:
                p = left + up - corner
                pa, pb, pc = abs(p - left), abs(p - up), abs(p - corner)
                predictor = left if pa <= pb and pa <= pc else up if pb <= pc else corner
                line[i] = (line[i] + predictor) & 255
        rows.append([tuple(line[x * 4:x * 4 + 4]) for x in range(width)])
        previous = line
    return rows


def spec(bases, selected, *, outline=True, title=None, hovered=None, border_shown=True, fill=FILL):
    return {
        "bases": bases,
        "selected": selected,
        "hovered": hovered or [],
        "height": HEIGHT,
        "outset": 2,
        "borderShown": border_shown,
        "outline": {"width": 2, "color": colour(ORANGE)} if outline else None,
        "radius": 12,
        "step": 1,
        "fill": colour(fill),
        "hoverFill": colour(HOVER),
        "border": colour(BORDER),
        "borderWidth": 1,
        "selectedFill": colour(title) if title else None,
        "inactiveAlpha": 0.7,
    }


def bases(count, start=26, width=200, overlap=9):
    """Boxes `width` wide from `start`, each `overlap` over the one before (TabBarLayout)."""
    return [[start + i * (width - overlap), start + i * (width - overlap) + width] for i in range(count)]


SCENES = {
    # three tabs, the middle one selected and focused, filled with its title bar colour
    "focused": {"spec": spec(bases(3), 1, title=TITLE), "band": 2},
    # five tabs that are not selected, then the selected one
    "row": {"spec": spec(bases(6), 5), "band": 2},
    # the selected tab in the middle of five
    "middle": {"spec": spec(bases(5), 2), "band": 2},
    # the first tab under the pointer, the last selected
    "hover": {"spec": spec(bases(3), 2, hovered=[True, False, False]), "band": 2},
    # a theme whose buttons are translucent
    "translucent": {"spec": spec(bases(3), 2, fill=(0, 0, 200, 128)), "band": 0},
    # a selected tab in a group without focus, and the highlight over it while it is dragged
    "dragged": {"spec": spec(bases(1), 0, outline=False, border_shown=False), "band": 0},
    "highlight": {
        "spec": spec(bases(1), 0, outline=False, border_shown=False),
        "highlight": colour((0, 128, 255, 255)),
        "band": 0,
    },
    "pale highlight": {
        "spec": spec(bases(1), 0, outline=False, border_shown=False),
        "highlight": colour((0, 128, 255, 102)),
        "band": 0,
    },
}


class TabShapesRenderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which("gjs"):
            raise unittest.SkipTest("gjs is unavailable")
        cls.directory = tempfile.TemporaryDirectory()
        out = Path(cls.directory.name)
        script = out / "render.mjs"
        module = (ROOT / "lib/extension/tab-shapes.js").as_uri()
        script.write_text(SCRIPT % ((module,) + tuple(c / 255 for c in ORANGE[:3])))
        scenes = {name: {**scene, "width": WIDTH, "height": HEIGHT} for name, scene in SCENES.items()}
        (out / "scenes.json").write_text(json.dumps(scenes))
        run = subprocess.run(
            ["gjs", "-m", str(script), str(out / "scenes.json"), str(out)],
            capture_output=True, text=True, timeout=60,
        )
        if "DONE" not in run.stdout:
            cls.directory.cleanup()
            raise unittest.SkipTest("gjs could not draw with cairo here: " + run.stderr.strip()[:300])
        cls.images = {name: read_png(out / f"{name}.png") for name in SCENES}

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def test_the_focus_border_shows_unchanged_beside_the_selected_tab(self):
        rows = self.images["focused"]
        # The selected tab's box is [217, 417]; its flares reach 9.7px beyond it, to x 207.3 and
        # 426.7, and run into the border in its colour. The inner edge of that outline (radius
        # 14 about the flare's centre, 14px above the window) meets the window at the flare's
        # foot and is 5.2px further in at the border's top row: only between them does the
        # tab's fill show.
        for y, (left, right) in ((HEIGHT - 2, (212, 422)), (HEIGHT - 1, (207, 427))):
            for x in list(range(0, left)) + list(range(right, WIDTH)):
                self.assertEqual(rows[y][x], ORANGE, (x, y))

    def test_the_selected_tab_reaches_over_the_border_into_the_window(self):
        rows = self.images["focused"]
        for y in (HEIGHT - 2, HEIGHT - 1, 20):
            self.assertEqual(rows[y][317], TITLE)
        # its outline is the border's colour, along its top
        self.assertEqual(rows[0][317], ORANGE)

    def test_the_other_tabs_end_on_the_border_and_are_translucent(self):
        rows = self.images["focused"]
        # (PNG keeps colours unpremultiplied: a channel can be a unit off)
        self.assertTrue(all(abs(a - b) <= 1 for a, b in zip(rows[HEIGHT - 3][126], FILL[:3])))
        self.assertIn(rows[HEIGHT - 3][126][3], (178, 179))
        # they start a pixel lower than the selected tab
        self.assertEqual(rows[0][126][3], 0)
        self.assertGreater(rows[1][126][3], 0)

    def test_the_selected_tab_lies_over_its_neighbours(self):
        rows = self.images["focused"]
        # where the first tab (box ending at 226) and the selected one (box starting at 217)
        # overlap, halfway up: the selected tab's fill, not the first tab's edge
        self.assertEqual(rows[20][222], TITLE)

    def test_each_tab_lies_over_the_one_on_its_right(self):
        rows = self.images["hover"]
        # the first tab (hovered, red) ends at 226, the second (blue) starts at 217: in their
        # overlap, halfway up, the first tab's fill shows
        red, green, blue, _ = rows[20][221]
        self.assertGreater(red, 150)
        self.assertLess(blue, 50)

    def test_a_tab_hides_the_one_under_it_even_with_a_translucent_theme(self):
        rows = self.images["translucent"]
        # where the first two tabs overlap, halfway up, as in the first tab's body
        self.assertEqual(rows[20][221], rows[20][126])
        self.assertIn(rows[20][126][3], (89, 90))

    def test_every_meeting_of_two_tabs_looks_the_same(self):
        rows = self.images["row"]
        boxes = bases(6)
        crops = [
            [row[x2 - 16:x2 + 4] for row in rows] for _, x2 in boxes[:4]
        ]
        for crop in crops[1:]:
            self.assertEqual(crop, crops[0])

    def test_the_selected_tab_meets_both_neighbours_alike(self):
        rows = self.images["middle"]
        x1, x2 = bases(5)[2]
        # as drawn: colours premultiplied by their alpha
        drawn = lambda p: [c * p[3] / 255 for c in p[:3]] + [p[3]]
        left = [row[x1 - 4:x1 + 16] for row in rows]
        right = [list(reversed(row[x2 - 16:x2 + 4])) for row in rows]
        for y, (a, b) in enumerate(zip(left, right)):
            for x, (p, q) in enumerate(zip(a, b)):
                # cairo's antialiasing is not exactly symmetric: a few units at the edges
                close = all(abs(i - j) <= 6 for i, j in zip(drawn(p), drawn(q)))
                self.assertTrue(close, (x, y, p, q))

    def test_the_highlight_covers_the_dragged_tab_and_nothing_else(self):
        tab, highlight = self.images["dragged"], self.images["highlight"]
        covered = 0
        for y, (tab_row, highlight_row) in enumerate(zip(tab, highlight)):
            for x, (p, q) in enumerate(zip(tab_row, highlight_row)):
                # (the tab is drawn as its border and its fill, each with soft edges)
                self.assertLessEqual(abs(p[3] - q[3]), 40, (x, y))
                self.assertEqual(p[3] == 255, q[3] == 255, (x, y))
                covered += q[3] == 255
        self.assertGreater(covered, 190 * (HEIGHT - 1))

    def test_the_highlight_has_the_colour_and_the_opacity_of_the_preview(self):
        self.assertEqual(self.images["highlight"][20][126], (0, 128, 255, 255))
        red, green, blue, alpha = self.images["pale highlight"][20][126]
        self.assertEqual(alpha, 102)
        self.assertTrue(red <= 1 and abs(green - 128) <= 2 and blue >= 254, (red, green, blue))


if __name__ == "__main__":
    unittest.main()

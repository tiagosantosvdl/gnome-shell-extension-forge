const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const context = vm.createContext({});
vm.runInContext(
  fs
    .readFileSync(path.join(__dirname, "../lib/shared/layout-state.js"), "utf8")
    .replace(/^export /gm, ""),
  context
);
const { nextTimestamp } = context;
const MAX_TIMESTAMP = Date.UTC(2100, 0, 1);
const plain = (value) => JSON.parse(JSON.stringify(value));
const leaf = (key, percent) => ({ key, ...(percent === undefined ? {} : { percent }) });
const group = (...children) => ({ layout: "HSPLIT", children });
const monitor = (id, tree, index = 0) => ({ id, workspaces: [{ index, tree }] });
const displays = [{ id: "external-A", primary: true }, { id: "external-B" }];
const external = {
  monitors: [
    monitor("external-A", group(leaf("whatsapp"), leaf("code"))),
    monitor(
      "external-B",
      group(
        { layout: "TABBED", children: [leaf("teams"), leaf("calendar")] },
        leaf("microsoft-edge")
      )
    ),
  ],
};

function assertNoNestedGroups(tree, grouped = false) {
  const group = tree.layout === "TABBED" || tree.layout === "STACKED";
  assert.ok(!group || !grouped, "A group must not have another group ancestor");
  for (const child of tree.children || []) assertNoNestedGroups(child, grouped || group);
}

for (const outer of ["TABBED", "STACKED"])
  for (const inner of ["TABBED", "STACKED"])
    for (const split of [null, "HSPLIT", "VSPLIT"])
      test(`legacy ${inner} inside ${outer} through ${
        split || "no split"
      } loses only nested groups`, () => {
        const nested = { layout: inner, children: [leaf("terminal"), leaf("files")] };
        const saved = {
          layout: outer,
          splitLayout: "VSPLIT",
          children: [
            leaf("edge"),
            split ? { layout: split, children: [nested, leaf("viewer")] } : nested,
            leaf("firefox"),
          ],
        };
        const before = JSON.stringify(saved);
        const profile = { monitors: [monitor("A", saved, 2)] };
        const loaded = context.readState({ version: 1, configurations: { '["A"]': profile } });
        const tree = loaded.configurations['["A"]'].monitors[0].workspaces[0].tree;
        assertNoNestedGroups(tree);
        assert.equal(tree.layout, outer);
        assert.equal(tree.splitLayout, "VSPLIT");
        if (split) assert.equal(tree.children[1].layout, split);
        assert.deepEqual(
          Array.from(context.layoutKeys(tree)),
          split
            ? ["edge", "terminal", "files", "viewer", "firefox"]
            : ["edge", "terminal", "files", "firefox"]
        );
        assert.deepEqual(plain(context.normalizeLayout(tree)), plain(tree));
        assert.equal(JSON.stringify(saved), before);
        assert.equal(loaded.configurations['["A"]'].monitors[0].workspaces[0].index, 2);
      });

test("a small display makes split members separate outer tabs without nesting", () => {
  const saved = {
    layout: "TABBED",
    children: [
      leaf("browser"),
      group(leaf("terminal"), { layout: "VSPLIT", children: [leaf("files"), leaf("viewer")] }),
    ],
  };
  const fitted = context.fitLayout(saved, 700, 900, () => ({ width: 400, height: 300 }));
  assertNoNestedGroups(fitted);
  assert.equal(fitted.layout, "TABBED");
  assert.deepEqual(plain(fitted.children), [
    leaf("browser"),
    leaf("terminal"),
    leaf("files"),
    leaf("viewer"),
  ]);
});

test("saving missing apps cannot bring back nested tabs after a live group changes", () => {
  const previous = {
    monitors: [
      monitor("A", {
        layout: "TABBED",
        children: [
          leaf("browser"),
          group({ layout: "TABBED", children: [leaf("terminal"), leaf("files")] }),
        ],
      }),
    ],
  };
  const current = {
    monitors: [
      monitor("A", { layout: "TABBED", children: [leaf("browser"), group(leaf("terminal"))] }),
    ],
  };
  const merged = context.mergeProfile(previous, current);
  const tree = merged.monitors[0].workspaces[0].tree;
  assertNoNestedGroups(tree);
  assert.deepEqual(Array.from(context.layoutKeys(tree)), ["browser", "terminal", "files"]);
  const migrated = context.migrateProfile(merged, [{ id: "C", primary: true }]);
  assertNoNestedGroups(migrated.monitors[0].workspaces[0].tree);
});

test("configuration identity ignores monitor order, geometry and workspace count", () => {
  assert.equal(
    context.configurationKey(displays),
    context.configurationKey([...displays].reverse())
  );
  assert.equal(
    context.configurationKey(displays),
    context.configurationKey(displays.map((m) => ({ ...m, x: 100, width: 800 })))
  );
  assert.notEqual(
    context.configurationKey(displays),
    context.configurationKey([{ id: "built-in" }])
  );
});

test("hardware serials survive connector changes and missing serials use the connector", () => {
  assert.equal(
    context.monitorIdentity(["DP-1", "IVM", "screen", "123"]),
    context.monitorIdentity(["DP-3", "IVM", "screen", "123"])
  );
  assert.notEqual(
    context.monitorIdentity(["DP-1", "IVM", "screen", "0x00000000"]),
    context.monitorIdentity(["DP-2", "IVM", "screen", "0x00000000"])
  );
});

test("Edge app identities include the profile and do not depend on titles", () => {
  assert.equal(
    context.windowIdentity({ get_wm_class: () => "msedge-teams-Default" }),
    "msedge-teams-Default"
  );
  assert.notEqual(
    context.windowIdentity({ get_wm_class: () => "msedge-teams-Profile1" }),
    "msedge-teams-Default"
  );
});

test("disconnecting arbitrary displays preserves groups and the original profile", () => {
  const before = JSON.stringify(external);
  const result = context.migrateProfile(external, [{ id: "built-in", primary: true }]);
  assert.equal(result.monitors[0].id, "built-in");
  assert.deepEqual(Array.from(context.layoutKeys(result.monitors[0].workspaces[0].tree)).sort(), [
    "calendar",
    "code",
    "microsoft-edge",
    "teams",
    "whatsapp",
  ]);
  assert.equal(JSON.stringify(external), before);
  assert.equal(result.monitors[0].workspaces[0].tree.children.length, 2);
});

test("partial disconnection preserves surviving displays and puts missing groups on primary", () => {
  const result = context.migrateProfile(external, [
    displays[1],
    { id: "new-display", primary: true },
  ]);
  assert.deepEqual(Array.from(context.layoutKeys(result.monitors[0].workspaces[0].tree)).sort(), [
    "calendar",
    "microsoft-edge",
    "teams",
  ]);
  assert.deepEqual(Array.from(context.layoutKeys(result.monitors[1].workspaces[0].tree)).sort(), [
    "code",
    "whatsapp",
  ]);
});

test("workspace memberships survive migration to a different display configuration", () => {
  const result = context.migrateProfile(
    { monitors: [monitor("external-A", group(leaf("teams")), 3)] },
    [{ id: "built-in", primary: true }]
  );
  assert.equal(result.monitors[0].workspaces[0].index, 3);
});

test("saving a partially reopened session keeps missing apps in their saved group", () => {
  const previous = {
    monitors: [monitor("A", { layout: "TABBED", children: [leaf("teams"), leaf("calendar")] })],
  };
  const current = { monitors: [monitor("A", group(leaf("teams")))] };
  const merged = context.mergeProfile(previous, current);
  assert.deepEqual(Array.from(context.layoutKeys(merged.monitors[0].workspaces[0].tree)).sort(), [
    "calendar",
    "teams",
  ]);
  const empty = context.mergeProfile(merged, { monitors: [monitor("A", group())] });
  assert.deepEqual(Array.from(context.layoutKeys(empty.monitors[0].workspaces[0].tree)).sort(), [
    "calendar",
    "teams",
  ]);
});

test("moving a live app preserves independent history on another monitor and workspace", () => {
  const previous = { monitors: [monitor("A", group(leaf("teams")), 2), monitor("B", group())] };
  const current = { monitors: [monitor("A", group()), monitor("B", group(leaf("teams")), 1)] };
  const merged = context.mergeProfile(previous, current);
  assert.equal(
    merged.monitors[0].workspaces.flatMap((ws) => context.layoutKeys(ws.tree)).length,
    1
  );
  assert.deepEqual(Array.from(context.layoutKeys(merged.monitors[1].workspaces[0].tree)), [
    "teams",
  ]);
});

test("a single regular Edge slot matches all its windows and is consumed only once", () => {
  const windows = new Map([["microsoft-edge", ["window-1", "window-2"]]]);
  const projected = context.projectLayout(
    group(leaf("microsoft-edge"), leaf("microsoft-edge")),
    windows
  );
  assert.equal(projected.children.length, 1);
  assert.deepEqual(projected.children[0].windows, ["window-1", "window-2"]);
  assert.equal(windows.size, 0);
});

test("small displays use tabs when saved columns would violate window minimum sizes", () => {
  const saved = group(leaf("teams"), leaf("calendar"), leaf("code"));
  const fitted = context.fitLayout(saved, 800, 600, () => ({ width: 400, height: 200 }));
  assert.equal(fitted.layout, "TABBED");
  assert.equal(saved.layout, "HSPLIT");
  assert.deepEqual(Array.from(context.layoutKeys(fitted)), ["teams", "calendar", "code"]);
});

test("legacy proportions are ignored when fitting restored splits", () => {
  const fitted = context.fitLayout(
    group(leaf("teams", 0.7), leaf("code", 0.3)),
    2000,
    1000,
    () => ({ width: 300, height: 200 })
  );
  assert.equal(fitted.layout, "HSPLIT");
  assert.deepEqual(plain(fitted), group(leaf("teams"), leaf("code")));
  // This split fits equally, even though its old small left share would not.
  const equalFit = context.fitLayout(
    group(leaf("teams", 0.1), leaf("code", 0.9)),
    1000,
    1000,
    () => ({ width: 300, height: 200 })
  );
  assert.equal(equalFit.layout, "HSPLIT");
});

test("loading legacy files removes sizing without losing placement or split direction", () => {
  const profile = {
    monitors: [
      monitor(
        "A",
        {
          layout: "HSPLIT",
          percent: 1,
          children: [
            { layout: "TABBED", splitLayout: "VSPLIT", percent: 0.7, children: [leaf("teams", 1)] },
            leaf("code", 0.3),
          ],
        },
        2
      ),
    ],
  };
  const before = JSON.stringify(profile);
  const loaded = context.readState({ version: 1, configurations: { '["A"]': profile } });
  const tree = loaded.configurations['["A"]'].monitors[0].workspaces[0].tree;
  assert.equal(JSON.stringify(tree).includes('"percent"'), false);
  assert.equal(tree.children[0].splitLayout, "VSPLIT");
  assert.equal(loaded.configurations['["A"]'].monitors[0].workspaces[0].index, 2);
  assert.equal(JSON.stringify(profile), before);
  const merged = context.mergeProfile(profile, {
    monitors: [monitor("A", group(leaf("teams", 0.5)), 2)],
  });
  assert.equal(JSON.stringify(merged).includes('"percent"'), false);
  assert.deepEqual(Array.from(context.layoutKeys(merged.monitors[0].workspaces[0].tree)).sort(), [
    "code",
    "teams",
  ]);
});

test("configuration round trips keep independent layouts for any active display sets", () => {
  const externalKey = context.configurationKey(displays);
  const mobileKey = context.configurationKey([{ id: "built-in" }]);
  const mobile = context.migrateProfile(external, [{ id: "built-in", primary: true }]);
  mobile.monitors[0].workspaces[0].tree = {
    layout: "TABBED",
    children: [leaf("teams"), leaf("code")],
  };
  const state = context.readState(
    JSON.parse(
      JSON.stringify({
        version: 1,
        configurations: { [externalKey]: external, [mobileKey]: mobile },
      })
    )
  );
  assert.deepEqual(plain(state.configurations[externalKey]), external);
  assert.deepEqual(plain(state.configurations[mobileKey]), plain(mobile));
});

test("invalid and excessively deep saved layouts are ignored", () => {
  const invalid = { monitors: [monitor("A", { layout: "INVALID", children: [] })] };
  assert.equal(
    Object.keys(
      context.readState({ version: 1, configurations: { '["A"]': invalid } }).configurations
    ).length,
    0
  );
  let deep = leaf("teams");
  for (let i = 0; i < 30; i++) deep = group(deep);
  assert.equal(context.validateLayout(deep), false);
  assert.deepEqual(plain(context.readState({ version: 99 })), { version: 1, configurations: {} });
});

test("placement history in another workspace survives saving a local window of the same app", () => {
  const previous = {
    monitors: [monitor("A", { layout: "TABBED", children: [leaf("browser"), leaf("editor")] }, 2)],
  };
  const current = { monitors: [monitor("A", group(leaf("browser")), 0)] };
  const merged = context.mergeProfile(previous, current);
  assert.deepEqual(
    Array.from(context.layoutKeys(merged.monitors[0].workspaces.find((ws) => ws.index === 2).tree)),
    ["browser", "editor"]
  );
  assert.deepEqual(
    Array.from(context.layoutKeys(merged.monitors[0].workspaces.find((ws) => ws.index === 0).tree)),
    ["browser"]
  );
});

test("fitting a singleton tab does not reserve a tab bar", () => {
  const saved = {
    layout: "VSPLIT",
    children: [{ layout: "TABBED", children: [leaf("one")] }, leaf("two")],
  };
  const fitted = context.fitLayout(saved, 500, 200, () => ({ width: 100, height: 100 }));
  assert.equal(fitted.layout, "VSPLIT");
  assert.equal(fitted.collapsedSplit, undefined);
});

test("fitting a same-app tab with two windows reserves its tab bar", () => {
  const saved = {
    layout: "VSPLIT",
    children: [{ layout: "TABBED", children: [{ key: "one", windows: [1, 2] }] }, leaf("two")],
  };
  const fitted = context.fitLayout(saved, 500, 200, () => ({ width: 100, height: 100 }));
  assert.equal(fitted.layout, "TABBED");
  assert.equal(fitted.collapsedSplit, true);
});

test("untimestamped configuration and per-monitor histories are discarded without mutation", () => {
  const old = {
    version: 1,
    lastConfiguration: '["A","B"]',
    configurations: {
      '["A","B"]': {
        monitors: [monitor("A", group(leaf("current"))), monitor("B", group(leaf("mail")))],
      },
      '["A","C"]': {
        monitors: [monitor("A", group(leaf("stale"))), monitor("C", group(leaf("editor")))],
      },
    },
  };
  const before = JSON.stringify(old);
  const state = context.readMonitorState(old);
  assert.equal(state.version, 3);
  assert.deepEqual(plain(state.monitors), {});
  assert.deepEqual(
    plain(
      context.readMonitorState({
        version: 2,
        monitors: { A: old.configurations['["A","B"]'].monitors[0] },
      })
    ),
    { version: 3, monitors: {} }
  );
  assert.equal(JSON.stringify(old), before);
  assert.deepEqual(plain(context.readMonitorState(state)), plain(state));
});

test("per-monitor state rejects invalid histories independently", () => {
  const state = context.readMonitorState({
    version: 3,
    monitors: {
      A: {
        id: "A",
        workspaces: [{ index: 0, placements: { browser: 1000 }, tree: group(leaf("browser")) }],
      },
      B: monitor("B", { layout: "invalid", children: [] }),
    },
  });
  assert.deepEqual(Object.keys(state.monitors), ["A"]);
  assert.deepEqual(plain(context.readMonitorState({ version: 99 })), { version: 3, monitors: {} });
});

test("loading removes invalid placement clocks and superseded snapshots at the same location", () => {
  const workspace = (index, placements, tree) => ({ index, placements, tree });
  const value = {
    version: 3,
    monitors: {
      A: {
        id: "A",
        workspaces: [
          workspace(0, { old: 100 }, group(leaf("old"))),
          workspace(
            0,
            { teams: 300, outlook: 300, invalid: -1, missing: undefined },
            {
              layout: "TABBED",
              children: [
                leaf("teams"),
                leaf("outlook"),
                leaf("invalid"),
                leaf("missing"),
                leaf("teams"),
              ],
            }
          ),
          workspace(0, { stale: 200 }, group(leaf("stale"))),
          workspace(1, { invalid: "400" }, group(leaf("invalid"))),
        ],
      },
    },
  };
  const before = JSON.stringify(value);
  const loaded = context.readMonitorState(value);
  const saved = loaded.monitors.A.workspaces;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].index, 0);
  assert.deepEqual(Array.from(context.layoutKeys(saved[0].tree)), ["teams", "outlook"]);
  assert.deepEqual(plain(saved[0].placements), { teams: 300, outlook: 300 });
  assert.equal(saved[0].updatedAt, 300);
  assert.equal(JSON.stringify(value), before);
  assert.deepEqual(plain(context.readMonitorState(loaded)), plain(loaded));
});

test("all missing apps keep their group and placement times when a workspace becomes empty", () => {
  const previous = context.mergeProfile(
    null,
    { monitors: [monitor("A", { layout: "TABBED", children: [leaf("teams"), leaf("outlook")] })] },
    100
  );
  const merged = context.mergeProfile(previous, { monitors: [monitor("A", group())] }, 200);
  const ws = merged.monitors[0].workspaces[0];
  assert.equal(ws.tree.layout, "TABBED");
  assert.deepEqual(plain(ws.placements), { teams: 100, outlook: 100 });
  assert.equal(ws.updatedAt, 100);
});

test("unrelated group edits and repeat saves cannot refresh stale placements", () => {
  const initial = {
    monitors: [
      monitor(
        "A",
        group(
          { layout: "TABBED", children: [leaf("teams"), leaf("outlook")] },
          { layout: "TABBED", children: [leaf("editor"), leaf("files")] }
        )
      ),
    ],
  };
  const previous = context.mergeProfile(null, initial, 100);
  const edited = plain(initial);
  edited.monitors[0].workspaces[0].tree.children[1].layout = "STACKED";
  // The first group's apps are closed; editing the other group must not make
  // their retained slots look like newer placements.
  edited.monitors[0].workspaces[0].tree.children.shift();
  const merged = context.mergeProfile(previous, edited, 200);
  assert.deepEqual(plain(merged.monitors[0].workspaces[0].placements), {
    teams: 100,
    outlook: 100,
    editor: 200,
    files: 200,
  });
  const again = context.mergeProfile(merged, edited, 300);
  assert.deepEqual(plain(again), plain(merged));
});

test("moving a group updates all its member clocks while keeping independent histories", () => {
  const tabbed = { layout: "TABBED", children: [leaf("teams"), leaf("outlook")] };
  const initial = { monitors: [monitor("A", group(tabbed, leaf("editor")))] };
  const previous = context.mergeProfile(null, initial, 100);
  const edited = {
    monitors: [monitor("A", group(leaf("editor"), tabbed)), monitor("B", group(leaf("teams")))],
  };
  const result = context.mergeProfile(previous, edited, 200);
  assert.equal(result.monitors[0].workspaces[0].placements.teams, 200);
  assert.equal(result.monitors[0].workspaces[0].placements.outlook, 200);
  assert.equal(result.monitors[1].workspaces[0].placements.teams, 200);
  assert.deepEqual(Array.from(context.layoutKeys(result.monitors[0].workspaces[0].tree)).sort(), [
    "editor",
    "outlook",
    "teams",
  ]);
});

test("a backward wall clock still assigns newer placement timestamps", () => {
  const original = { monitors: [monitor("A", group(leaf("teams"), leaf("editor")))] };
  const previous = context.mergeProfile(null, original, 100);
  const current = { monitors: [monitor("A", group(leaf("editor"), leaf("teams")))] };
  const result = context.mergeProfile(previous, current, 50);
  assert.equal(result.monitors[0].workspaces[0].placements.teams, 101);
});

test("invalid placement timestamps are discarded rather than assigned a new time", () => {
  for (const timestamp of [
    undefined,
    null,
    0,
    -1,
    0.5,
    NaN,
    Infinity,
    "123",
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const value = {
      version: 3,
      monitors: {
        A: {
          id: "A",
          workspaces: [
            {
              index: 0,
              tree: group(leaf("browser")),
              placements: { browser: timestamp },
            },
          ],
        },
      },
    };
    assert.deepEqual(plain(context.readMonitorState(value)), { version: 3, monitors: {} });
  }
});

test("a deliberately replaced group does not inherit closed members from its superseded group", () => {
  const previous = context.mergeProfile(
    null,
    {
      monitors: [
        monitor(
          "A",
          group(
            { layout: "TABBED", children: [leaf("browser"), leaf("closed-mail")] },
            leaf("editor")
          )
        ),
      ],
    },
    100
  );
  const current = {
    monitors: [
      monitor("A", group({ layout: "TABBED", children: [leaf("browser"), leaf("editor")] })),
    ],
  };
  const result = context.mergeProfile(previous, current, 200);
  const groups = [];
  const visit = (node) => {
    if (node.layout === "TABBED") groups.push(Array.from(context.layoutKeys(node)));
    for (const child of node.children || []) visit(child);
  };
  visit(result.monitors[0].workspaces[0].tree);
  assert.deepEqual(groups, [["closed-mail"], ["browser", "editor"]]);
});

const loadOne = (ws) => {
  const state = context.readMonitorState({
    version: 3,
    monitors: { A: { id: "A", workspaces: [{ index: 0, ...ws }] } },
  });
  return state.monitors.A?.workspaces[0];
};

test("one slot that is not valid costs only itself when saved layouts load", () => {
  const long = "x".repeat(600);
  const loaded = loadOne({
    placements: { mail: 100, chat: 200, [long]: 300 },
    tree: {
      layout: "HSPLIT",
      children: [
        leaf("mail"),
        null,
        leaf(long),
        { key: 7 },
        { layout: "invalid", children: [leaf("mail")] },
        { layout: "VSPLIT", splitLayout: "sideways", children: [leaf("chat")] },
      ],
    },
  });
  assert.deepEqual(plain(loaded.placements), { mail: 100, chat: 200 });
  assert.deepEqual(plain(loaded.tree), {
    layout: "HSPLIT",
    children: [leaf("mail"), { layout: "VSPLIT", children: [leaf("chat")] }],
  });
});

test("an app with an overlong ID keeps its place and loses nobody else's", () => {
  const window = { get_wm_class: () => "x".repeat(5000) };
  const key = context.windowIdentity(window);
  const current = monitor("A", group(leaf(key), leaf("mail")));
  const saved = context.mergeProfile(null, { monitors: [current] }, 1000);
  const loaded = loadOne(plain(saved.monitors[0].workspaces[0]));
  assert.deepEqual(Array.from(context.layoutKeys(loaded.tree)), [key, "mail"]);
});

test("saved layouts stop growing: the closed apps placed longest ago go first", () => {
  let saved = null;
  const open = (key, now) => {
    const current = monitor("A", group(leaf("mail"), leaf(key)));
    saved = context.mergeProfile(saved, { monitors: [current] }, now);
  };
  for (let i = 0; i < 400; i++) open(`app-${i}`, 1000 + i);
  const [ws] = saved.monitors[0].workspaces;
  const keys = Array.from(context.layoutKeys(ws.tree));
  assert.equal(keys.length, 128);
  assert.ok(keys.includes("mail"), "an app that is open stays, however long ago it was placed");
  assert.ok(keys.includes("app-399"));
  assert.ok(keys.includes("app-300"));
  assert.equal(keys.includes("app-0"), false);
  assert.deepEqual(Object.keys(ws.placements).sort(), [...keys].sort());
  // and what is saved loads completely, with the same places
  assert.deepEqual(plain(loadOne(plain(ws))), plain(ws));
  const again = context.mergeProfile(
    saved,
    { monitors: [monitor("A", group(leaf("mail"), leaf("app-399")))] },
    9999
  );
  assert.deepEqual(plain(again.monitors[0].workspaces[0].placements), plain(ws.placements));
});

test("a placement clock from a damaged file cannot use up the numbers for later ones", () => {
  const loaded = loadOne({
    placements: { mail: 100, chat: Number.MAX_SAFE_INTEGER },
    tree: group(leaf("mail"), leaf("chat")),
  });
  assert.deepEqual(plain(loaded.placements), { mail: 100 });
  // the highest clock that is accepted: those that follow it are still valid
  const highest = MAX_TIMESTAMP - 1;
  const last = loadOne({ placements: { mail: highest }, tree: group(leaf("mail")) });
  assert.deepEqual(plain(last.placements), { mail: highest });
  const saved = { monitors: [{ id: "A", workspaces: [last] }] };
  const current = { monitors: [monitor("A", group(leaf("mail"), leaf("chat")))] };
  const now = nextTimestamp(context.latestTimestamp(saved));
  const [workspace] = context.mergeProfile(saved, current, now).monitors[0].workspaces;
  const { placements } = loadOne(plain(workspace));
  assert.deepEqual(Object.keys(placements).sort(), ["chat", "mail"]);
});

test("a new placement clock is the time, or later than the newest one stored", () => {
  const before = Date.now();
  const clock = nextTimestamp(5);
  assert.ok(clock >= before && clock <= Date.now());
  assert.equal(nextTimestamp(before + 1e6), before + 1e6 + 1);
});

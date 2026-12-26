// Serializable layout operations; this module has no dependency on GNOME.
const layouts = new Set(["HSPLIT", "VSPLIT", "TABBED", "STACKED"]);
const MAX_KEY_LENGTH = 512;
const MAX_DEPTH = 24;
// App slots kept per display and workspace, the ones placed last: every app ever opened there
// has one, so without a limit the saved layouts keep growing.
const MAX_SLOTS = 128;
// No real placement is dated later. New clocks count on from the newest one, so a clock near
// the largest number would leave none for the placements after it.
const MAX_TIMESTAMP = Date.UTC(2100, 0, 1);
const clone = (value) => JSON.parse(JSON.stringify(value));

// Splits may be members of a group, but groups cannot be nested, even through
// intervening splits. Lift a nested group's members into its immediate parent
// without losing split directions, app slots, or window order. Resize weights
// in older files are session-only now.
export function normalizeLayout(tree) {
  const isGroup = (node) => node.layout === "TABBED" || node.layout === "STACKED";
  const visit = (source, grouped = false) => {
    const { percent, ...node } = source;
    if (node.children) {
      const withinGroup = grouped || isGroup(node);
      node.children = node.children.flatMap((child) => {
        const normalized = visit(child, withinGroup);
        return withinGroup && isGroup(normalized) ? normalized.children : [normalized];
      });
    }
    return node;
  };
  return visit(tree);
}

export function configurationKey(monitors) {
  return JSON.stringify(monitors.map((monitor) => monitor.id).sort());
}

export function monitorIdentity(spec) {
  const [connector, vendor, product, serial] = spec;
  const uniqueSerial = serial && !/^(0x)?0+$/.test(serial);
  return JSON.stringify([vendor, product, uniqueSerial ? serial : connector]);
}

export function windowIdentity(window) {
  const id = window.get_wm_class?.() || window.get_gtk_application_id?.() || null;
  // An app chooses its own ID: one longer than a saved layout may hold is cut short
  return id && id.slice(0, MAX_KEY_LENGTH);
}

export function layoutKeys(node) {
  if (!node) return [];
  return node.key ? [node.key] : (node.children || []).flatMap(layoutKeys);
}

export function validateLayout(node, depth = 0, budget = { remaining: 2048 }) {
  if (!node || depth > MAX_DEPTH || --budget.remaining < 0) return false;
  if (node.key) return typeof node.key === "string" && node.key.length <= MAX_KEY_LENGTH;
  return (
    layouts.has(node.layout) &&
    Array.isArray(node.children) &&
    node.children.length <= 256 &&
    node.children.every((child) => validateLayout(child, depth + 1, budget))
  );
}

/** The parts of a saved layout that are valid, so that one bad slot costs only itself; or null. */
function validParts(node, depth = 0, budget = { remaining: 2048 }) {
  if (!node || depth > MAX_DEPTH || --budget.remaining < 0) return null;
  if (node.key !== undefined) {
    const { key } = node;
    return typeof key === "string" && key && key.length <= MAX_KEY_LENGTH ? { key } : null;
  }
  if (!layouts.has(node.layout) || !Array.isArray(node.children)) return null;
  return {
    layout: node.layout,
    ...(["HSPLIT", "VSPLIT"].includes(node.splitLayout) ? { splitLayout: node.splitLayout } : {}),
    children: node.children.map((child) => validParts(child, depth + 1, budget)).filter(Boolean),
  };
}

export function readState(value) {
  if (value?.version !== 1 || !value.configurations || typeof value.configurations !== "object")
    return { version: 1, configurations: {} };
  const configurations = {};
  for (const [key, profile] of Object.entries(value.configurations).slice(-64)) {
    if (
      !Array.isArray(profile?.monitors) ||
      profile.monitors.length > 32 ||
      !profile.monitors.every(
        (monitor) =>
          typeof monitor.id === "string" &&
          Array.isArray(monitor.workspaces) &&
          monitor.workspaces.length <= 64 &&
          monitor.workspaces.every(
            (workspace) =>
              Number.isInteger(workspace.index) &&
              workspace.index >= 0 &&
              validateLayout(workspace.tree)
          )
      )
    )
      continue;
    if (key === configurationKey(profile.monitors))
      configurations[key] = {
        monitors: profile.monitors.map((monitor) => ({
          ...monitor,
          workspaces: monitor.workspaces.map((ws) => ({ ...ws, tree: normalizeLayout(ws.tree) })),
        })),
      };
  }
  return { version: 1, configurations, lastConfiguration: value.lastConfiguration };
}

export function validTimestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value < MAX_TIMESTAMP;
}

/** The clock of a placement made now: later than `newest`, also when the system's clock went back. */
export function nextTimestamp(newest, now = Date.now()) {
  return Math.min(Math.max(now, newest + 1), MAX_TIMESTAMP - 1);
}

export function placementTimestamp(workspace, key) {
  const value = workspace?.placements?.[key];
  return validTimestamp(value) ? value : 0;
}

export function latestTimestamp(profile) {
  let newest = 0;
  for (const monitor of profile?.monitors || [])
    for (const ws of monitor.workspaces)
      for (const timestamp of Object.values(ws.placements || {}))
        if (validTimestamp(timestamp)) newest = Math.max(newest, timestamp);
  return newest;
}

// One current tree per physical display/workspace, with independent placement
// clocks. Empty branches and duplicate app slots are superseded by the first
// (current) occurrence. Histories from other locations remain independent.
function cleanLayout(tree, allowed = () => true) {
  if (!tree) return { layout: "HSPLIT", children: [] };
  const seen = new Set();
  const visit = (node) => {
    if (node.key) {
      if (seen.has(node.key) || !allowed(node.key)) return null;
      seen.add(node.key);
      return { key: node.key };
    }
    const children = node.children.map(visit).filter(Boolean);
    return children.length ? { ...node, children } : null;
  };
  return visit(normalizeLayout(tree)) || { layout: "HSPLIT", children: [] };
}

// Version 3 deliberately discards untimestamped history. Assigning a fresh
// timestamp to legacy slots would make stale arrangements indistinguishable
// from placements the user has just changed.
export function readMonitorState(value) {
  const monitors = new Map();
  if (value?.version === 3 && value.monitors && typeof value.monitors === "object") {
    for (const monitor of Object.values(value.monitors).slice(-128)) {
      if (!monitor || typeof monitor.id !== "string" || !Array.isArray(monitor.workspaces))
        continue;
      const saved = monitors.get(monitor.id) || { id: monitor.id, workspaces: [] };
      const workspaces = new Map(saved.workspaces.map((ws) => [ws.index, ws]));
      for (const ws of monitor.workspaces.slice(-64)) {
        if (!Number.isInteger(ws?.index) || ws.index < 0) continue;
        const tree = cleanLayout(validParts(ws.tree), (key) => !!placementTimestamp(ws, key));
        const keys = layoutKeys(tree);
        if (!keys.length) continue;
        const placements = Object.fromEntries(
          keys.map((key) => [key, placementTimestamp(ws, key)])
        );
        const updatedAt = Math.max(...Object.values(placements));
        if ((workspaces.get(ws.index)?.updatedAt || 0) <= updatedAt)
          workspaces.set(ws.index, { index: ws.index, updatedAt, placements, tree });
      }
      if (workspaces.size || monitor.workspaces.length === 0)
        monitors.set(monitor.id, { id: monitor.id, workspaces: [...workspaces.values()] });
    }
  }
  return { version: 3, monitors: Object.fromEntries(monitors) };
}

function placementSignatures(tree) {
  const result = new Map();
  const shape = (node) =>
    node.key ? node.key : [node.layout, node.splitLayout || null, node.children.map(shape)];
  const visit = (node, path = [], group = null) => {
    if (node.key) {
      result.set(node.key, JSON.stringify([path, group]));
      return;
    }
    if (["TABBED", "STACKED"].includes(node.layout)) group = shape(node);
    for (const [index, child] of node.children.entries())
      visit(
        child,
        node.children.length > 1 || group ? [...path, [node.layout, index]] : path,
        group
      );
  };
  if (tree) visit(tree);
  return result;
}

// Keep slots for unopened apps. A move replaces the old slot within this
// monitor/workspace; histories in other locations remain independent.
function mergeMissing(previous, current, liveKeys) {
  if (!previous) return current;
  if (previous.key) {
    if (!liveKeys.has(previous.key)) return current || clone(previous);
    return current;
  }
  if (!current) {
    const children = previous.children
      .map((child) => mergeMissing(child, null, liveKeys))
      .filter(Boolean);
    return children.length ? { ...previous, children } : null;
  }
  if (!layoutKeys(current).length) return mergeMissing(previous, null, liveKeys);
  if (current.key) current = { layout: previous.layout, children: [current] };
  const children = [...current.children];
  for (const [oldIndex, oldChild] of previous.children.entries()) {
    const oldKeys = new Set(layoutKeys(oldChild));
    const index = children.findIndex((child) => layoutKeys(child).some((key) => oldKeys.has(key)));
    if (index >= 0 && layoutKeys(children[index]).every((key) => oldKeys.has(key)))
      children[index] = mergeMissing(oldChild, children[index], liveKeys);
    else {
      const missing = mergeMissing(oldChild, null, liveKeys);
      if (missing) {
        // Keep an unopened branch before its next surviving saved sibling.
        // Appending it would reverse the columns when the right group opens first.
        const followingKeys = new Set(previous.children.slice(oldIndex + 1).flatMap(layoutKeys));
        const following = children.findIndex((child) =>
          layoutKeys(child).some((key) => followingKeys.has(key))
        );
        children.splice(following < 0 ? children.length : following, 0, missing);
      }
    }
  }
  return { ...current, children };
}

export function mergeProfile(previous, current, now = Date.now()) {
  const timestamp = nextTimestamp(latestTimestamp(previous), now);
  const monitors = current.monitors.map((monitor) => {
    const old = previous?.monitors.find((item) => item.id === monitor.id);
    const workspaces = monitor.workspaces.map((ws) => {
      const prior = old?.workspaces.find((item) => item.index === ws.index);
      let tree = cleanLayout(mergeMissing(prior?.tree, ws.tree, new Set(layoutKeys(ws.tree))));
      const before = placementSignatures(prior?.tree);
      const after = placementSignatures(tree);
      const placements = Object.fromEntries(
        [...after].map(([key, signature]) => [
          key,
          before.get(key) === signature && placementTimestamp(prior, key)
            ? placementTimestamp(prior, key)
            : timestamp,
        ])
      );
      const slots = Object.keys(placements);
      if (slots.length > MAX_SLOTS) {
        // Forget the closed apps placed longest ago
        const open = new Set(layoutKeys(ws.tree));
        const rank = (key) => (open.has(key) ? Infinity : placements[key]);
        const kept = new Set(slots.sort((a, b) => rank(b) - rank(a) || 0).slice(0, MAX_SLOTS));
        tree = cleanLayout(tree, (key) => kept.has(key));
        for (const key of slots) if (!kept.has(key)) delete placements[key];
      }
      return {
        index: ws.index,
        tree,
        placements,
        updatedAt: Math.max(0, ...Object.values(placements)),
      };
    });
    for (const ws of old?.workspaces || []) {
      if (workspaces.some((item) => item.index === ws.index)) continue;
      const tree = mergeMissing(ws.tree, null, new Set());
      if (tree) workspaces.push({ ...ws, tree: cleanLayout(tree) });
    }
    return { ...monitor, workspaces: workspaces.filter((ws) => layoutKeys(ws.tree).length) };
  });
  return { monitors };
}

// A configuration never seen before inherits surviving monitor layouts. Groups
// from missing displays move to the primary display, without changing the source.
export function migrateProfile(previous, monitors) {
  const result = { monitors: monitors.map(({ id }) => ({ id, workspaces: [] })) };
  const primary = monitors.find((monitor) => monitor.primary) || monitors[0];
  if (!primary) return result;
  for (const old of previous?.monitors || []) {
    const target =
      result.monitors.find((monitor) => monitor.id === old.id) ||
      result.monitors.find((monitor) => monitor.id === primary.id);
    for (const ws of old.workspaces) {
      let destination = target.workspaces.find((item) => item.index === ws.index);
      if (!destination) {
        destination = { index: ws.index, tree: { layout: "HSPLIT", children: [] } };
        target.workspaces.push(destination);
      }
      destination.tree.children.push(normalizeLayout(ws.tree));
    }
  }
  return result;
}

export function projectLayout(tree, windowsByKey) {
  tree = normalizeLayout(tree);
  if (tree.key) {
    const windows = windowsByKey.get(tree.key);
    if (!windows?.length) return null;
    windowsByKey.delete(tree.key);
    return { ...tree, windows };
  }
  const children = tree.children.map((child) => projectLayout(child, windowsByKey)).filter(Boolean);
  return children.length ? { ...tree, children } : null;
}

export function fitLayout(tree, width, height, minimumSize, insideGroup = false) {
  if (!tree) return null;
  tree = normalizeLayout(tree);
  if (tree.key) return tree;
  let children = tree.children;
  const horizontal = tree.layout === "HSPLIT";
  const vertical = tree.layout === "VSPLIT";
  const minSize = (node) => {
    if (node.key) return minimumSize(node);
    const sizes = node.children.map(minSize);
    return {
      width:
        node.layout === "HSPLIT"
          ? sizes.reduce((sum, s) => sum + s.width, 0)
          : Math.max(0, ...sizes.map((s) => s.width)),
      height:
        node.layout === "VSPLIT"
          ? sizes.reduce((sum, s) => sum + s.height, 0)
          : Math.max(0, ...sizes.map((s) => s.height)) +
            (node.layout === "TABBED" && countWindows(node) > 1 ? 40 : 0),
    };
  };
  const countWindows = (node) =>
    node.key
      ? node.windows?.length || 1
      : node.children.reduce((sum, child) => sum + countWindows(child), 0);
  const share = 1 / children.length;
  const fits = children.every((child) => {
    const size = minSize(child);
    return (
      size.width <= (horizontal ? width * share : width) &&
      size.height <= (vertical ? height * share : height)
    );
  });
  if ((horizontal || vertical) && !fits) {
    const leaves = (node) => (node.key ? [node] : node.children.flatMap(leaves));
    return {
      layout: "TABBED",
      collapsedSplit: true,
      children: children.flatMap(leaves).map(normalizeLayout),
    };
  }
  children = children.map((child) =>
    fitLayout(
      child,
      horizontal ? width * share : width,
      vertical ? height * share : height,
      minimumSize,
      insideGroup || tree.layout === "TABBED" || tree.layout === "STACKED"
    )
  );
  // If an inner split cannot fit, make its windows separate outer tabs rather
  // than restoring a nested tab group or leaving an overfull inner split.
  if (insideGroup && (horizontal || vertical) && children.some((child) => child.collapsedSplit)) {
    const leaves = (node) => (node.key ? [node] : node.children.flatMap(leaves));
    return { layout: "TABBED", collapsedSplit: true, children: children.flatMap(leaves) };
  }
  return normalizeLayout({ ...tree, children });
}

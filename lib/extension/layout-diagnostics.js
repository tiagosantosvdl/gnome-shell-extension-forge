import GLib from "gi://GLib";
import { Logger } from "../shared/logger.js";
import { production } from "../shared/settings.js";
import { windowIdentity } from "../shared/layout-state.js";

// Temporary docking trace. Observations only: never move windows, change the
// tree, schedule work, or write settings. Display serials and titles stay out.
export class LayoutDiagnostics {
  constructor(layouts) {
    this.layouts = layouts;
    this.displays = new Map();
    this.nodes = new WeakMap();
    this.monitorNodes = new WeakMap();
    this.nextNode = 0;
    this.sequence = 0;
    this.trace("ready", () => ({ build: "dock-v2" }));
  }

  trace(event, details = () => ({})) {
    try {
      const settings = this.layouts.wm.ext.settings;
      if (
        production ||
        !settings.get_boolean("logging-enabled") ||
        (settings.get_uint?.("log-level") ?? 5) < 5
      )
        return;
      const observed = details(this);
      if (observed === null) return;
      Logger.debug(
        `[dock-diag] ${JSON.stringify({
          sequence: ++this.sequence,
          monotonicUs: GLib.get_monotonic_time?.(),
          generation: this.layouts.generation,
          event,
          ...observed,
        })}`
      );
    } catch (_) {
      // Diagnostics must not interrupt restoration, even for an unmanaged window.
    }
  }

  display(id) {
    if (!id) return null;
    if (!this.displays.has(id)) this.displays.set(id, `display-${this.displays.size + 1}`);
    return this.displays.get(id);
  }

  node(node) {
    if (!node) return null;
    if (!this.nodes.has(node)) this.nodes.set(node, `node-${++this.nextNode}`);
    return this.nodes.get(node);
  }

  monitors(monitors = this.layouts.monitors) {
    return monitors.map(({ id, index, x, y, width, height, primary }) => ({
      display: this.display(id),
      index,
      x,
      y,
      width,
      height,
      primary,
    }));
  }

  window(window) {
    const layouts = this.layouts;
    const node = layouts.wm.tree.findNode(window);
    const parent = node && layouts.wm.tree.findAncestorMonitor(node);
    const match = parent?.nodeValue.match(/^mo(\d+)ws(\d+)$/);
    const monitor = layouts.monitors.find((item) => item.index === Number(match?.[1]));
    // A native monitor index may already describe the new configuration while
    // the old tree is being detached. Retained monitor nodes keep their identity.
    if (parent && monitor && !this.monitorNodes.has(parent))
      this.monitorNodes.set(parent, monitor.id);
    const path = [];
    for (
      let current = node?.parentNode;
      current && current !== parent;
      current = current.parentNode
    )
      path.push({ node: this.node(current), layout: current.layout, index: current.index });
    const fallback = layouts.fallbackLocations.get(window);
    return {
      window: window.get_stable_sequence?.() ?? this.node(window),
      app: windowIdentity(window),
      meta: { monitorIndex: window.get_monitor(), workspace: window.get_workspace()?.index() },
      tree: {
        display: this.display(parent && this.monitorNodes.get(parent)),
        monitorIndex: match ? Number(match[1]) : null,
        workspace: match ? Number(match[2]) : null,
        path: path.reverse(),
      },
      home: this.display(layouts.fallbackHomes.get(window)),
      fallback: fallback && { display: this.display(fallback.id), workspace: fallback.workspace },
      temporary: layouts.temporaryWindows.has(window),
      pending: layouts.pendingWindows.has(window),
      floating: node?.isFloat(),
      minimized: !!window.minimized,
    };
  }

  inventory() {
    const layouts = this.layouts;
    return {
      monitors: this.monitors(),
      workspaces: global.workspace_manager.get_n_workspaces(),
      transitioning: !!layouts.transitioning,
      restoring: !!layouts.restoring,
      dragging: !!layouts.wm.isDraggingWindow,
      frozen: !!layouts.wm._freezeRender,
      renderPending: !!layouts.wm._renderTreeSrcId,
      restorePending: !!layouts.restoreSource,
      savePending: !!layouts.saveSource,
      windows: layouts.wm.tree.nodeWindows.map((node) => this.window(node.nodeValue)),
    };
  }

  layout(saved) {
    if (!saved) return null;
    if (saved.key)
      return {
        app: saved.key,
        windows: saved.windows?.map((node) => node.nodeValue.get_stable_sequence?.()),
      };
    return {
      layout: saved.layout,
      splitLayout: saved.splitLayout,
      children: saved.children?.map((child) => this.layout(child)),
    };
  }

  history(profile = this.layouts.profile) {
    return profile?.monitors.map((monitor) => ({
      display: this.display(monitor.id),
      workspaces: monitor.workspaces.map((ws) => ({
        index: ws.index,
        tree: this.layout(ws.tree),
        placements: ws.placements,
        updatedAt: ws.updatedAt,
      })),
    }));
  }

  stable() {
    this.trace("stable", (d) => {
      const snapshot = { ...d.inventory(), history: d.history() };
      const signature = JSON.stringify(snapshot);
      // Keep the last stable tree even if Mutter moves windows before its
      // monitors-changed notification. Avoid repeating identical render traces.
      if (signature === this.signature) return null;
      this.signature = signature;
      this.lastStable = snapshot;
      return snapshot;
    });
  }
}

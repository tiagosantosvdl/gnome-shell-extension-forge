/*
 * This file is part of the Forge extension for GNOME
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

// Upstream fixes adapted for this fork; credits identify the PR submitters.
// mayconrcmello: #520.
// OddballGreg: #541.
// enklht: #516.
// mattchristenson: #553, #554, #557, #559, #567, #568, #569, #570, #571, #572, #578.
// PR links: https://github.com/forge-ext/forge/pull/<number>

// Gnome imports
import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import St from "gi://St";

// Shared state
import { Logger } from "../shared/logger.js";

// App imports
import * as Utils from "./utils.js";
import * as Window from "./window.js";
import { safeRaise, safeFocus, safeActivate } from "./mutter-safe.js";
import { resolveWindowApp } from "./tab-metadata.js";
import { normalizeRadius } from "../shared/window-corners.js";
import { TabBarLayout } from "./tab-bar-layout.js";
import { TabShapes } from "./tab-bar.js";
import { connectTabPointer } from "./tab-pointer.js";
import {
  readableText,
  rowOutline,
  selectedTabOutline,
  tabOverlap,
  tabRadius,
} from "./tab-shapes.js";

export const NODE_TYPES = Utils.createEnum([
  "ROOT",
  "MONITOR", //Output in i3
  "CON", //Container in i3
  "WINDOW",
  "WORKSPACE",
]);

export const LAYOUT_TYPES = Utils.createEnum([
  "STACKED",
  "TABBED",
  "ROOT",
  "HSPLIT",
  "VSPLIT",
  "PRESET",
]);

export const ORIENTATION_TYPES = Utils.createEnum(["NONE", "HORIZONTAL", "VERTICAL"]);

export const POSITION = Utils.createEnum(["BEFORE", "AFTER", "UNKNOWN"]);

// Smallest size (logical px, gaps excluded) a tiled window can be resized to
const MIN_WINDOW_SIZE = 50;

// Tabs and stack rows: their icon size in logical px, how much further than the selected row the
// other rows of a stack are inset (CSS px), the selected row's shadow (CSS px, resources/tabs.css)
// while the theme cannot tell it yet, a tab's own border (CSS px, resources/tabs.css), how much
// lower than the selected tab the others start (CSS px), and the name of the effect that greys
// the icons of the tabs that are not selected
const TAB_ICON_SIZE = 20;
const STACK_ROW_STEP = 3;
// ... and the radius of its corners (resources/tabs.css)
const STACK_ROW_RADIUS = 8;
const TAB_SHADOW = 7;
const TAB_BORDER = 1;
const TAB_STEP = 1;
const GREY_ICON = "forge-grey-icon";

// What a tab of a tabbed group draws of its own (it only shows its icon and title): its shape is
// drawn by its bar (TabShapes), over the theme's background and border
const TAB_PAINTS_NOTHING =
  "background: none; background-gradient-direction: none; border-width: 0; box-shadow: none; margin: 0;";

/**
 * A tab, or stack row: the Shell theme colours it through its "button" class. A stack row is
 * shaped by resources/tabs.css; a tab's shape is drawn by its bar (TabShapes), which redraws
 * when the pointer comes or goes. Its icon is its first child, its title its second.
 */
function createTab(label) {
  const tab = new St.BoxLayout({
    style_class: "button forge-tab",
    x_expand: true,
    reactive: true,
    track_hover: true,
  });
  const iconBin = new St.Button({ style_class: "forge-tab-icon" });
  const titleButton = new St.Button({ style_class: "forge-tab-label", x_expand: true, label });
  tab.add_child(iconBin);
  tab.add_child(titleButton);
  tab.connect("notify::hover", () => tab.get_parent()?._forgeShapes?.repaint());
  // (its bar no longer draws it; set while it can still be read)
  tab.connect("destroy", () => (tab._forgeDestroyed = true));
  return { tab, iconBin, titleButton };
}

/** A Clutter or Cogl colour (8-bit channels) as CSS, or null. */
function cssColor(color) {
  const channels = [color?.red, color?.green, color?.blue, color?.alpha];
  if (!channels.every(Number.isFinite)) return null;
  const [red, green, blue, alpha] = channels;
  return `rgba(${red}, ${green}, ${blue}, ${Math.round((alpha / 255) * 1000) / 1000})`;
}

const round2 = (value) => Math.round(value * 100) / 100;

/** (every render brings the tabs up to date: only a new text is laid out again) */
function setLabel(button, label) {
  if (button && button.label !== label) button.label = label;
}

function setStyleClass(actor, name, on) {
  if (on) actor.add_style_class_name(name);
  else actor.remove_style_class_name(name);
}

/**
 * The Node data representation of the following elements in the user's display:
 *
 * Monitor,
 * Window,
 * Container (generic),
 * Workspace
 *
 */
export class Node extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  constructor(type, data) {
    super();
    // TODO - move to GObject property definitions?
    this._type = type; // see NODE_TYPES
    // _data: Meta.Window, unique id strings (Monitor,
    // Workspace or St.Bin - a representation of Container)
    this._data = data;
    this._parent = null;
    this._nodes = []; // Child elements of this node
    this.mode = Window.WINDOW_MODES.DEFAULT;
    this.percent = 0.0;
    this._rect = null;
    this.tab = null;
    this.decoration = null;
    this.app = null;
    this.pointer = null;

    if (this.isWindow()) {
      // When destroy() is called on Meta.Window, it might not be
      // available so we store it immediately
      this._initMetaWindow();
      this._actor = this._data.get_compositor_private();
      this._createWindowTab();
    }

    if (this.isCon()) {
      this._createDecoration();
    }
  }

  get windowActor() {
    return this._actor;
  }

  get actor() {
    switch (this.nodeType) {
      case NODE_TYPES.WINDOW:
        // A Meta.Window was assigned during creation
        // But obtain the Clutter.Actor
        return this._actor;
      case NODE_TYPES.CON:
      case NODE_TYPES.ROOT:
        // A St.Bin was assigned during creation
        return this.nodeValue;
      case NODE_TYPES.MONITOR:
      case NODE_TYPES.WORKSPACE:
        // A separate St.Bin was assigned on another attribute during creation
        return this.actorBin;
      default:
        return null;
    }
  }

  set rect(rect) {
    this._rect = rect;
    switch (this.nodeType) {
      case NODE_TYPES.WINDOW:
        break;
      case NODE_TYPES.CON:
      case NODE_TYPES.MONITOR:
      case NODE_TYPES.ROOT:
      case NODE_TYPES.WORKSPACE:
        // OddballGreg, upstream PR #541: https://github.com/forge-ext/forge/pull/541
        if (this.actor && rect) {
          this.actor.set_size(rect.width, rect.height);
          this.actor.set_position(rect.x, rect.y);
        }
        break;
    }
  }

  get rect() {
    return this._rect;
  }

  get childNodes() {
    return this._nodes;
  }

  set childNodes(nodes) {
    this._nodes = nodes;
  }

  get firstChild() {
    if (this._nodes && this._nodes.length >= 1) {
      return this._nodes[0];
    }
    return null;
  }

  get level() {
    let _level = 0;
    let refNode = this.parentNode;
    while (refNode) {
      _level += 1;
      refNode = refNode.parentNode;
    }

    return _level;
  }

  /**
   * Find the index of this relative to the siblings
   */
  get index() {
    if (this.parentNode) {
      let childNodes = this.parentNode.childNodes;
      for (let i = 0; i < childNodes.length; i++) {
        if (childNodes[i] === this) {
          return i;
        }
      }
    }
    return null;
  }

  get lastChild() {
    if (this._nodes && this._nodes.length >= 1) {
      return this._nodes[this._nodes.length - 1];
    }
    return null;
  }

  get nextSibling() {
    if (this.parentNode) {
      if (this.parentNode.lastChild !== this) {
        return this.parentNode.childNodes[this.index + 1];
      }
    }
    return null;
  }

  get nodeType() {
    return this._type;
  }

  get nodeValue() {
    return this._data;
  }

  get parentNode() {
    return this._parent;
  }

  set parentNode(node) {
    this._parent = node;
  }

  get previousSibling() {
    if (this.parentNode) {
      if (this.parentNode.firstChild !== this) {
        return this.parentNode.childNodes[this.index - 1];
      }
    }
    return null;
  }

  appendChild(node) {
    if (!node) return null;
    this.closedGroupLayout = null;
    if (node.parentNode) node.parentNode.removeChild(node);
    this.childNodes.push(node);
    node.parentNode = this;
    return node;
  }

  /**
   * Checks if node is a descendant of this,
   * or a descendant of its childNodes, etc
   */
  contains(node) {
    if (!node) return false;
    let searchNode = this.getNodeByValue(node.nodeValue);
    return searchNode ? true : false;
  }

  getNodeByLayout(layout) {
    let results = this._search(layout, "LAYOUT");
    return results;
  }

  getNodeByMode(mode) {
    let results = this._search(mode, "MODE");
    return results;
  }

  getNodeByValue(value) {
    let results = this._search(value, "VALUE");
    return results && results.length >= 1 ? results[0] : null;
  }

  getNodeByType(type) {
    let results = this._search(type, "TYPE");
    return results;
  }

  /**
   * @param childNode - is a child of this
   */
  insertBefore(newNode, childNode) {
    if (!newNode) return null;
    if (newNode === childNode) return null;
    if (!childNode) {
      this.appendChild(newNode);
      return newNode;
    }
    if (childNode.parentNode !== this) return null;
    this.closedGroupLayout = null;
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    let index = childNode.index;

    if (childNode.index === 0) {
      this.childNodes.unshift(newNode);
    } else if (childNode.index > 0) {
      this.childNodes.splice(index, 0, newNode);
    }
    newNode.parentNode = this;

    return newNode;
  }

  isLayout(name) {
    let layout = this.layout;
    if (!layout) return false;

    return name === layout;
  }

  isHSplit() {
    return this.isLayout(LAYOUT_TYPES.HSPLIT);
  }

  isVSplit() {
    return this.isLayout(LAYOUT_TYPES.VSPLIT);
  }

  isStacked() {
    return this.isLayout(LAYOUT_TYPES.STACKED);
  }

  isTabbed() {
    return this.isLayout(LAYOUT_TYPES.TABBED);
  }

  groupAncestor() {
    for (let parent = this.parentNode; parent; parent = parent.parentNode)
      if (parent.isTabbed() || parent.isStacked()) return parent;
    return null;
  }

  groupWindowCount() {
    return this.getNodeByType(NODE_TYPES.WINDOW).filter(
      (node) => (node.isTile() || node.isGrabTile()) && node.isNodeValid()
    ).length;
  }

  isType(name) {
    const type = this.nodeType;
    if (!type) return false;

    return name === type;
  }

  isWindow() {
    return this.isType(NODE_TYPES.WINDOW);
  }

  isCon() {
    return this.isType(NODE_TYPES.CON);
  }

  isMonitor() {
    return this.isType(NODE_TYPES.MONITOR);
  }

  isWorkspace() {
    return this.isType(NODE_TYPES.WORKSPACE);
  }

  isRoot() {
    return this.isType(NODE_TYPES.ROOT);
  }

  isMode(name) {
    const mode = this.mode;
    if (!name) return false;

    return name === mode;
  }

  isFloat() {
    return this.isMode(Window.WINDOW_MODES.FLOAT);
  }

  isTile() {
    return this.isMode(Window.WINDOW_MODES.TILE);
  }

  isGrabTile() {
    return this.isMode(Window.WINDOW_MODES.GRAB_TILE);
  }

  removeChild(node) {
    let refNode;
    if (this.contains(node)) {
      // Since contains() tries to find node on all descendants,
      // detach only from the immediate parent
      let parentNode = node.parentNode;
      // enklht, upstream PR #516: https://github.com/forge-ext/forge/pull/516
      refNode = parentNode.childNodes[node.index];

      parentNode.childNodes.splice(node.index, 1);
      refNode.parentNode = null;
    }
    if (!refNode) {
      throw `NodeNotFound ${node}`;
    }
    return refNode;
  }

  /**
   * Backend for getNodeBy[attribute]. It is similar to DOM.getElementBy functions
   */
  _search(term, criteria) {
    let results = [];
    let searchFn = (candidate) => {
      if (criteria) {
        switch (criteria) {
          case "VALUE":
            if (candidate.nodeValue === term) {
              results.push(candidate);
            }
            break;
          case "TYPE":
            if (candidate.nodeType === term) {
              results.push(candidate);
            }
            break;
          case "MODE":
            if (candidate.mode === term) {
              results.push(candidate);
            }
            break;
          case "LAYOUT":
            if (candidate.layout && candidate.layout === term) {
              results.push(candidate);
            }
        }
      } else {
        if (candidate === term) {
          results.push(candidate);
        }
      }
    };

    this._walk(searchFn, this._traverseBreadthFirst);
    return results;
  }

  // start walking from root and all child nodes
  _traverseBreadthFirst(callback) {
    let queue = new Queue();
    queue.enqueue(this);

    let currentNode = queue.dequeue();

    while (currentNode) {
      for (let i = 0, length = currentNode.childNodes.length; i < length; i++) {
        queue.enqueue(currentNode.childNodes[i]);
      }

      callback(currentNode);
      currentNode = queue.dequeue();
    }
  }

  // start walking from bottom to root
  _traverseDepthFirst(callback) {
    let recurse = (currentNode) => {
      for (let i = 0, length = currentNode.childNodes.length; i < length; i++) {
        recurse(currentNode.childNodes[i]);
      }

      callback(currentNode);
    };
    recurse(this);
  }

  _walk(callback, traversal) {
    traversal.call(this, callback);
  }

  _initMetaWindow() {
    if (this.isWindow()) {
      this.app = resolveWindowApp(this.nodeValue);
    }
  }

  _createWindowTab() {
    if (this.tab || !this.isWindow()) return;
    const metaWin = this.nodeValue;
    const { tab, iconBin, titleButton } = createTab(`${this._getTitle()}`);
    this._tabIconSize = TAB_ICON_SIZE * Utils.dpi();
    this._tabIconApp = this.app;
    iconBin.child = this.createTabIcon(this._tabIconSize);
    // Selecting a tab focuses its window; the tabs follow focus (Tree.syncTabs)
    const activate = () => safeActivate(metaWin, global.display.get_current_time());
    iconBin.connect("clicked", activate);
    titleButton.connect("clicked", activate);
    // Dragging it moves the window, and a right click opens its window menu (tab-pointer.js)
    connectTabPointer(tab, { window: () => metaWin, draggable: true });
    this.tab = tab;
  }

  /**
   * The tab (or stack title row) of a container that is a member of a tabbed or stacked group,
   * e.g. a split among tabs. Tree._placeDecoration() sets its title and icon (from the window
   * last used in it); a click goes back to that window, and a right click opens that window's
   * menu (`window()` gives it). It is not dragged: Mutter moves one window, not the split.
   */
  _createConTab(onClick, window) {
    if (this.tab || !this.isCon()) return;
    const { tab, iconBin, titleButton } = createTab("");
    iconBin.connect("clicked", onClick);
    titleButton.connect("clicked", onClick);
    connectTabPointer(tab, { window });
    this.tab = tab;
  }

  _createDecoration() {
    if (this.decoration) return;
    // (tabs sized by their titles, within TAB_WIDTH_RATIO)
    let decoration = new St.BoxLayout({ layout_manager: new TabBarLayout() });
    decoration.type = "forge-deco";
    decoration.parentNode = this;
    let globalWinGrp = global.window_group;
    decoration.style_class = "forge-tab-bar";

    if (!globalWinGrp.contains(decoration)) {
      globalWinGrp.add_child(decoration);
    }
    // the tabs' shapes, drawn below their icons and titles
    decoration._forgeShapes = new TabShapes(decoration);

    decoration.hide();
    this.decoration = decoration;
  }

  _getTitle() {
    if (this.isWindow()) {
      return this.nodeValue.title || this.app?.get_name() || "";
    }
    return null;
  }

  // Check if the underlying window actor is still alive. GJS throws
  // on property access of finalized GObjects rather than segfaulting,
  // so a cheap get_name() call is enough to detect dead actors.
  isNodeValid() {
    if (!this.isWindow()) return true;
    try {
      let actor = this._actor;
      if (!actor) return false;
      actor.get_name();
      return true;
    } catch (e) {
      return false;
    }
  }

  createTabIcon(size) {
    return this.app
      ? this.app.create_icon_texture(size)
      : new St.Icon({ icon_name: "application-x-executable", icon_size: size });
  }

  refreshWindowTab(forceIcon = false) {
    if (!this.isWindow() || !this.isNodeValid()) return;
    this._createWindowTab();
    setLabel(this.tab.get_child_at_index(1), this._getTitle());
    const icon = this.tab.get_child_at_index(0);
    const size = TAB_ICON_SIZE * Utils.dpi();
    if (icon && (forceIcon || this._tabIconApp !== this.app || this._tabIconSize !== size)) {
      this._tabIconApp = this.app;
      this._tabIconSize = size;
      icon.child = this.createTabIcon(size);
    }
  }

  render() {
    this.refreshWindowTab();
  }

  set float(value) {
    if (this.isWindow()) {
      let metaWindow = this.nodeValue;
      let floatAlwaysOnTop = this.settings.get_boolean("float-always-on-top-enabled");
      if (value) {
        this.mode = Window.WINDOW_MODES.FLOAT;
        if (!metaWindow.is_above()) {
          floatAlwaysOnTop && metaWindow.make_above();
        }
      } else {
        this.mode = Window.WINDOW_MODES.TILE;
        if (metaWindow.is_above()) {
          metaWindow.unmake_above();
        }
      }
    }
  }

  set tile(value) {
    this.float = !value;
  }

  resetLayoutSingleChild() {
    let tabbedOrStacked = this.isTabbed() || this.isStacked();
    if (tabbedOrStacked && this.groupWindowCount() <= 1) {
      this.restoreSplitLayout(LAYOUT_TYPES.HSPLIT);
    }
  }

  get layout() {
    return this._layout;
  }

  /**
   * A split container that becomes a tabbed or stacked group remembers its split direction
   * (`splitLayout`), wherever that happens, so that leaving the group can restore it.
   */
  set layout(value) {
    this.closedGroupLayout = null;
    const split = this._layout === LAYOUT_TYPES.HSPLIT || this._layout === LAYOUT_TYPES.VSPLIT;
    if (split && (value === LAYOUT_TYPES.TABBED || value === LAYOUT_TYPES.STACKED)) {
      this.splitLayout = this._layout;
    }
    this._layout = value;
  }

  /**
   * Make this container a tabbed or stacked group; `remember = false` for a container just
   * created for the group, whose split direction means nothing yet.
   */
  setGroupLayout(layout, remember = true) {
    this.layout = layout;
    if (!remember) this.splitLayout = null;
  }

  /** Leave a tabbed or stacked group: back to the split direction it had, else `fallback`. */
  restoreSplitLayout(fallback) {
    this.layout = this.splitLayout ?? fallback;
  }

  singleOrNoChild() {
    return this.childNodes.length <= 1;
  }
}

/**
 * An implementation of Queue using arrays
 */
export class Queue extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  constructor() {
    super();
    this._elements = [];
  }

  get length() {
    return this._elements.length;
  }

  enqueue(item) {
    this._elements.push(item);
  }

  dequeue() {
    return this._elements.shift();
  }
}

export class Tree extends Node {
  static {
    GObject.registerClass(this);
  }

  /** @param {Window.WindowManager} extWm */
  constructor(extWm) {
    let rootBin = new St.Bin();
    super(NODE_TYPES.ROOT, rootBin);
    this._extWm = extWm;
    this.defaultStackHeight = 35;
    this.settings = this.extWm.ext.settings;
    this.layout = LAYOUT_TYPES.ROOT;
    if (!global.window_group.contains(rootBin)) global.window_group.add_child(rootBin);

    this._initWorkspaces();
  }

  /** @type {Window.WindowManager} */
  get extWm() {
    return this._extWm;
  }

  /**
   * Handles new and existing workspaces in the tree
   */
  _initWorkspaces() {
    let wsManager = global.display.get_workspace_manager();
    let workspaces = wsManager.get_n_workspaces();
    for (let i = 0; i < workspaces; i++) {
      this.addWorkspace(i);
    }
  }

  // TODO move to monitor.js
  addMonitor(wsIndex) {
    let monitors = global.display.get_n_monitors();
    for (let mi = 0; mi < monitors; mi++) {
      let monitorWsNode = this.createNode(
        `ws${wsIndex}`,
        NODE_TYPES.MONITOR,
        `mo${mi}ws${wsIndex}`
      );
      monitorWsNode.layout = this.extWm.determineSplitLayout();
      monitorWsNode.actorBin = new St.Bin();
      if (!global.window_group.contains(monitorWsNode.actorBin))
        global.window_group.add_child(monitorWsNode.actorBin);
    }
  }

  // TODO move to workspace.js
  addWorkspace(wsIndex) {
    let wsManager = global.display.get_workspace_manager();
    let workspaceNodeValue = `ws${wsIndex}`;

    let existingWsNode = this.findNode(workspaceNodeValue);
    if (existingWsNode) {
      return false;
    }

    let newWsNode = this.createNode(this.nodeValue, NODE_TYPES.WORKSPACE, workspaceNodeValue);

    let workspace = wsManager.get_workspace_by_index(wsIndex);
    newWsNode.layout = LAYOUT_TYPES.HSPLIT;
    newWsNode.actorBin = new St.Bin({ style_class: "workspace-actor-bg" });

    if (!global.window_group.contains(newWsNode.actorBin))
      global.window_group.add_child(newWsNode.actorBin);

    this.extWm.bindWorkspaceSignals(workspace);
    this.addMonitor(wsIndex);

    return true;
  }

  // TODO move to workspace.js
  removeWorkspace(wsIndex) {
    let workspaceNodeData = `ws${wsIndex}`;
    let existingWsNode = this.findNode(workspaceNodeData);
    if (!existingWsNode) {
      return false;
    }

    this.removeChild(existingWsNode);
    this._releaseWorkspace(existingWsNode);

    this._renumberWorkspaces(wsIndex + 1);
    return true;
  }

  /** Take every workspace out of the tree, with the actors Forge made for it. */
  empty() {
    for (const workspace of this.childNodes.splice(0)) this._releaseWorkspace(workspace);
    this.attachNode = null;
    Utils._disableDecorations(); // (a bar whose container is no longer in the tree)
  }

  /** `workspace` has left the tree: destroy its actor, its monitors', the bars and the tabs. */
  _releaseWorkspace(workspace) {
    for (const node of [workspace, ...workspace.getNodeByType(NODE_TYPES.MONITOR)]) {
      node.actorBin?.destroy();
      node.actorBin = null;
    }
    this._forgetRemoved(workspace);
  }

  // mattchristenson, upstream PR #572: https://github.com/forge-ext/forge/pull/572
  // Also addresses the workspace renumbering reported by enklht in PR #516.
  _renumberWorkspaces(fromIndex) {
    const indexOf = (node) => Number(node.nodeValue.slice(2));
    this.nodeWorkpaces
      .filter((ws) => indexOf(ws) >= fromIndex)
      .sort((a, b) => indexOf(a) - indexOf(b))
      .forEach((ws) => {
        const index = indexOf(ws) - 1;
        ws._data = `ws${index}`;
        ws.getNodeByType(NODE_TYPES.MONITOR).forEach((monitor) => {
          monitor._data = monitor.nodeValue.replace(/ws\d+$/, `ws${index}`);
        });
      });
  }

  get nodeWorkpaces() {
    let nodeWorkspaces = this.getNodeByType(NODE_TYPES.WORKSPACE);
    return nodeWorkspaces;
  }

  get nodeWindows() {
    let nodeWindows = this.getNodeByType(NODE_TYPES.WINDOW);
    return nodeWindows;
  }

  /**
   * Creates a new Node and attaches it to a parent toData.
   * Parent can be MONITOR or CON types only.
   */
  createNode(parentObj, type, value, mode = Window.WINDOW_MODES.TILE) {
    let parentNode = this.findNode(parentObj);
    let child;

    if (parentNode) {
      child = new Node(type, value);
      child.settings = this.settings;

      if (child.isWindow()) child.mode = mode;

      // Append after a window
      if (parentNode.isWindow()) {
        const grandParentNode = parentNode.parentNode;
        grandParentNode.insertBefore(child, parentNode.nextSibling);
        Logger.debug(
          `Parent is a window, attaching to this window's parent ${grandParentNode.nodeType}`
        );
      } else {
        // Append as the last item of the container
        parentNode.appendChild(child);
      }
    }
    return child;
  }

  /**
   * Finds any Node in the tree using data
   * Data types can be in the form of Meta.Window or unique id strings
   * for Workspace, Monitor and Container
   *
   * Workspace id strings takes the form `ws{n}`.
   * Monitor id strings takes the form `mo{m}ws{n}`
   * Container id strings takes the form `mo{m}ws{n}c{x}`
   *
   */
  findNode(data) {
    let searchNode = this.getNodeByValue(data);
    return searchNode;
  }

  /**
   * Find the NodeWindow using the Meta.WindowActor
   */
  findNodeByActor(windowActor) {
    let searchNode;
    let criteriaMatchFn = (node) => {
      if (node.isWindow() && node.actor === windowActor) {
        searchNode = node;
      }
    };

    this._walk(criteriaMatchFn, this._traverseDepthFirst);

    return searchNode;
  }

  /**
   * Focuses on the next node, if metaWindow and tiled, raise it
   */
  /**
   * The window to focus when focus enters container `con` from outside it (from the `previous`
   * side): a tabbed or stacked group's last-used window; otherwise, as before, a stack's last
   * window, or the first or last tiled window.
   */
  _entryWindow(con, previous) {
    const isGroup = (n) => n.isTabbed() || n.isStacked();
    let pick = isGroup(con) ? this._lastUsedIn(con) : null;
    if (!pick) {
      const tiled = con.getNodeByType(NODE_TYPES.WINDOW).filter((w) => w.isTile());
      if (con.isStacked()) pick = tiled[tiled.length - 1] ?? con.lastChild;
      else pick = previous ? tiled[tiled.length - 1] : tiled[0];
    }
    // A window inside a group further down (e.g. a split holding tabs): that group's last-used one
    let outer = null;
    for (let p = pick?.parentNode; p && p !== con; p = p.parentNode) if (isGroup(p)) outer = p;
    return (outer && this._lastUsedIn(outer)) ?? pick;
  }

  /**
   * The window last focused in a tabbed or stacked group, if it is still a visible tile anywhere
   * inside it (null once it was closed, moved out, minimized or floated).
   */
  _lastUsedIn(group) {
    const last = group.lastTabFocus;
    const node = last ? group.getNodeByValue(last) : null;
    return node && node.isWindow() && node.isTile() && !last.minimized ? node : null;
  }

  focus(node, direction) {
    if (!node) return null;
    let next = this.next(node, direction);

    if (!next) return null;

    let type = next.nodeType;
    let position = Utils.positionFromDirection(direction);
    const previous = position === POSITION.BEFORE;

    switch (type) {
      case NODE_TYPES.WINDOW:
        break;
      case NODE_TYPES.CON:
        next = this._entryWindow(next, previous);
        break;
      case NODE_TYPES.MONITOR:
        if (next.layout === LAYOUT_TYPES.STACKED) {
          next = next.lastChild;
        } else {
          if (previous) {
            next = next.lastChild;
          } else {
            next = next.firstChild;
          }
        }

        if (next && next.nodeType === NODE_TYPES.CON) {
          next = this._entryWindow(next, previous);
        }
        break;
    }

    if (!next) return null;

    let metaWindow = next.nodeValue;
    if (!metaWindow) return null;
    const previousMetaWindow = this.extWm.focusMetaWindow;
    if (metaWindow.minimized) {
      next = this.focus(next, direction);
    } else {
      const t = global.display.get_current_time();
      if (!safeRaise(metaWindow)) return null;
      safeFocus(metaWindow, t);
      safeActivate(metaWindow, t);

      const monitorArea = metaWindow.get_work_area_current_monitor();
      const ptr = this.extWm.getPointer();
      const pointerInside = Utils.rectContainsPoint(monitorArea, [ptr[0], ptr[1]]);
      const monitorChanged =
        !!previousMetaWindow &&
        previousMetaWindow.get_monitor &&
        previousMetaWindow.get_monitor() !== metaWindow.get_monitor();

      if (this.settings.get_boolean("move-pointer-focus-enabled")) {
        this.extWm.movePointerWith(next);
      } else if (!pointerInside) {
        this.extWm.movePointerWith(next, { force: monitorChanged });
      }
    }
    return next;
  }

  /**
   * Obtains the non-floating, non-minimized list of nodes
   * Useful for calculating the rect areas
   */
  getTiledChildren(items) {
    let filterFn = (node) => {
      if (node.isWindow()) {
        let floating = node.isFloat();
        let grabTiling = node.isGrabTile();
        // A Node[Window]._data is a Meta.Window
        if (!node.nodeValue.minimized && !(floating || grabTiling)) {
          return true;
        }
      }
      // handle split containers
      if (node.isCon()) {
        return this.getTiledChildren(node.childNodes).length > 0;
      }
      return false;
    };

    return items ? items.filter(filterFn) : [];
  }

  /**
   * Move a given node into a direction
   *
   * TODO, handle minimized or floating windows
   *
   */
  move(node, direction) {
    if (!node) return false;
    let next = this.next(node, direction);
    let position = Utils.positionFromDirection(direction);
    // The workspace node of the window's own monitor (not the monitor under the pointer)
    const currMonWsNode = this.findAncestorMonitor(node) ?? this.extWm.currentMonWsNode;

    if (!next || next === -1) {
      // Nothing in that direction on any monitor
      return next === -1 && this._moveOutToWorkspace(node, position, currMonWsNode);
    }

    let parentNode = node.parentNode;
    let parentTarget;

    switch (next.nodeType) {
      case NODE_TYPES.WINDOW:
        // If same parent, swap
        if (next === node.previousSibling || next === node.nextSibling) {
          this.swapPairs(node, next);
          if (this.settings.get_boolean("move-pointer-focus-enabled")) {
            this.extWm.movePointerWith(node);
          }
          // do not reset percent when swapped
          return true;
        } else {
          parentTarget = next.parentNode;
          if (parentTarget) {
            if (position === POSITION.AFTER) {
              parentTarget.insertBefore(node, next);
            } else {
              parentTarget.insertBefore(node, next.nextSibling);
            }
          }
        }
        break;
      case NODE_TYPES.CON:
        parentTarget = next;

        if (next.isStacked()) {
          next.appendChild(node);
        } else {
          if (position === POSITION.AFTER) {
            next.insertBefore(node, next.firstChild);
          } else {
            next.appendChild(node);
          }
        }
        break;
      case NODE_TYPES.MONITOR: {
        // A window at the workspace level goes to the monitor in that direction; one in a
        // container first moves out of it, onto its own monitor's workspace level
        if (parentNode !== currMonWsNode || next === currMonWsNode) {
          return this._moveOutToWorkspace(node, position, currMonWsNode);
        }
        parentTarget = next;
        const targetMonRect = this.extWm.rectForMonitor(node, Utils.monitorIndex(next.nodeValue));
        if (!targetMonRect) return false;
        if (position === POSITION.AFTER) {
          next.insertBefore(node, next.firstChild);
        } else {
          next.appendChild(node);
        }
        this.extWm.move(node.nodeValue, targetMonRect);
        this.extWm.movePointerWith(node);
        break;
      }
      default:
        break;
    }
    this._resetSharesAfterMove(parentNode, parentTarget);
    return true;
  }

  /**
   * Take a node out of its container to the start (up/left) or the end (down/right) of its
   * workspace. A node already at the workspace level stays where it is. Returns whether it moved.
   */
  _moveOutToWorkspace(node, position, currMonWsNode) {
    const parentNode = node.parentNode;
    if (!currMonWsNode || parentNode === currMonWsNode) return false;
    if (position === POSITION.AFTER) {
      currMonWsNode.appendChild(node);
    } else {
      currMonWsNode.insertBefore(node, currMonWsNode.firstChild);
    }
    this._resetSharesAfterMove(parentNode, currMonWsNode);
    return true;
  }

  /**
   * After a node moved from one container to another: both go back to equal shares, so that
   * neither keeps a share of a node it no longer has (or lacks one for its new node). Containers
   * left empty are removed later, so their shares in their parents are reset too.
   */
  _resetSharesAfterMove(from, to) {
    if (from) from.closedGroupLayout = null;
    this.resetSiblingPercent(from);
    this.resetSiblingPercent(to);
    for (
      let empty = from;
      empty?.isCon() && empty.childNodes.length === 0;
      empty = empty.parentNode
    ) {
      this.resetSiblingPercent(empty.parentNode);
    }
    from?.resetLayoutSingleChild();
  }

  /**
   * Give the next sibling/parent/descendant on the tree based
   * on a given Meta.MotionDirection
   *
   * @param {Node} node
   * @param {Meta.MotionDirection} direction
   *
   * Credits: borrowed logic from tree.c of i3
   */
  next(node, direction) {
    if (!node) return null;
    let orientation = Utils.orientationFromDirection(direction);
    let position = Utils.positionFromDirection(direction);
    let previous = position === POSITION.BEFORE;

    const type = node.nodeType;

    switch (type) {
      case NODE_TYPES.ROOT:
        // Root is the top of the tree
        if (node.childNodes.length > 1) {
          if (previous) {
            return node.firstChild;
          } else {
            return node.lastChild;
          }
        } else {
          return node.firstChild;
        }
      case NODE_TYPES.WORKSPACE:
        // Let gnome-shell handle this?
        break;
      case NODE_TYPES.MONITOR: {
        // Find the next monitor
        const nodeWindow = this.findFirstNodeWindowFrom(node);
        return this.nextMonitor(nodeWindow, position, orientation);
      }
    }

    while (node.nodeType !== NODE_TYPES.WORKSPACE) {
      if (node.nodeType === NODE_TYPES.MONITOR) {
        return this.next(node, direction);
      }
      const parentNode = node.parentNode;
      const parentOrientation = Utils.orientationFromLayout(parentNode.layout);

      if (parentNode.childNodes.length > 1 && orientation === parentOrientation) {
        const next = previous ? node.previousSibling : node.nextSibling;
        if (next) {
          return next;
        }
      }
      node = node.parentNode;
    }
  }

  nextMonitor(nodeWindow, position, orientation) {
    if (!nodeWindow) return null;
    // Use the built in logic to determine adjacent monitors
    let monitorDirection = Utils.directionFrom(position, orientation);
    let targetMonitor = global.display.get_monitor_neighbor_index(
      nodeWindow.nodeValue.get_monitor(),
      monitorDirection
    );
    if (targetMonitor < 0) return targetMonitor;
    let monWs = `mo${targetMonitor}ws${nodeWindow.nodeValue.get_workspace().index()}`;
    return this.findNode(monWs);
  }

  findAncestorMonitor(node) {
    return this.findAncestor(node, NODE_TYPES.MONITOR);
  }

  findAncestor(node, ancestorType) {
    let ancestorNode;

    while (node && ancestorType && !node.isRoot()) {
      if (node.isType(ancestorType)) {
        ancestorNode = node;
        break;
      } else {
        node = node.parentNode;
      }
    }

    return ancestorNode;
  }

  nextVisible(node, direction) {
    if (!node) return null;
    let next = this.next(node, direction);
    if (next && next.nodeType === NODE_TYPES.WINDOW && next.nodeValue && next.nodeValue.minimized) {
      next = this.nextVisible(next, direction);
    }
    return next;
  }

  /**
   * Credits: i3-like split
   */
  split(node, orientation, forceSplit = false) {
    if (!node) return;
    let type = node.nodeType;

    if (type === NODE_TYPES.WINDOW && node.mode === Window.WINDOW_MODES.FLOAT) {
      return;
    }

    if (!(type === NODE_TYPES.MONITOR || type === NODE_TYPES.CON || type === NODE_TYPES.WINDOW)) {
      return;
    }

    let parentNode = node.parentNode;
    let numChildren = parentNode.childNodes.length;

    // toggle the split
    if (
      !forceSplit &&
      numChildren === 1 &&
      (parentNode.layout === LAYOUT_TYPES.HSPLIT || parentNode.layout === LAYOUT_TYPES.VSPLIT)
    ) {
      parentNode.layout =
        orientation === ORIENTATION_TYPES.HORIZONTAL ? LAYOUT_TYPES.HSPLIT : LAYOUT_TYPES.VSPLIT;
      this.attachNode = parentNode;
      return;
    }

    // Wrap the existing node, including a split/group subtree, without creating
    // a second window node or dropping the container's existing children.
    let container = new St.Bin();
    let newConNode = new Node(NODE_TYPES.CON, container);
    newConNode.settings = this.settings;

    // Take the direction of the parent
    newConNode.layout =
      orientation === ORIENTATION_TYPES.HORIZONTAL ? LAYOUT_TYPES.HSPLIT : LAYOUT_TYPES.VSPLIT;
    newConNode.rect = node.rect;
    newConNode.percent = node.percent;
    parentNode.insertBefore(newConNode, node);
    newConNode.appendChild(node);
    this.attachNode = newConNode;
  }

  swap(node, direction) {
    let nextSwapNode = this.next(node, direction);
    if (!nextSwapNode) {
      return;
    }
    let nodeSwapType = nextSwapNode.nodeType;

    switch (nodeSwapType) {
      case NODE_TYPES.WINDOW:
        break;
      case NODE_TYPES.CON:
      case NODE_TYPES.MONITOR: {
        let childWindowNodes = nextSwapNode
          .getNodeByMode(Window.WINDOW_MODES.TILE)
          .filter((t) => t.nodeType === NODE_TYPES.WINDOW);
        if (nextSwapNode.layout === LAYOUT_TYPES.STACKED) {
          nextSwapNode = childWindowNodes[childWindowNodes.length - 1];
        } else {
          nextSwapNode = childWindowNodes[0];
        }
        break;
      }
    }

    let isNextNodeWin =
      nextSwapNode && nextSwapNode.nodeValue && nextSwapNode.nodeType === NODE_TYPES.WINDOW;
    if (isNextNodeWin) {
      if (!this.extWm.sameParentMonitor(node, nextSwapNode)) {
        // TODO, there is a freeze bug if there are not in same monitor.
        return;
      }
      this.swapPairs(node, nextSwapNode);
    }
    return nextSwapNode;
  }

  swapPairs(fromNode, toNode, focus = true) {
    if (!(this._swappable(fromNode) && this._swappable(toNode))) return;
    // Swap the items in the array
    let parentForFrom = fromNode ? fromNode.parentNode : undefined;
    let parentForTo = toNode.parentNode;
    if (parentForTo && parentForFrom) {
      let nextIndex = toNode.index;
      let focusIndex = fromNode.index;

      // A window dropped on another trades places with it: it alone is the dragged one, which the
      // end of the grab turns into a tile again
      if (!fromNode.isGrabTile() && !toNode.isGrabTile()) {
        let transferMode = fromNode.mode;
        fromNode.mode = toNode.mode;
        toNode.mode = transferMode;
      }

      let transferRect = fromNode.nodeValue.get_frame_rect();
      let transferToRect = toNode.nodeValue.get_frame_rect();
      let transferPercent = fromNode.percent;

      fromNode.percent = toNode.percent;
      toNode.percent = transferPercent;

      parentForTo.childNodes[nextIndex] = fromNode;
      fromNode.parentNode = parentForTo;
      parentForFrom.childNodes[focusIndex] = toNode;
      toNode.parentNode = parentForFrom;

      this.extWm.move(fromNode.nodeValue, transferToRect);
      this.extWm.move(toNode.nodeValue, transferRect);

      if (focus) {
        // The fromNode is now on the parent-target
        const t = global.get_current_time();
        if (safeRaise(fromNode.nodeValue)) {
          safeFocus(fromNode.nodeValue, t);
        }
      }
    }
  }

  _swappable(node) {
    if (!node) return false;
    if (node.nodeType === NODE_TYPES.WINDOW && !node.nodeValue.minimized) {
      return true;
    }
    return false;
  }

  /**
   * Performs cleanup of dangling parents in addition to removing the
   * node from the parent.
   */
  removeNode(node) {
    let oldChild;

    let cleanUpParent = (existParent) => {
      if (this.getTiledChildren(existParent.childNodes).length === 0) {
        existParent.percent = 0.0;
        this.resetSiblingPercent(existParent.parentNode);
      }
      this.resetSiblingPercent(existParent);
    };

    let parentNode = node.parentNode;
    // If parent has only this window, remove the parent instead
    const removeParent =
      parentNode.childNodes.length === 1 && parentNode.nodeType !== NODE_TYPES.MONITOR;
    const removed = removeParent ? parentNode : node;
    const existParent = removed.parentNode;
    const closingGroup = { layout: existParent.layout, splitLayout: existParent.splitLayout };
    oldChild = existParent.removeChild(removed);
    if (removeParent || !this.extWm.floatingWindow(node)) {
      cleanUpParent(existParent);
      existParent.splitChosenFor = null;
    }
    this._forgetRemoved(removed);

    // If only a single tab remains, exit tabbed layout
    if (
      this.settings.get_boolean("auto-exit-tabbed") &&
      existParent.nodeType === NODE_TYPES.CON &&
      existParent.layout === LAYOUT_TYPES.TABBED &&
      existParent.groupWindowCount() === 1
    ) {
      existParent.restoreSplitLayout(this.extWm.determineSplitLayout());
      // The live single window exits tabs, but closed members still belong to
      // the saved group. Explicit layout changes and new children clear this.
      existParent.closedGroupLayout = closingGroup;
      this.resetSiblingPercent(existParent);
      existParent.lastTabFocus = null;
    }

    if (node === this.attachNode) {
      this.attachNode = null;
    } else {
      // Find the next focus node as attachNode
      this.attachNode = this.findNode(this.extWm.focusMetaWindow);
    }

    return oldChild ? true : false;
  }

  /**
   * A subtree has left the tree for good: destroy the tabs of its windows and the tab bars of its
   * containers (whatever their layout: a container can still show tabs after it stopped being
   * tabbed, e.g. when all of its windows close at once). Tab bars of other containers keep their
   * tabs; a tab bar being destroyed only detaches tabs that belong to windows still in the tree.
   */
  _forgetRemoved(root) {
    const windows = root.isWindow() ? [root] : root.getNodeByType(NODE_TYPES.WINDOW);
    windows.forEach((w) => {
      w.tab?.destroy();
      w.tab = null;
    });
    const cons = new Set([...(root.isCon() ? [root] : []), ...root.getNodeByType(NODE_TYPES.CON)]);
    cons.forEach((con) => {
      con.tab?.destroy();
      con.tab = null;
      if (!con.decoration) return;
      con.decoration._forgeShapes?.destroy();
      con.decoration.remove_all_children();
      con.decoration.destroy();
      con.decoration = null;
    });
  }

  // Remove nested tab/stack wrappers while retaining splits inside their outer
  // group. Window nodes, actors, tabs, and signal handlers stay intact.
  normalizeGroups() {
    const visit = (parent, grouped = false) => {
      const withinGroup = grouped || parent.isTabbed() || parent.isStacked();
      for (let index = 0; index < parent.childNodes.length; index++) {
        const child = parent.childNodes[index];
        if (withinGroup && (child.isTabbed() || child.isStacked())) {
          const members = [...child.childNodes];
          for (const member of members) {
            member.tab?.get_parent()?.remove_child(member.tab);
            parent.insertBefore(member, child);
            member.percent = child.percent / Math.max(1, members.length);
          }
          parent.removeChild(child);
          // Detach any stale foreign window tabs before destroying this bar.
          child.decoration?._forgeShapes?.destroy();
          child.decoration?.remove_all_children();
          child.decoration?.destroy();
          child.decoration = null;
          child.tab?.destroy();
          child.tab = null;
          child.actor?.destroy();
          if (this.attachNode === child) this.attachNode = parent;
          index--;
          continue;
        }
        visit(child, withinGroup);
      }
    };
    visit(this);
  }

  render(from) {
    Logger.debug(`render tree ${from ? "from " + from : ""}`);
    this.processNode(this);
    this.apply(this);
    this.cleanTree();
    let debugMode = true;
    if (debugMode) {
      this.debugTree();
    }
    Logger.debug(`*********************************************`);
  }

  apply(node) {
    if (!node) return;
    let tiledChildren = node
      .getNodeByMode(Window.WINDOW_MODES.TILE)
      .filter((t) => t.nodeType === NODE_TYPES.WINDOW);
    const moves = [];
    tiledChildren.forEach((w) => {
      if (w.renderRect) {
        if (w.renderRect.width > 0 && w.renderRect.height > 0) {
          moves.push([w.nodeValue, w.renderRect]);
        } else {
          Logger.debug(`ignoring apply for ${w.renderRect.width}x${w.renderRect.height}`);
        }
      }

      if (w.nodeValue.firstRender) w.nodeValue.firstRender = false;
    });
    // all together, so that windows giving up space are moved before those taking it
    this.extWm.moveAll(moves);
  }

  cleanTree() {
    // Phase 1: remove any cons with empty children
    const orphanCons = this.getNodeByType(NODE_TYPES.CON).filter((c) => c.childNodes.length === 0);
    const hasOrphanCons = orphanCons.length > 0;

    orphanCons.forEach((o) => {
      this.removeNode(o);
    });

    const invalidWindows = this.getNodeByType(NODE_TYPES.WINDOW).filter((w) => {
      const metaWindow = w.nodeValue;
      const wmClass = metaWindow.wm_class;
      return wmClass === "gjs";
    });

    invalidWindows.forEach((w) => {
      this.removeNode(w);
    });

    // Phase 2: remove any empty parent cons up to the single intermediate parent-window level
    // Basically, flatten them?
    // [con[con[con[con[window]]]]] --> [con[window]]
    // TODO: help :)
    const grandParentCons = this.getNodeByType(NODE_TYPES.CON).filter(
      (c) =>
        !c.isTabbed() &&
        !c.isStacked() &&
        c.childNodes.length === 1 &&
        c.childNodes[0].nodeType === NODE_TYPES.CON
    );

    grandParentCons.forEach((c) => {
      const closedGroupLayout = c.closedGroupLayout;
      c.layout = LAYOUT_TYPES.HSPLIT;
      c.closedGroupLayout = closedGroupLayout;
    });

    if (hasOrphanCons || invalidWindows.length > 0) {
      this.processNode(this);
      this.apply(this);
    }
  }

  /**
   *
   * Credits: Do the i3-like calculations
   *
   */
  processNode(node) {
    if (!node) return;
    if (node === this) this.normalizeGroups();

    // Render the Root, Workspace and Monitor
    // For now, we let them render their children recursively
    if (node.nodeType === NODE_TYPES.ROOT) {
      node.childNodes.forEach((child) => {
        this.processNode(child);
      });
    }

    if (node.nodeType === NODE_TYPES.WORKSPACE) {
      node.childNodes.forEach((child) => {
        this.processNode(child);
      });
    }

    let params = {};

    if (node.nodeType === NODE_TYPES.MONITOR || node.nodeType === NODE_TYPES.CON) {
      // The workarea from Meta.Window's assigned monitor
      // is important so it computes to `remove` the panel size
      // really well. However, this type of workarea would only
      // appear if there is window present on the monitor.
      if (node.childNodes.length === 0) {
        return;
      }

      // If monitor, get the workarea
      if (node.nodeType === NODE_TYPES.MONITOR) {
        let monitorIndex = Utils.monitorIndex(node.nodeValue);
        let monitorArea = global.display
          .get_workspace_manager()
          .get_active_workspace()
          .get_work_area_for_monitor(monitorIndex);
        if (!monitorArea) return; // there is no visible child window
        node.rect = monitorArea;
        node.rect = this.processGap(node);
      }

      let tiledChildren = this.getTiledChildren(node.childNodes);
      // Skip windows whose actors were destroyed mid-render
      let validChildren = tiledChildren.filter((c) => c.isNodeValid());
      let sizes = this.computeSizes(node, validChildren);

      params.sizes = sizes;
      let showTabs = this.settings.get_boolean("showtab-decoration-enabled");
      params.stackedHeight = showTabs ? this.defaultStackHeight * Utils.dpi() : 0;
      params.tiledChildren = tiledChildren;

      validChildren.forEach((child, index) => {
        // A monitor can contain a window or container child
        if (node.layout === LAYOUT_TYPES.HSPLIT || node.layout === LAYOUT_TYPES.VSPLIT) {
          this.processSplit(node, child, params, index);
        } else if (node.layout === LAYOUT_TYPES.STACKED) {
          this.processStacked(node, child, params, index);
        } else if (node.layout === LAYOUT_TYPES.TABBED) {
          this.processTabbed(node, child, params, index);
        }
        this.processNode(child);
      });
      try {
        this.arrangeTabs(node);
        this.syncTabs(node);
      } catch (e) {
        Logger.warn(`Unable to update the tabs: ${e.message}`); // the windows are placed
      }
    }

    if (node.isWindow()) {
      if (!node.rect) node.rect = node.nodeValue.get_work_area_current_monitor();
      node.renderRect = this.processGap(node);
    }
  }

  /**
   * Forge processes both non-Window and Window gaps
   */
  processGap(node) {
    let nodeWidth = node.rect.width;
    let nodeHeight = node.rect.height;
    let nodeX = node.rect.x;
    let nodeY = node.rect.y;
    let gap = this.extWm.calculateGaps(node);

    if (nodeWidth > gap * 2 && nodeHeight > gap * 2) {
      nodeX += gap;
      nodeY += gap;

      // TODO - detect inbetween windows and adjust accordingly
      // Also adjust depending on display scaling
      nodeWidth -= gap * 2;
      nodeHeight -= gap * 2;
    }
    return { x: nodeX, y: nodeY, width: nodeWidth, height: nodeHeight };
  }

  processSplit(node, child, params, index) {
    let layout = node.layout;
    let nodeRect = node.rect;
    let nodeWidth;
    let nodeHeight;
    let nodeX;
    let nodeY;

    if (layout === LAYOUT_TYPES.HSPLIT) {
      // Divide the parent container's width
      // depending on number of children. And use this
      // to setup each child window's width.
      nodeWidth = params.sizes[index];
      nodeHeight = nodeRect.height;
      nodeX = nodeRect.x;
      if (index != 0) {
        let i = 1;
        while (i <= index) {
          nodeX += params.sizes[i - 1];
          i++;
        }
      }
      nodeY = nodeRect.y;
    } else if (layout === LAYOUT_TYPES.VSPLIT) {
      // split vertically
      // Conversely for vertical split, divide the parent container's height
      // depending on number of children. And use this
      // to setup each child window's height.
      nodeWidth = nodeRect.width;
      nodeHeight = params.sizes[index];
      nodeX = nodeRect.x;
      nodeY = nodeRect.y;
      if (index != 0) {
        let i = 1;
        while (i <= index) {
          nodeY += params.sizes[i - 1];
          i++;
        }
      }
    }

    child.rect = {
      x: nodeX,
      y: nodeY,
      width: nodeWidth,
      height: nodeHeight,
    };
  }

  /**
   * Process the child node here for the dimensions of the child stack/window,
   * It will be moved to the Node class in the future as Node.render()
   *
   */
  processStacked(node, child, params, index) {
    if (node.layout !== LAYOUT_TYPES.STACKED) return;
    const rect = node.rect;
    const rows = params.tiledChildren.length;
    if (!this.hasTitleList(node)) {
      // The cascade as before, where the top of each window before the focused one shows
      const stackHeight = node.childNodes.length > 1 ? this.defaultStackHeight : 0;
      child.rect = {
        x: rect.x,
        y: rect.y + stackHeight * index,
        width: rect.width,
        height: rect.height - stackHeight * index,
      };
      return;
    }
    // A list of every window's title at the top (like i3), and all the windows in the same place
    // below it: the focused one is raised, and any other is one click (or Super+J/K) away. The
    // windows start as far below the list as its rows are apart, counted from the focus border.
    const listHeight = this._listHeight(node, rows);
    const header = listHeight + this._listClearance(node);
    this._placeDecoration(node, child, index, listHeight, params.stackedHeight);
    child.rect = {
      x: rect.x,
      y: rect.y + header,
      width: rect.width,
      height: rect.height - header,
    };
  }

  /**
   * Whether a stacked container shows a title list (else the old cascade): title bars are on
   * (showtab-decoration-enabled), it has a bar to draw them in (a workspace-level stack has none),
   * and every tiled child has a title row: a container always gets one, a window has one unless
   * its app is unknown.
   */
  hasTitleList(node) {
    if (!node.isStacked() || !node.decoration) return false;
    if (!this.settings.get_boolean("showtab-decoration-enabled")) return false;
    const tiled = this.getTiledChildren(node.childNodes);
    return (
      tiled.length > 0 &&
      tiled.every((c) => c.isCon() || (c.isWindow() && c.isNodeValid() && c.tab))
    );
  }

  /**
   * Process the child node here for the dimensions of the child tab/window,
   * It will be moved to the Node class in the future as Node.render()
   *
   */
  processTabbed(node, child, params, index) {
    if (node.layout !== LAYOUT_TYPES.TABBED) return;
    const rect = node.rect;
    const height = node.groupWindowCount() > 1 ? params.stackedHeight : 0;
    this._placeDecoration(node, child, index, height);
    child.rect = {
      x: rect.x,
      y: rect.y + height,
      width: rect.width,
      height: rect.height - height,
    };
  }

  /**
   * Put a tabbed or stacked container's title bar at its top, `height` px high, and `child`'s tab
   * in it: side by side for tabs, or, with `rowHeight`, one row of that height per window (a stack).
   * The bar itself is placed once per container, with its first child (`index` 0).
   */
  _placeDecoration(node, child, index, height, rowHeight = 0) {
    const vertical = rowHeight > 0;
    const decoration = node.decoration;
    if (!decoration) return;
    if (index === 0) {
      this._placeBar(node, decoration, height, vertical);
      this._styleBar(node, decoration, vertical);
    }
    if (!child.isNodeValid()) return;
    if (child.isCon()) this._updateConTab(child);
    child.render();
  }

  /**
   * The members of the group `node` that have a tab: those that show, and until it is dropped
   * the one that is being dragged or holds the window that is.
   */
  tabMembers(node) {
    const tiled = new Set(this.getTiledChildren(node.childNodes));
    const isDragged = (c) =>
      c.isWindow() ? c.isGrabTile() : c.getNodeByMode(Window.WINDOW_MODES.GRAB_TILE).length > 0;
    return node.childNodes.filter(
      (c) => c.tab && c.isNodeValid() && (tiled.has(c) || isDragged(c))
    );
  }

  /**
   * Put the tabs of `members` in the bar of the group `node`, in that order and after what draws
   * them: those of its own members, or none if it shows no tabs. A tab that stays is not taken
   * out, which would end its hover and a click on it.
   */
  arrangeTabs(node, members = this._showsTabs(node) ? this.tabMembers(node) : []) {
    const bar = node.decoration;
    if (!bar) return;
    // A stack's rows keep their height (they have no margins); tabs fill the bar
    const height = node.isStacked() ? this._rowHeight() : -1;
    const tabs = members.map((member) => member.tab);
    const children = bar.get_children();
    children
      .filter((child) => !child._forgeBarPart && !tabs.includes(child))
      .forEach((tab) => bar.remove_child(tab));
    let below = children.filter((child) => child._forgeBarPart).pop() ?? null;
    for (const tab of tabs) {
      if (tab.get_parent() !== bar) {
        tab.get_parent()?.remove_child(tab); // still in the bar of a group it left
        bar.add_child(tab);
      }
      if (!below) bar.set_child_below_sibling(tab, null);
      else if (below.get_next_sibling() !== tab) bar.set_child_above_sibling(tab, below);
      tab.set_height(height);
      below = tab;
    }
  }

  /** Whether the group `node` has its members' tabs in its bar. */
  _showsTabs(node) {
    return node.isTabbed() || this.hasTitleList(node);
  }

  /** The height of a bar of tabs, and of a row of a stack's title list. */
  _rowHeight() {
    return this.defaultStackHeight * Utils.dpi();
  }

  /** The height of the title list of the stack `node` with `rows` rows. */
  _listHeight(node, rows) {
    return this._rowHeight() * rows + this._stackSpacing(node) * (rows - 1);
  }

  /**
   * Where the tab of `window` would be at each place among those of `others`, members of the group
   * `node`: [start, end] along its bar, in stage px (x for tabs, y for a stack's rows). Null while
   * the bar has not been laid out.
   */
  tabPlaces(node, others, window) {
    const bar = node.decoration;
    if (!window.tab) return null;
    if (node.isStacked()) {
      const height = this._rowHeight();
      const step = height + this._stackSpacing(node);
      return Array.from({ length: others.length + 1 }, (_, i) => [
        bar.y + i * step,
        bar.y + i * step + height,
      ]);
    }
    // (St measures only what is on the stage: a window outside every group has its tab nowhere)
    const placed = !!window.tab.get_parent();
    if (!placed) bar.add_child(window.tab);
    try {
      const tabs = others.map((other) => other.tab);
      const places = bar.layout_manager.places(bar, tabs, window.tab);
      return places?.map(([start, end]) => [bar.x + start, bar.x + end]) ?? null;
    } finally {
      if (!placed) bar.remove_child(window.tab);
    }
  }

  /**
   * Show the bar of the group `node` as dropping `window` at the place `index` among its members
   * `others` would leave it: `window`'s tab there and selected, and in a stack a row for each.
   */
  previewTab(node, others, window, index) {
    node.previewedWindow = window;
    window.render();
    const members = [...others.slice(0, index), window, ...others.slice(index)];
    this._fitList(node, members.length);
    this.arrangeTabs(node, members);
  }

  /** The bar of the group `node` shows its own members again, after previewTab(). */
  endPreview(node) {
    node.previewedWindow = null;
    if (!node.decoration) return; // (the group has ended)
    if (this._showsTabs(node)) this._fitList(node, this.tabMembers(node).length);
    this.arrangeTabs(node);
  }

  /** Make the title list of `node`, if it is a stack, high enough for `rows` rows. */
  _fitList(node, rows) {
    if (node.isStacked() && rows > 0)
      this._placeBar(node, node.decoration, this._listHeight(node, rows), true);
  }

  /** The frame of the windows of the group `node` with `tabs` tabs. */
  memberFrame(node, tabs) {
    const { x, y, width, height } = this.processGap(node);
    const header = node.isStacked()
      ? this._listHeight(node, tabs) + this._listClearance(node)
      : this._rowHeight();
    return { x, y: y + header, width, height: height - header };
  }

  /**
   * The outline (lib/extension/tab-shapes.js), in the bar of the group `node`, of the selected tab
   * at `place` (tabPlaces()), as syncTabs() has it drawn there.
   */
  selectedOutline(node, [start, end], tab) {
    const bar = node.decoration;
    if (node.isStacked()) {
      const inset = this._shadowExtent(tab);
      return rowOutline({
        x1: inset,
        x2: bar.width - inset,
        y1: start - bar.y,
        y2: end - bar.y,
        radius: STACK_ROW_RADIUS * Utils.dpi(),
      });
    }
    return selectedTabOutline({ x1: start - bar.x, x2: end - bar.x, ...this._tabGeometry(node) });
  }

  /** The spacing between the rows of a stack's title list: the distance between two windows. */
  _stackSpacing(node) {
    return this.extWm.calculateGaps(node) * 2;
  }

  /** From the bottom of a stack's title list to the top of its windows. */
  _listClearance(node) {
    return this._stackSpacing(node) + this._borderOutset(node);
  }

  /**
   * How far the focus border of `node`'s windows stands out of their frames, in stage px: its
   * width in the user's stylesheet while focus borders are on and windows have gaps (else it is
   * drawn inside the frame, or not at all). The bar is laid out with it whether or not the
   * border shows, so that the tabs do not move when focus does.
   */
  _borderOutset(node) {
    const settings = this.settings;
    if (!settings.get_boolean("focus-border-toggle")) return 0;
    if (!settings.get_boolean("tiling-mode-enabled")) return 0;
    if (this.extWm.calculateGaps(node) === 0) return 0;
    const selector = node.isStacked() ? ".window-stacked-border" : ".window-tabbed-border";
    const theme = this.extWm.ext?.theme;
    const width = Number.parseFloat(theme?.getCssProperty(selector, "border-width").value);
    return Number.isFinite(width) && width > 0 ? width * Utils.dpi() : 0;
  }

  /** The windows' corner radius (Appearance), in CSS px. */
  _windowRadius() {
    const theme = this.extWm.ext?.theme;
    return (
      this.extWm.ext?.windowCorners?.radius ??
      normalizeRadius(theme?.getCssProperty(".window-tiled-border", "border-radius").value)
    );
  }

  /**
   * The shape of the tabs of `node`'s bar, in stage px: the bar's `height`, the focus border's
   * `outset`, the tab that is not selected starting `step` lower with a `border`, the `radius` of
   * the top corners and flares (the windows', as far as it fits) and how far neighbouring tabs
   * `overlap` (lib/extension/tab-shapes.js).
   */
  _tabGeometry(node) {
    const dpi = Utils.dpi();
    const height = this.defaultStackHeight * dpi;
    const outset = this._borderOutset(node);
    const step = TAB_STEP * dpi;
    const border = TAB_BORDER * dpi;
    const radius = tabRadius(this._windowRadius() * dpi, height, outset, step, border);
    const overlap = tabOverlap(height - outset - step, radius);
    return { height, outset, step, border, radius, overlap };
  }

  /**
   * How far the tabs stay from the ends of their bar, in CSS px: the bar spans the focus border's
   * outer edges, its top edge is straight past the rounded corners (radius plus the border), and
   * the first and last tab's flares reach a radius beyond their tabs.
   */
  _tabInset(node) {
    const { radius } = this._tabGeometry(node);
    if (radius <= 0) return 0;
    const dpi = Utils.dpi();
    return this._windowRadius() + (radius + this._borderOutset(node)) / dpi;
  }

  _styleBar(node, decoration, vertical) {
    const spacing = vertical ? this._stackSpacing(node) / Utils.dpi() : 0;
    const inset = vertical ? 0 : this._tabInset(node);
    const style = `spacing: ${round2(spacing)}px; padding: 0 ${round2(inset)}px;`;
    if (decoration._barStyle !== style) {
      decoration._barStyle = style;
      decoration.set_style(style);
    }
    // tabs overlap; a stack's rows are drawn by St
    const overlap = vertical ? 0 : this._tabGeometry(node).overlap;
    const layout = decoration.layout_manager;
    if (layout && layout.overlap !== overlap) {
      layout.overlap = overlap;
      decoration.queue_relayout?.();
    }
    if (vertical) decoration._forgeShapes?.update(null);
  }

  /**
   * Create or refresh the tab of `con`, a container in a tabbed or stacked group: the title and
   * icon of the window it shows (the one last used in it), and how many more windows it holds.
   */
  _updateConTab(con, forceIcon = false) {
    const window = () => this.memberWindow(con)?.nodeValue ?? null;
    con._createConTab(() => safeActivate(window(), global.display.get_current_time()), window);
    // A dragged window still belongs to its group until the drop commits.
    // Keep its tab content current without including it in layout calculations.
    const shown = this.memberWindow(con, true);
    const count = con
      .getNodeByType(NODE_TYPES.WINDOW)
      .filter((w) => w.isTile() || w.isGrabTile()).length;
    if (!shown || !shown.isNodeValid() || !con.tab) return;
    // (not _getTitle(): the app of a window can be unknown, and this runs in the middle of a render)
    const title = shown.nodeValue?.title || shown.app?.get_name() || "";
    setLabel(con.tab.get_child_at_index(1), count > 1 ? `${title} (+${count - 1})` : title);
    const iconBin = con.tab.get_child_at_index(0);
    const size = TAB_ICON_SIZE * Utils.dpi();
    if (
      iconBin &&
      (forceIcon ||
        !iconBin.child ||
        con._tabApp !== shown.app ||
        con._tabWindow !== shown.nodeValue ||
        con._tabIconSize !== size)
    ) {
      con._tabApp = shown.app;
      con._tabWindow = shown.nodeValue;
      con._tabIconSize = size;
      iconBin.child = shown.createTabIcon(size);
    }
  }

  /**
   * The window a group member shows and goes back to: the member itself if it is a window,
   * otherwise the window last used in it (or its first).
   */
  memberWindow(member, includeGrabbed = false) {
    if (member.isWindow()) return member;
    const isMember = (node) => node.isTile() || (includeGrabbed && node.isGrabTile());
    // the window last focused in it (see WindowManager._rememberInGroups), if still a visible tile
    const last = member.lastMemberFocus;
    const node = last ? member.getNodeByValue(last) : null;
    if (node && node.isWindow() && isMember(node) && !last.minimized) return node;
    // else one that is shown (a minimized window still counts as tiled)
    const shown = member
      .getNodeByType(NODE_TYPES.WINDOW)
      .find((w) => isMember(w) && !w.nodeValue.minimized);
    return shown ?? this._entryWindow(member, false);
  }

  /**
   * The windows that show when `node` is shown: all of a split's, and of a tabbed or stacked
   * group only its current member's (the one holding `focus`, else the one last used). A stack
   * without a title list is the old cascade, where every member shows: then all of them, the
   * one holding `focus` last.
   */
  shownWindows(node, focus = null) {
    if (node.isWindow()) return node.isTile() && !node.nodeValue.minimized ? [node] : [];
    const tiled = this.getTiledChildren(node.childNodes);
    if (node.isStacked() && !this.hasTitleList(node)) {
      const holds = (c) => focus && (c === focus || c.contains(focus));
      const ordered = [...tiled.filter((c) => !holds(c)), ...tiled.filter(holds)];
      return ordered.flatMap((c) => this.shownWindows(c, focus));
    }
    if (node.isTabbed() || node.isStacked()) {
      const member = this.shownMember(node, focus);
      return member ? this.shownWindows(member, focus) : [];
    }
    return tiled.flatMap((c) => this.shownWindows(c, focus));
  }

  /**
   * The member a tabbed or stacked group shows, its selected tab: the one holding `focus`, else
   * the one holding the window last used in it, else its first.
   */
  shownMember(node, focus = null) {
    const tiled = this.getTiledChildren(node.childNodes);
    const holds = (c, w) => w && (c === w || c.contains(w));
    return (
      tiled.find((c) => holds(c, focus)) ??
      tiled.find((c) => holds(c, this._lastUsedIn(node))) ??
      tiled[0] ??
      null
    );
  }

  /**
   * The tabs of every tabbed or stacked group: see syncTabs(). Only the windows whose tabs show
   * their title bar colour stay sampled for it, and the windows of the other tabs tracked.
   */
  syncAllTabs() {
    const shown = new Set();
    const members = new Set();
    this.getNodeByType(NODE_TYPES.CON).forEach((con) => {
      const tabs = this.syncTabs(con);
      if (tabs?.shown) shown.add(tabs.shown);
      tabs?.members.forEach((window) => members.add(window));
    });
    this.extWm.titleColours?.retain(shown, members);
  }

  /**
   * Show which member of the tabbed or stacked group `node` is selected (the one it shows), with
   * or without focus: its tab is opaque with colour icons, and the others are translucent
   * (tabs-inactive-opacity) with grey icons.
   *
   * A tabbed group's tabs are drawn by its bar (TabShapes, lib/extension/tab-shapes.js): sloped,
   * flared and overlapping, the selected one over the others, which start a pixel lower. While
   * the group's focus border shows, the tabs end on its outer edge; without it they reach the
   * window. While the selected member is the focused window and its focus border shows outside
   * the frame, the selected tab takes the border's width and colour and reaches down over it
   * (tabs-wrap-focus-border). With tabs-title-bar-color it is filled with its window's title bar
   * colour (TitleColours), with text that reads on it. The tabs themselves only show their icons
   * and titles, kept clear of the overlaps and at the same place whatever is selected or focused.
   *
   * A stack's rows are drawn by St (resources/tabs.css), inset by the selected row's shadow, so
   * that it stays beside its window, and the other rows a little more.
   *
   * Returns, for title bar colours, { shown: the window whose colour the selected tab shows,
   * if any; members: the windows of its tabs }, tracked so that a window whose tab becomes
   * selected is sampled only once it has redrawn (TitleColours).
   */
  syncTabs(node) {
    if (!node?.decoration || !(node.isTabbed() || node.isStacked())) return;
    // only tabs in the bar: a cascading stack or a lone tab shows none. A window being dragged
    // keeps its tab there until it is dropped, drawn as a tab that is not selected (the member
    // shown in the group's place is selected), unless the bar shows where a drop would put it
    // (previewTab()): there it is selected, also when it comes from elsewhere.
    const inBar = (c) => c?.tab?.get_parent() === node.decoration;
    const previewed = inBar(node.previewedWindow) ? node.previewedWindow : null;
    let members = this.tabMembers(node).filter(inBar);
    if (previewed) {
      if (!members.includes(previewed)) members.push(previewed);
      const order = node.decoration.get_children();
      members = members.sort((a, b) => order.indexOf(a.tab) - order.indexOf(b.tab));
    }
    if (members.length === 0) {
      node.decoration._forgeShapes?.update(null);
      return;
    }
    const focus = this._focusedNode();
    const selected = previewed ?? this.shownMember(node, focus);
    const vertical = node.isStacked();
    const inactive = this._inactiveOpacity();
    members.forEach((member) => {
      const tab = member.tab;
      setStyleClass(tab, "forge-tab-selected", member === selected);
      setStyleClass(tab, "forge-stack-row", vertical);
      tab.opacity = member === selected ? 255 : Math.round((255 * inactive) / 100);
      this._greyIcon(tab, member !== selected);
    });
    const setStyle = (tab, style) => {
      if (tab._forgeStyle !== style) {
        tab._forgeStyle = style;
        tab.set_style(style);
      }
    };

    const dpi = Utils.dpi();
    if (vertical) {
      const rowInset = this._shadowExtent(selected?.tab) / dpi;
      members.forEach((member) => {
        const side = round2(rowInset + (member === selected ? 0 : STACK_ROW_STEP));
        setStyle(member.tab, `margin-left: ${side}px; margin-right: ${side}px;`);
      });
      node.decoration._forgeShapes?.update(null);
      return;
    }

    const geometry = this._tabGeometry(node);
    const { outset, overlap } = geometry;
    // (a window being dragged has its focus border with it, away from the group)
    const border = previewed ? null : this._shownFocusBorder(selected, focus);
    // The outline is as wide as the focus border, and only where the border is outside the frame
    // (with no gap it is drawn inside the window, below the bar, and no tab can cover it)
    const wrap = outset > 0 && this.settings.get_boolean("tabs-wrap-focus-border");
    const outlineColor = wrap && border && selected.isWindow() ? this._borderColour(border) : null;
    const shapes = node.decoration._forgeShapes;
    if (shapes) shapes.onRestyle = () => this.syncTabs(node);
    // the selected window's title bar colour, and text that reads on it
    const titleColours = this.settings.get_boolean("tabs-title-bar-color")
      ? this.extWm.titleColours
      : null;
    const titleWindow = selected?.isWindow() ? selected.nodeValue : null;
    const coloured = titleColours && titleWindow ? titleWindow : null;
    if (coloured) titleColours.watch(coloured);
    const selectedFill = (titleWindow && titleColours?.colourFor(titleWindow)) || null;
    const text = selectedFill ? readableText(selectedFill, shapes?.colours()?.foreground) : null;
    // The contents start below the top edges and end on the border's outer edge, as far from
    // both ends of their tab's box as the overlap: clear of the neighbour lying over the tab.
    // Each tab's actor starts half the overlap (rounded down) into its box and ends the rest of
    // it short of its end (tabActorBoxes); right to left that is mirrored.
    const half = Math.floor(overlap / 2);
    const rtl = node.decoration.get_text_direction?.() === Clutter.TextDirection.RTL;
    const [left, right] = rtl ? [half, overlap - half] : [overlap - half, half];
    const top = round2(Math.max(outset, geometry.step + geometry.border) / dpi);
    const padding =
      `padding-top: ${top}px; padding-bottom: ${round2(outset / dpi)}px;` +
      ` padding-left: ${round2(left / dpi)}px; padding-right: ${round2(right / dpi)}px;`;
    members.forEach((member) => {
      let style = `${TAB_PAINTS_NOTHING} ${padding}`;
      if (member === selected && text) style += ` color: ${cssColor(text)};`;
      setStyle(member.tab, style);
    });
    shapes?.update({
      tabs: members.map((member) => ({ actor: member.tab, selected: member === selected })),
      height: geometry.height,
      outset,
      borderShown: !!border,
      outline: outlineColor ? { width: outset, color: outlineColor } : null,
      radius: geometry.radius,
      step: geometry.step,
      inactiveAlpha: inactive / 100,
      selectedFill,
    });
    const windows = titleColours
      ? members.filter((member) => member.isWindow()).map((member) => member.nodeValue)
      : [];
    return { shown: coloured, members: windows };
  }

  _focusedNode() {
    const focused = global.display?.get_focus_window?.();
    return focused ? this.findNode(focused) : null;
  }

  _inactiveOpacity() {
    const value = this.settings.get_uint?.("tabs-inactive-opacity");
    return Number.isFinite(value) && value > 0 ? Math.max(30, Math.min(100, value)) : 70;
  }

  _greyIcon(tab, grey) {
    const icon = tab.get_child_at_index(0);
    if (!icon?.get_effect) return;
    const effect = icon.get_effect(GREY_ICON);
    if (grey && !effect) {
      icon.add_effect_with_name(GREY_ICON, new Clutter.DesaturateEffect({ factor: 1 }));
    } else if (!grey && effect) {
      icon.remove_effect_by_name(GREY_ICON);
    }
  }

  /** The focus border shown around `focus` when it is (in) the selected member, else null. */
  _shownFocusBorder(selected, focus) {
    if (!selected || !focus?.isWindow()) return null;
    if (selected !== focus && !selected.contains(focus)) return null;
    const border = focus.nodeValue?.get_compositor_private?.()?.border;
    return border?.visible ? border : null;
  }

  /** The colour of a focus border, or null if its style cannot be read yet. */
  _borderColour(border) {
    try {
      const color = border.get_theme_node().get_border_color(St.Side.TOP);
      const { red, green, blue, alpha } = color;
      return [red, green, blue, alpha].every(Number.isFinite) ? { red, green, blue, alpha } : null;
    } catch (e) {
      return null;
    }
  }

  /** How far the selected tab's shadow reaches beyond it, in stage px (see resources/tabs.css). */
  _shadowExtent(tab) {
    // (St cannot style a widget off the stage, and warns)
    if (!tab?.get_stage?.()) return TAB_SHADOW * Utils.dpi();
    try {
      const shadow = tab.get_theme_node().get_box_shadow();
      if (!shadow || shadow.inset) return 0;
      return shadow.blur + Math.max(0, shadow.spread) + Math.abs(shadow.xoffset);
    } catch (e) {
      return TAB_SHADOW * Utils.dpi();
    }
  }

  /**
   * The container-level part of _placeDecoration(): the bar's place, size and direction. It spans
   * the focus border's outer edges and ends where the windows start (a stack's list ends above
   * them). It is clipped at that edge, the focus border's outer edge for a stack, so that the
   * selected row's shadow shows above and beside it but never on the windows; a tab bar draws
   * nothing outside itself.
   */
  _placeBar(node, decoration, height, vertical) {
    const renderRect = this.processGap(node);
    const outset = this._borderOutset(node);
    const x = renderRect.x - outset;
    const width = renderRect.width + outset * 2;
    if ("orientation" in decoration) {
      decoration.orientation = vertical
        ? Clutter.Orientation.VERTICAL
        : Clutter.Orientation.HORIZONTAL;
    } else {
      decoration.vertical = vertical; // GNOME < 48
    }
    decoration.set_size(width, height);
    decoration.set_position(x, renderRect.y);
    if (vertical) {
      // room for the selected row's shadow, down to the focus border's outer edge
      const room = 16 * Utils.dpi();
      const below = this._stackSpacing(node);
      decoration.set_clip(-room, -room, width + room * 2, height + room + below);
    } else {
      decoration.set_clip(0, 0, width, height);
    }
    // (WindowManager.updateDecorationLayout() shows the bars of the groups that show)
    if (height === 0) decoration.hide();
  }

  computeSizes(node, childItems) {
    let orientation = Utils.orientationFromLayout(node.layout);
    let totalSize =
      orientation === ORIENTATION_TYPES.HORIZONTAL ? node.rect.width : node.rect.height;
    let grabTiled = node.getNodeByMode(Window.WINDOW_MODES.GRAB_TILE).length > 0;
    let percents = childItems.map((childNode) =>
      childNode.percent && childNode.percent > 0.0 && !grabTiled
        ? childNode.percent
        : 1.0 / childItems.length
    );
    // Only splits use the sizes (tabbed and stacked children share the whole container)
    let split = node.isHSplit() || node.isVSplit();
    let mins = childItems.map((childNode) => (split ? this.minSizeOf(childNode, orientation) : 0));
    return this.fitSizes(percents, mins, totalSize);
  }

  /**
   * Split `totalSize` px between children in proportion to `percents`, but give every child at
   * least its minimum size: a child that would get less gets its minimum and the difference comes
   * from the others. If the minimums don't all fit, they are scaled down together, so every
   * child is short of its minimum by the same fraction. The sizes always add up to exactly
   * `totalSize`, so the children fill their container without a gap or overlap, even if the
   * percents do not sum to 1.
   */
  fitSizes(percents, mins, totalSize) {
    const count = percents.length;
    const minTotal = mins.reduce((sum, min) => sum + min, 0);
    if (minTotal > totalSize) mins = mins.map((min) => (min * totalSize) / minTotal);
    const sizes = new Array(count).fill(0);
    const atMin = new Array(count).fill(false);

    let changed = true;
    while (changed) {
      changed = false;
      let free = totalSize;
      let share = 0;
      for (let i = 0; i < count; i++) {
        if (atMin[i]) free -= mins[i];
        else share += percents[i];
      }
      for (let i = 0; i < count; i++) {
        if (atMin[i]) {
          sizes[i] = mins[i];
          continue;
        }
        sizes[i] = share > 0 ? (free * percents[i]) / share : 0;
        if (sizes[i] < mins[i]) {
          atMin[i] = true;
          changed = true;
        }
      }
    }

    const rounded = sizes.map((size) => Math.round(size));
    const rest = totalSize - rounded.reduce((sum, size) => sum + size, 0);
    if (count > 0 && rest !== 0) {
      // The rounding remainder goes to the child with the most room above its minimum
      let k = 0;
      for (let i = 1; i < count; i++) if (rounded[i] - mins[i] > rounded[k] - mins[k]) k = i;
      rounded[k] += rest;
    }
    return rounded;
  }

  /**
   * The smallest size (px, gaps included) that `node` can take along `orientation`
   * without any of its windows going below the minimum size its app allows.
   * Windows without a minimum size, and GNOME versions that cannot report it (< 50),
   * use a small floor so that a node can never shrink to nothing.
   */
  minSizeOf(node, orientation, gap = null) {
    if (!node) return 0;
    const horizontal = orientation === ORIENTATION_TYPES.HORIZONTAL;
    // The gap only depends on the monitor, so it is looked up once per call
    if (gap === null) {
      const firstWindow = node.isWindow() ? node : node.getNodeByType(NODE_TYPES.WINDOW)[0];
      gap = firstWindow ? this.extWm.calculateGaps(firstWindow) : 0;
    }

    if (node.isWindow()) {
      const metaWindow = node.nodeValue;
      let min = 0;
      if (metaWindow && typeof metaWindow.get_min_size === "function") {
        try {
          const [hasMin, minWidth, minHeight] = metaWindow.get_min_size();
          if (hasMin) {
            // The minimum is a client size; convert it to a frame size (CSD shadows, SSD title bar)
            const rect = metaWindow.get_frame_rect();
            rect.width = minWidth;
            rect.height = minHeight;
            const frame = metaWindow.client_rect_to_frame_rect(rect);
            min = horizontal ? frame.width : frame.height;
          }
        } catch (e) {
          // the window may be going away mid-render
        }
      }
      return Math.max(min, MIN_WINDOW_SIZE) + gap * 2;
    }

    const children = this.getTiledChildren(node.childNodes).filter((c) => c.isNodeValid());
    if (children.length === 0) return 0;
    const mins = children.map((child) => this.minSizeOf(child, orientation, gap));
    if ((node.isHSplit() && horizontal) || (node.isVSplit() && !horizontal)) {
      return mins.reduce((sum, min) => sum + min, 0);
    }

    // Children share the node's full size; stacked and tabbed headers take some of the height
    let min = Math.max(...mins);
    if (!horizontal && node.isStacked()) {
      const titleList = this.hasTitleList(node);
      min +=
        this.defaultStackHeight * (titleList ? Utils.dpi() * children.length : children.length - 1);
      if (titleList) {
        min += this._stackSpacing(node) * (children.length - 1) + this._listClearance(node);
      }
    } else if (!horizontal && node.isTabbed()) {
      const showTabs = this.settings.get_boolean("showtab-decoration-enabled");
      min += showTabs && node.groupWindowCount() > 1 ? this.defaultStackHeight * Utils.dpi() : 0;
    }
    return min;
  }

  /**
   * Set the shares of the split `node`'s tiled children from their current sizes (what is
   * shown), so that a resize which changes some of them leaves the others exactly where they are.
   * Stored shares can differ from what is shown: 0 means an equal split, and minimum sizes can
   * override a share. Children that are not shown (minimized, floating) get no share. Returns
   * false (and changes nothing) if a child has not been laid out yet.
   */
  syncShares(node) {
    if (!node.rect || !(node.isHSplit() || node.isVSplit())) return false;
    const horizontal = node.isHSplit();
    const total = horizontal ? node.rect.width : node.rect.height;
    const shown = this.getTiledChildren(node.childNodes).filter((c) => c.isNodeValid());
    if (!total || shown.some((c) => !c.rect)) return false;
    node.childNodes.forEach((c) => {
      c.percent = shown.includes(c) ? (horizontal ? c.rect.width : c.rect.height) / total : 0;
    });
    return true;
  }

  findFirstNodeWindowFrom(node) {
    let results = node.getNodeByType(NODE_TYPES.WINDOW);
    if (results.length > 0) {
      return results[0];
    }
    return null;
  }

  resetSiblingPercent(parentNode) {
    if (!parentNode) return;
    let children = parentNode.childNodes;
    children.forEach((n) => {
      n.percent = 0.0;
    });
  }

  debugTree() {
    // this.debugChildNodes(this);
  }

  debugChildNodes(node) {
    this.debugNode(this);
    node.childNodes.forEach((child) => {
      this.debugChildNodes(child);
    });
  }

  debugParentNodes(node) {
    if (node) {
      if (node.parentNode) {
        this.debugParentNodes(node.parentNode);
      }
      this.debugNode(node);
    }
  }

  debugNode(node) {
    let spacing = "";
    let dashes = "-->";
    let level = node.level;
    for (let i = 0; i < level; i++) {
      let parentSpacing = i === 0 ? " " : "|";
      spacing += `${parentSpacing}   `;
    }
    let rootSpacing = level === 0 ? "#" : "*";

    let attributes = "";

    if (node.isWindow && node.isWindow()) {
      let metaWindow = node.nodeValue;
      attributes += `class:'${metaWindow.get_wm_class()}',title:'${
        metaWindow.title
      }',string:'${metaWindow}'${metaWindow === this.extWm.focusMetaWindow ? " FOCUS" : ""}`;
    } else if (node.isCon() || node.isMonitor() || node.isWorkspace()) {
      attributes += `${node.nodeValue}`;
      if (node.isCon() || node.isMonitor()) {
        attributes += `,layout:${node.layout}`;
      }
    }

    if (node.rect) {
      attributes += `,rect:${node.rect.width}x${node.rect.height}+${node.rect.x}+${node.rect.y}`;
      const pointerCoord = global.get_pointer();
      const pointerInside = Utils.rectContainsPoint(node.rect, pointerCoord) ? "yes" : "no";
      attributes += `,pointer:${pointerInside}`;
    }

    if (level !== 0) Logger.debug(`${spacing}|`);
    Logger.debug(
      `${spacing}${rootSpacing}${dashes} ${node.nodeType}#${
        node.index !== null ? node.index : "-"
      } @${attributes}`
    );
  }

  findParent(childNode, parentNodeType) {
    let parents = this.getNodeByType(parentNodeType);
    // Only get the first parent
    return parents.filter((p) => p.contains(childNode))[0];
  }
}

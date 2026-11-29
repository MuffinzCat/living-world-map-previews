import { renderBrushPreview, renderRiverPreview } from "./brush-preview.js";
import { renderWorld } from "./map-renderer.js";
import { fitAuthoredMap, panView, zoomView } from "./view-maths.js";
import { exportWorldBounds, loadWorld, serialiseWorld, validateWorld } from "./world-data.js";
import { commitMountainStroke, generateMountainSymbols, pointWithinBrush, removeUnsupportedMountedSymbols, removeMountainBrushStroke, uniqueStrokeId } from "./terrain-generation.js";
import { commitForestStroke, generateForestSymbols, pointWithinForest, removeUnsupportedForestSymbols, removeForestBrushStroke } from "./forest-generation.js";
import { addRiver, commitRiverLine, riverDrawSpacing } from "./editor-actions.js";

const storageKey = "living-world-map";
const map = document.querySelector("#map");
const dataOutput = document.querySelector("#world-data");
const status = document.querySelector("#status");
const brushType = document.querySelector("#brush-type");
const brushSize = document.querySelector("#brush-size");
const brushSizeValue = document.querySelector("#brush-size-value");
const settlementName = document.querySelector("#settlement-name");
const settlementType = document.querySelector("#settlement-type");
const placementStatus = document.querySelector("#placement-status");
const cancelPlacementButton = document.querySelector("#cancel-placement");
const modeHelp = { select: "Move settlements: drag a settlement; connected roads follow.", pan: "Move map: drag empty map space. Use the wheel or buttons to zoom.", brush: "Brush: drag to paint. The outline shows the selected size.", river: "River: drag to draw a continuous river path." };
let world;
let view;
let mode = "select";
let gesture = null;
let pendingPlacement = null;
let liveLayer;
let brushOutline;
let lastJSON = "";

function setStatus(message) { status.textContent = message; }
function applyView() {
  map.setAttribute("viewBox", `${view.x} ${view.y} ${view.width} ${view.height}`);
  const background = map.querySelector(".map-background");
  if (background) {
    background.setAttribute("x", view.x);
    background.setAttribute("y", view.y);
    background.setAttribute("width", view.width);
    background.setAttribute("height", view.height);
  }
}
function resetView() { view = { ...world.initialView }; applyView(); }
function syncJSON() { world = validateWorld(world); dataOutput.value = serialiseWorld(world); lastJSON = dataOutput.value; document.dispatchEvent(new CustomEvent("world-data-changed")); }
function rounded([x, y]) { return [Math.round(x * 10) / 10, Math.round(y * 10) / 10]; }
function inside() { return true; }
function mapPoint(event) { const point = map.createSVGPoint(); point.x = event.clientX; point.y = event.clientY; const transformed = point.matrixTransform(map.getScreenCTM().inverse()); return rounded([transformed.x, transformed.y]); }
function mapElement(name) { return map.ownerDocument.createElementNS(map.namespaceURI, name); }
function makeInteractionLayer() { liveLayer = mapElement("g"); liveLayer.setAttribute("class", "live-brush-layer"); brushOutline = mapElement("circle"); brushOutline.setAttribute("class", "brush-outline"); brushOutline.setAttribute("visibility", "hidden"); map.append(liveLayer, brushOutline); }
function placeLiveBrushLayer() { const target = map.querySelector(".terrain-layer"); target.after(liveLayer); }
function refreshMap({ sync = true } = {}) { renderWorld(map, world, view); applyView(); makeInteractionLayer(); if (sync) syncJSON(); }
function updateOutline(point) { if (!brushOutline || mode !== "brush" || !inside(point)) { brushOutline?.setAttribute("visibility", "hidden"); return; } brushOutline.setAttribute("cx", point[0]); brushOutline.setAttribute("cy", point[1]); brushOutline.setAttribute("r", Number(brushSize.value) / 2); brushOutline.setAttribute("visibility", "visible"); }
function updatePlacementUI() { const kind = pendingPlacement?.kind; placementStatus.textContent = kind === "settlement" ? `Place settlement: ${pendingPlacement.name}` : kind === "mountain" ? "Place mountain" : "No feature awaiting placement"; cancelPlacementButton.hidden = !kind; document.querySelectorAll("button[data-placement]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.placement === kind))); }
function setMode(next, trigger = null) {
  if (next !== "placement" && pendingPlacement) { pendingPlacement = null; updatePlacementUI(); }
  mode = next;
  if (next !== "brush" && next !== "river") gesture = null;
  map.dataset.mode = mode;
  document.querySelectorAll("button[data-mode]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.mode === mode)));
  if (mode !== "brush") brushOutline?.setAttribute("visibility", "hidden");
  if (mode !== "placement") setStatus(modeHelp[mode]);
  const toolTriggers = {
    pan: document.querySelector('[data-mode="pan"]'),
    select: document.querySelector('[data-mode="select"]'),
    brush: document.querySelector("#brush-mode"),
    river: document.querySelector("#river-mode"),
  };
  document.dispatchEvent(new CustomEvent("tool-change", { detail: { tool: next, trigger: trigger ?? toolTriggers[next] ?? null } }));
}
function cancelPlacement(message = "Placement cancelled.") { if (!pendingPlacement) return; pendingPlacement = null; updatePlacementUI(); setMode("pan"); setStatus(`${message} ${modeHelp.pan}`); }
function ensureCurrentJSON() { return dataOutput.value === lastJSON || applyJSON(false); }
function applyJSON(reset = true) {
  try {
    if (reset) {
      document.dispatchEvent(new CustomEvent("history-action-start", {
        detail: { state: serialiseWorld(world) },
      }));
    }
    world = validateWorld(JSON.parse(dataOutput.value));
    pendingPlacement = null;
    updatePlacementUI();
    syncJSON();
    if (reset) resetView();
    refreshMap();
    setMode("select");
    setStatus(`JSON applied. ${modeHelp.select}`);
    if (reset) document.dispatchEvent(new CustomEvent("history-action-finish"));
    return true;
  } catch (error) {
    if (reset) document.dispatchEvent(new CustomEvent("history-action-finish"));
    setStatus(`Could not apply JSON: ${error.message}`);
    return false;
  }
}
function download(content, type, filename) { const url = URL.createObjectURL(new Blob([content], { type })); const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function updateRoads(settlement) {
  const settlements = new Map(world.settlements.map(item => [item.id, item]));
  for (const road of world.roads) {
    if (road.from !== settlement.id && road.to !== settlement.id) continue;
    const from = settlements.get(road.from);
    const to = settlements.get(road.to);
    const path = map.querySelector(`.road-layer [data-road-id="${CSS.escape(road.id)}"]`);
    const points = [[from.x, from.y], ...(road.points ?? []), [to.x, to.y]];
    path?.setAttribute("d", points.map(([x, y], index) => `${index ? "L" : "M"} ${x} ${y}`).join(" "));
  }
}
function settlementId(name) { const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "settlement"; let id = base; let suffix = 2; while (world.settlements.some(item => item.id === id)) id = `${base}-${suffix++}`; return id; }
function beginSettlementPlacement() { if (!ensureCurrentJSON()) return; const name = settlementName.value.trim(); if (!name) { setStatus("Enter a settlement name before placing it."); return; } pendingPlacement = { kind: "settlement", name, type: settlementType.value }; updatePlacementUI(); setMode("placement", document.querySelector("#add-settlement")); setStatus(`Click the map to place ${name}. Press Escape or Cancel placement to stop.`); }
function beginMountainPlacement() { if (!ensureCurrentJSON()) return; pendingPlacement = { kind: "mountain" }; updatePlacementUI(); setMode("placement", document.querySelector("#add-mountain")); setStatus("Click the map to place a mountain. Press Escape or Cancel placement to stop."); }
function completePlacement(point) { const placement = pendingPlacement; if (!placement) return; if (placement.kind === "settlement") { const name = settlementName.value.trim(); if (!name) { setStatus("Enter a settlement name before placing it."); return; } placement.name = name; placement.type = settlementType.value; world.settlements.push({ id: settlementId(name), name, type: placement.type, x: point[0], y: point[1] }); } else world.mountains.push({ x: point[0], y: point[1] }); pendingPlacement = null; updatePlacementUI(); refreshMap(); setMode("pan"); setStatus(`${placement.kind === "settlement" ? "Settlement" : "Mountain"} added. ${modeHelp.pan}`); }
function startPan(event) { gesture = { kind: "pan", pointerId: event.pointerId, startClient: { x: event.clientX, y: event.clientY }, startView: { ...view } }; }
function updatePendingSettlementName() { if (pendingPlacement?.kind !== "settlement") return; const name = settlementName.value.trim(); if (!name) { placementStatus.textContent = "Enter a settlement name to continue placement"; setStatus("Enter a settlement name before placing it."); return; } pendingPlacement.name = name; updatePlacementUI(); setStatus(`Click the map to place ${name}. Press Escape or Cancel placement to stop.`); }

map.addEventListener("pointerdown", event => {
  if ((event.button !== 0 && event.button !== 1) || (gesture && gesture.kind !== "river-line") || !ensureCurrentJSON()) return;
  if (event.button === 1) startPan(event);
  else {
    const point = mapPoint(event);
    if (mode === "river" && gesture?.kind === "river-line" && inside(point)) {
      gesture.points.push(point);
      renderRiverPreview(liveLayer, gesture.points);
      commitRiverLine(world, gesture);
      gesture = null;
      syncJSON();
      refreshMap();
      setStatus("River line added.");
      event.preventDefault();
      return;
    }
    const settlementNode = event.target.closest(".settlement");
    if (mode === "placement" && inside(point)) { completePlacement(point); event.preventDefault(); return; }
    if (mode === "select" && settlementNode) { const settlement = world.settlements.find(item => item.id === settlementNode.dataset.id); gesture = { kind: "settlement", pointerId: event.pointerId, node: settlementNode, settlement, offset: [point[0] - settlement.x, point[1] - settlement.y] }; }
    else if (mode === "pan" && !settlementNode) startPan(event);
    else if (mode === "river" && inside(point)) {
      const lineMode = document.querySelector("#river-mode-option")?.value === "line";
      if (lineMode) {
        if (gesture?.kind === "river-line") {
          gesture.points.push(point);
          renderRiverPreview(liveLayer, gesture.points);
          if (gesture.sourceRiverId) extendRiverFromEnd(world, gesture.sourceRiverId, gesture.sourceEndIndex, point);
          else addRiver(world, gesture.points);
          gesture = null;
          syncJSON();
          refreshMap();
          setStatus("River line added.");
        } else {
          gesture = { kind: "river-line", pointerId: null, points: [point] };
          placeLiveBrushLayer();
          renderRiverPreview(liveLayer, gesture.points);
          setStatus("Line mode: select the second point.");
        }
      } else {
        gesture = { kind: "river", pointerId: event.pointerId, points: [point] };
        placeLiveBrushLayer();
        renderRiverPreview(liveLayer, gesture.points);
      }
    }
    else if (mode === "brush" && inside(point)) { const stroke = { id: uniqueStrokeId(world), type: brushType.value, size: Number(brushSize.value), points: [point] }; gesture = { kind: "brush", pointerId: event.pointerId, stroke }; placeLiveBrushLayer(); renderBrushPreview(liveLayer, stroke, world); }
    else return;
  }
  map.setPointerCapture(event.pointerId);
  event.preventDefault();
});
map.addEventListener("auxclick", event => { if (event.button === 1) event.preventDefault(); });
map.addEventListener("pointermove", event => {
  const point = mapPoint(event);
  updateOutline(point);
  if (gesture?.kind === "river-line") {
    renderRiverPreview(liveLayer, [gesture.points[0], point]);
    return;
  }
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (gesture.kind === "pan") {
    const rect = map.getBoundingClientRect();
    view = panView(gesture.startView, gesture.startClient, { x: event.clientX, y: event.clientY }, { width: rect.width, height: rect.height });
    applyView();
  } else if (gesture.kind === "settlement") {
    const [offsetX, offsetY] = gesture.offset;
    gesture.settlement.x = Math.round((point[0] - offsetX) * 10) / 10;
    gesture.settlement.y = Math.round((point[1] - offsetY) * 10) / 10;
    gesture.node.setAttribute("transform", `translate(${gesture.settlement.x} ${gesture.settlement.y})`);
    updateRoads(gesture.settlement);
  } else if (gesture.kind === "river" && inside(point)) {
    const last = gesture.points.at(-1);
    const smoothness = Number(document.querySelector("#river-smoothness")?.value ?? 50);
    if (Math.hypot(point[0] - last[0], point[1] - last[1]) >= riverDrawSpacing(smoothness)) {
      gesture.points.push(point);
      renderRiverPreview(liveLayer, gesture.points);
    }
  } else if (gesture.kind === "brush" && inside(point)) {
    const last = gesture.stroke.points.at(-1);
    if (Math.hypot(point[0] - last[0], point[1] - last[1]) >= 2) {
      gesture.stroke.points.push(point);
      renderBrushPreview(liveLayer, gesture.stroke, world);
      if (gesture.stroke.type === "mountainRange") {
        commitMountainStroke(world, gesture.stroke);
      } else if (gesture.stroke.type === "forest") {
        commitForestStroke(world, gesture.stroke);
      }
      syncJSON();
    }
  }
});
function finishGesture(event) {
  if (gesture?.kind === "river-line") return;
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  const completed = gesture;
  gesture = null;
  if (completed.kind === "brush") {
    if (completed.stroke.type === "mountainRange") {
      removeUnsupportedForestSymbols(world, completed.stroke);
      world.forests = world.forests.filter(symbol => !symbol.sourceId || !pointWithinForest([symbol.x, symbol.y], completed.stroke));
      commitMountainStroke(world, completed.stroke);
      const mountainIds = new Set(world.mountains.map(symbol => symbol.id));
      for (const symbol of generateMountainSymbols(world, completed.stroke)) {
        if (!mountainIds.has(symbol.id)) {
          delete symbol.suppressed;
          world.mountains.push(symbol);
        }
      }
    } else if (completed.stroke.type === "forest") {
      removeUnsupportedMountedSymbols(world, completed.stroke);
      for (const symbol of world.mountains) {
        if (symbol.sourceId && pointWithinBrush([symbol.x, symbol.y], completed.stroke)) symbol.suppressed = true;
      }
      commitForestStroke(world, completed.stroke);
      const forestIds = new Set(world.forests.map(symbol => symbol.id));
      for (const symbol of generateForestSymbols(world, completed.stroke)) {
        if (!forestIds.has(symbol.id)) {
          delete symbol.suppressed;
          world.forests.push(symbol);
        }
      }
      for (const symbol of world.forests) {
        if (symbol.sourceId === completed.stroke.id) delete symbol.suppressed;
      }
    } else {
      world.brushStrokes.push(completed.stroke);
      removeUnsupportedMountedSymbols(world, completed.stroke);
      removeUnsupportedForestSymbols(world, completed.stroke);
    }
  } else if (completed.kind === "river") {
    if (completed.points.length >= 2) addRiver(world, completed.points);
    else setStatus("River needs at least two points.");
  }
  if (completed.kind !== "pan") {
    if (completed.kind === "brush" && completed.stroke.type === "forest") {
      for (const symbol of world.mountains) {
        if (symbol.sourceId && pointWithinBrush([symbol.x, symbol.y], completed.stroke)) symbol.suppressed = true;
      }
      const forestIds = new Set(world.forests.map(symbol => symbol.id));
      for (const symbol of generateForestSymbols(world, completed.stroke)) {
        if (!forestIds.has(symbol.id)) {
          delete symbol.suppressed;
          world.forests.push(symbol);
        }
      }
      for (const symbol of world.forests) {
        if (symbol.sourceId === completed.stroke.id) delete symbol.suppressed;
      }
    }
    if (completed.kind === "brush" && completed.stroke.type === "mountainRange") {
      world.forests = world.forests.filter(symbol => !symbol.sourceId || !pointWithinForest([symbol.x, symbol.y], completed.stroke));
      const mountainIds = new Set(world.mountains.map(symbol => symbol.id));
      for (const symbol of generateMountainSymbols(world, completed.stroke)) {
        if (!mountainIds.has(symbol.id)) {
          delete symbol.suppressed;
          world.mountains.push(symbol);
        }
      }
    }
    syncJSON();
    refreshMap();
  }
  setStatus(completed.kind === "brush"
    ? modeHelp[mode] ?? ""
    : completed.kind === "river" && completed.points.length >= 2
      ? "River added."
      : modeHelp[mode] ?? "");
}
map.addEventListener("pointerup", finishGesture); map.addEventListener("pointercancel", finishGesture); map.addEventListener("pointerleave", () => { if (!gesture) brushOutline.setAttribute("visibility", "hidden"); });
map.addEventListener("wheel", event => { event.preventDefault(); const [x, y] = mapPoint(event); const factor = event.deltaY < 0 ? .85 : 1.15; const next = zoomView(view, factor, { x, y }); if (next.width >= 40 && next.width <= 100000) { view = next; applyView(); } }, { passive: false });
document.addEventListener("keydown", event => { if (event.key === "Escape") { if (gesture?.kind === "river-line") { gesture = null; liveLayer?.replaceChildren(); setStatus("River line cancelled."); event.preventDefault(); } else if (pendingPlacement) { event.preventDefault(); cancelPlacement(); } } });
document.addEventListener("river-line-start", event => {
  const { point, riverId, endIndex } = event.detail;
  gesture = { kind: "river-line", pointerId: null, points: [point], sourceRiverId: riverId, sourceEndIndex: endIndex };
  placeLiveBrushLayer();
  renderRiverPreview(liveLayer, gesture.points);
  setStatus("Line mode: select the second point.");
});
document.querySelectorAll("button[data-mode]").forEach(button => button.addEventListener("click", () => setMode(button.dataset.mode)));
settlementName.addEventListener("input", updatePendingSettlementName);
brushSize.addEventListener("input", () => { brushSizeValue.value = brushSize.value; brushSizeValue.textContent = brushSize.value; brushOutline.setAttribute("r", Number(brushSize.value) / 2); });
document.querySelector("#zoom-in").addEventListener("click", () => { view = zoomView(view, .8, { x: view.x + view.width / 2, y: view.y + view.height / 2 }); applyView(); }); document.querySelector("#zoom-out").addEventListener("click", () => { view = zoomView(view, 1.25, { x: view.x + view.width / 2, y: view.y + view.height / 2 }); applyView(); }); document.querySelector("#reset-view").addEventListener("click", resetView);
document.querySelector("#fit-authored-map").addEventListener("click", () => { const rect = map.getBoundingClientRect(); view = fitAuthoredMap(world.bounds, { width: rect.width, height: rect.height }, 80); applyView(); setStatus(`Fit authored map. ${modeHelp[mode] ?? ""}`.trim()); });
document.querySelector("#apply-json").addEventListener("click", () => applyJSON(true));
document.addEventListener("history-restore", event => {
  dataOutput.value = event.detail.state;
  applyJSON(false);
});
document.querySelector("#undo-brush").addEventListener("click", () => { if (!ensureCurrentJSON()) return; if (!world.brushStrokes.length) { setStatus("There are no brush strokes to undo."); return; } const removed = world.brushStrokes.pop(); removeMountainBrushStroke(world, removed.id); removeForestBrushStroke(world, removed.id); refreshMap(); setStatus("Last brush stroke undone."); });
document.querySelector("#add-settlement").addEventListener("click", beginSettlementPlacement);
document.querySelector("#add-mountain").addEventListener("click", beginMountainPlacement);
cancelPlacementButton.addEventListener("click", () => cancelPlacement());
document.querySelector("#save").addEventListener("click", () => { if (ensureCurrentJSON()) { localStorage.setItem(storageKey, serialiseWorld(world)); setStatus("World saved in this browser."); } });
document.querySelector("#load").addEventListener("click", () => { try { const saved = localStorage.getItem(storageKey); if (!saved) { setStatus("No saved world found."); return; } world = validateWorld(JSON.parse(saved)); pendingPlacement = null; updatePlacementUI(); resetView(); refreshMap(); setMode("select"); setStatus("Saved world loaded."); } catch (error) { setStatus(`Could not load saved world: ${error.message}`); } });
document.querySelector("#export-json").addEventListener("click", () => { if (ensureCurrentJSON()) download(serialiseWorld(world), "application/json", "world.json"); });
document.querySelector("#export-svg").addEventListener("click", () => { if (!ensureCurrentJSON()) return; const copy = map.cloneNode(true); copy.querySelectorAll(".live-brush-layer, .brush-outline, .selection-box, .road-edit-layer, .is-selected").forEach(node => node.classList.contains("is-selected") ? node.classList.remove("is-selected") : node.remove()); const bounds = exportWorldBounds(world, 80); copy.setAttribute("viewBox", `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`); copy.setAttribute("width", bounds.width); copy.setAttribute("height", bounds.height); const background = copy.querySelector(".map-background"); if (background) { background.setAttribute("x", bounds.x); background.setAttribute("y", bounds.y); background.setAttribute("width", bounds.width); background.setAttribute("height", bounds.height); } download(new XMLSerializer().serializeToString(copy), "image/svg+xml", "world.svg"); });
try { world = await loadWorld("data/sample-world.json"); resetView(); refreshMap(); brushSizeValue.value = brushSize.value; updatePlacementUI(); setMode("pan"); } catch (error) { console.error(error); setStatus(`Could not load the sample world: ${error.message}`); }

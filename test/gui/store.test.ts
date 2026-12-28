import { test } from "node:test"
import assert from "node:assert/strict"
import { createUiState, persistableUi, reduceUi, restoreUiState } from "../../gui/lib/store.ts"
import type { CrewSnapshot } from "../../gui/lib/types.ts"

function snap(version: number): CrewSnapshot {
  return {
    rootID: "r",
    title: "crew",
    directory: "D:/proj",
    version,
    generatedAt: 1,
    agents: [],
    tasks: [],
    asks: [],
    needs: [],
    feed: [],
    models: {
      researcher: { model: null, source: "coordinator" },
      developer: { model: null, source: "coordinator" },
      devops: { model: null, source: "coordinator" },
      reviewer: { model: null, source: "coordinator" },
      qa: { model: null, source: "coordinator" },
    },
    totals: { working: 0, waiting: 0, blocked: 0, done: 0, failed: 0 },
  }
}

test("createUiState starts empty with sensible defaults", () => {
  const s = createUiState()
  assert.equal(s.snapshot, null)
  assert.equal(s.selectedId, null)
  assert.equal(s.drawerOpen, false)
  assert.equal(s.tab, "overview")
  assert.equal(s.filter, "all")
  assert.equal(s.query, "")
  assert.deepEqual(s.collapsed, [])
  assert.equal(s.drawerHeight > 0, true)
  assert.equal(s.modelsOpen, false)
  assert.equal(s.follow, true)
  assert.equal(s.feedKind, "all")
})

test("select toggles: open on new id, swap on different id, close on same id", () => {
  let s = createUiState()
  s = reduceUi(s, { type: "select", id: "a" })
  assert.equal(s.selectedId, "a")
  assert.equal(s.drawerOpen, true)

  s = reduceUi(s, { type: "select", id: "b" })
  assert.equal(s.selectedId, "b")
  assert.equal(s.drawerOpen, true)

  s = reduceUi(s, { type: "select", id: "b" })
  assert.equal(s.selectedId, null)
  assert.equal(s.drawerOpen, false)

  s = reduceUi(s, { type: "select", id: "a" })
  assert.equal(s.selectedId, "a")
  assert.equal(s.drawerOpen, true)
})

test("select never touches collapsed nodes", () => {
  let s = createUiState()
  s = reduceUi(s, { type: "toggleCollapse", id: "root" })
  s = reduceUi(s, { type: "toggleCollapse", id: "w1" })
  assert.deepEqual(s.collapsed, ["root", "w1"])
  s = reduceUi(s, { type: "select", id: "w1" })
  assert.deepEqual(s.collapsed, ["root", "w1"])
  s = reduceUi(s, { type: "select", id: "w1" })
  s = reduceUi(s, { type: "select", id: "w2" })
  assert.deepEqual(s.collapsed, ["root", "w1"])
})

test("toggleCollapse adds and removes ids in order; does not mutate input state", () => {
  const s0 = createUiState()
  const s1 = reduceUi(s0, { type: "toggleCollapse", id: "a" })
  assert.deepEqual(s0.collapsed, [])
  assert.deepEqual(s1.collapsed, ["a"])
  const s2 = reduceUi(s1, { type: "toggleCollapse", id: "b" })
  assert.deepEqual(s2.collapsed, ["a", "b"])
  const s3 = reduceUi(s2, { type: "toggleCollapse", id: "a" })
  assert.deepEqual(s3.collapsed, ["b"])
})

test("snapshot, tabs, filter, query, closeDrawer, drawerHeight and modelsOpen updates", () => {
  let s = createUiState()
  const a = snap(1)
  s = reduceUi(s, { type: "snapshot", snap: a })
  assert.equal(s.snapshot, a)
  assert.equal(s.snapshot?.version, 1)

  const b = snap(2)
  s = reduceUi(s, { type: "snapshot", snap: b })
  assert.equal(s.snapshot?.version, 2)

  s = reduceUi(s, { type: "tab", tab: "timeline" })
  assert.equal(s.tab, "timeline")
  s = reduceUi(s, { type: "tab", tab: "feed" })
  assert.equal(s.tab, "feed")

  s = reduceUi(s, { type: "filter", filter: "needs" })
  assert.equal(s.filter, "needs")
  s = reduceUi(s, { type: "query", query: "auth" })
  assert.equal(s.query, "auth")

  s = reduceUi(s, { type: "select", id: "a" })
  s = reduceUi(s, { type: "closeDrawer" })
  assert.equal(s.drawerOpen, false)
  assert.equal(s.selectedId, null)

  s = reduceUi(s, { type: "drawerHeight", height: 320 })
  assert.equal(s.drawerHeight, 320)

  s = reduceUi(s, { type: "modelsOpen", open: true })
  assert.equal(s.modelsOpen, true)
  s = reduceUi(s, { type: "modelsOpen", open: false })
  assert.equal(s.modelsOpen, false)
})

test("persistableUi/restoreUiState round-trip the plain slice and never persist the snapshot", () => {
  let s = createUiState()
  s = reduceUi(s, { type: "snapshot", snap: snap(1) })
  s = reduceUi(s, { type: "select", id: "w1" })
  s = reduceUi(s, { type: "toggleCollapse", id: "root" })
  s = reduceUi(s, { type: "drawerHeight", height: 333 })
  s = reduceUi(s, { type: "filter", filter: "needs" })
  s = reduceUi(s, { type: "query", query: "retry" })
  s = reduceUi(s, { type: "tab", tab: "feed" })
  const p = persistableUi(s)
  assert.equal("snapshot" in p, false)
  const restored = restoreUiState(JSON.parse(JSON.stringify(p)))
  assert.equal(restored.snapshot, null)
  assert.equal(restored.selectedId, "w1")
  assert.equal(restored.drawerOpen, true)
  assert.deepEqual(restored.collapsed, ["root"])
  assert.equal(restored.drawerHeight, 333)
  assert.equal(restored.filter, "needs")
  assert.equal(restored.query, "retry")
  assert.equal(restored.tab, "feed")
})

test("restoreUiState tolerates junk and defaults invalid fields", () => {
  assert.deepEqual(restoreUiState(undefined), createUiState())
  assert.deepEqual(restoreUiState("nope"), createUiState())
  const restored = restoreUiState({
    tab: "bogus",
    filter: "weird",
    drawerHeight: -5,
    collapsed: ["ok", 4, null],
    drawerOpen: true,
    selectedId: "",
    query: 12,
  })
  assert.equal(restored.tab, "overview")
  assert.equal(restored.filter, "all")
  assert.equal(restored.drawerHeight, createUiState().drawerHeight)
  assert.deepEqual(restored.collapsed, ["ok"])
  assert.equal(restored.drawerOpen, false)
  assert.equal(restored.selectedId, null)
  assert.equal(restored.query, "")
  assert.equal(restored.follow, true)
  assert.equal(restored.feedKind, "all")
})

test("openAgent selects and opens the drawer without toggling", () => {
  let s = createUiState()
  s = reduceUi(s, { type: "openAgent", id: "w1" })
  assert.equal(s.selectedId, "w1")
  assert.equal(s.drawerOpen, true)
  // opening the same agent again keeps it open (unlike select)
  s = reduceUi(s, { type: "openAgent", id: "w1" })
  assert.equal(s.selectedId, "w1")
  assert.equal(s.drawerOpen, true)
  s = reduceUi(s, { type: "closeDrawer" })
  assert.equal(s.drawerOpen, false)
  s = reduceUi(s, { type: "openAgent", id: "w2" })
  assert.equal(s.selectedId, "w2")
  assert.equal(s.drawerOpen, true)
})

test("follow and feedKind update and persist with the UI slice", () => {
  let s = createUiState()
  s = reduceUi(s, { type: "follow", follow: false })
  s = reduceUi(s, { type: "feedKind", kind: "tool" })
  s = reduceUi(s, { type: "tab", tab: "feed" })
  const p = persistableUi(s)
  assert.equal(p.follow, false)
  assert.equal(p.feedKind, "tool")
  const restored = restoreUiState(JSON.parse(JSON.stringify(p)))
  assert.equal(restored.follow, false)
  assert.equal(restored.feedKind, "tool")
  assert.equal(restored.tab, "feed")
  // invalid feedKind falls back to "all"
  assert.equal(restoreUiState({ feedKind: "bogus" }).feedKind, "all")
  assert.equal(restoreUiState({ feedKind: "gate" }).feedKind, "gate")
})

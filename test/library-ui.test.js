const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

test("navigates collections, series and seasons without casting folders", async () => {
  class Element {
    constructor() {
      this.children = [];
      this.value = "";
      this.classList = { add() {}, toggle() {} };
    }
    set innerHTML(value) { this.html = value; this.children = []; }
    get innerHTML() { return this.html; }
    appendChild(child) { this.children.push(child); }
    setAttribute(name, value) { this[name] = value; }
    click() { this.onclick(); }
    querySelectorAll() { return []; }
  }
  const elements = new Map();
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement() { return new Element(); }
  };
  const collection = { id: "collection", name: "Collection", type: "BoxSet", imageUrl: "/image" };
  const series = { id: "series", name: "Series", type: "Series", imageUrl: "/image" };
  const season = { id: "season", name: "Season 1", type: "Season", imageUrl: "/image" };
  const episode = { id: "episode", name: "Pilot", type: "Episode", seasonNumber: 1, episodeNumber: 2, imageUrl: "/image" };
  const requests = [];
  let castBody;
  const context = vm.createContext({
    document, localStorage: { getItem: () => "" }, URLSearchParams, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      if (url.startsWith("/api/item/")) return { ok: true, json: async () => ({}) };
      if (url === "/cast/play") {
        castBody = JSON.parse(options.body);
        return { ok: true };
      }
      const params = new URL(url, "http://localhost").searchParams;
      requests.push(params);
      const items = params.has("search") ? [episode]
        : ({ collection: [series], series: [season], season: [episode] }[params.get("parentId")] || [collection]);
      return { ok: true, json: async () => items };
    }
  });
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  vm.runInContext("const originalPlay = play; play = item => { played = item.id; }", context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const grid = document.getElementById("grid");
  await context.loadLibrary();
  assert.equal(grid.children[0]["aria-label"], "Open Collection");
  grid.children[0].click();
  await settle();
  assert.equal(requests.at(-1).get("parentId"), "collection");
  grid.children[0].click();
  await settle();
  assert.equal(requests.at(-1).get("parentId"), "series");
  grid.children[0].click();
  await settle();
  assert.equal(requests.at(-1).get("parentId"), "season");
  assert.equal(grid.children[0]["aria-label"], "Play S01E02 - Pilot");
  assert.match(grid.children[0].innerHTML, /S01E02 - Pilot/);
  grid.children[0].click();
  assert.equal(context.played, "episode");
  document.getElementById("breadcrumbs").children[2].click();
  await settle();
  assert.equal(requests.at(-1).get("parentId"), "collection");
  document.getElementById("search").value = "Pilot";
  await context.loadLibrary();
  assert.equal(requests.at(-1).get("search"), "Pilot");
  assert.equal(requests.at(-1).has("parentId"), false);
  assert.equal(grid.children[0]["aria-label"], "Play S01E02 - Pilot");
  await vm.runInContext("originalPlay", context)(episode);
  assert.equal(castBody.title, "S01E02 - Pilot");
  assert.equal(document.getElementById("nowPlaying").textContent, "Playing: S01E02 - Pilot");
  assert.equal(context.itemTitle({ name: "Special", type: "Episode", seasonNumber: 0, episodeNumber: 1 }), "S00E01 - Special");
  assert.equal(context.itemTitle({ name: "Pilot", type: "Episode", episodeNumber: 3 }), "E03 - Pilot");
  assert.equal(context.itemTitle({ name: "Pilot", type: "Episode" }), "Pilot");
  assert.equal(context.itemTitle({ name: "Film", type: "Movie", episodeNumber: 3 }), "Film");
});

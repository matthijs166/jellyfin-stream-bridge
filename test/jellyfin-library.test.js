const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const requests = [];
let getPage;
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "../config.json") return { jellyfin: { url: "http://jellyfin", apiToken: "test-token", userId: "user" } };
  if (request === "@jellyfin/sdk") return { Jellyfin: class { createApi() { return {}; } } };
  if (request === "@jellyfin/sdk/lib/utils/api/library-api") {
    return { getLibraryApi: () => ({ getItems: async options => {
      requests.push(options);
      return { data: getPage(options) };
    } }) };
  }
  if (request === "@jellyfin/sdk/lib/utils/api/image-api") {
    return { getImageApi: () => ({ getItemImageUrl: item => `http://jellyfin/images/${item.Id}` }) };
  }
  return load.call(this, request, parent, isMain);
};
let getLibraryItems;
try {
  ({ getLibraryItems } = require("../src/jellyfin"));
} finally {
  Module._load = load;
}

test("browses root folders and loads every page", async () => {
  requests.length = 0;
  getPage = ({ startIndex }) => ({
    Items: Array.from({ length: startIndex ? 1 : 500 }, (_, i) => ({
      Id: String(startIndex + i), Name: "Item", Type: i === 0 ? "BoxSet" : "Movie"
    })),
    TotalRecordCount: 501
  });
  const items = await getLibraryItems();
  assert.equal(items.length, 501);
  assert.deepEqual(requests.map(r => r.startIndex), [0, 500]);
  assert.equal(requests[0].recursive, true);
  assert.deepEqual(requests[0].includeItemTypes, ["BoxSet", "Series", "Movie"]);
  assert.equal(items[0].type, "BoxSet");
  assert.equal(items[0].imageUrl, "http://jellyfin/images/0?api_key=test-token");
});

test("loads direct folder children and searches episodes across the library", async () => {
  requests.length = 0;
  getPage = () => ({ Items: [], TotalRecordCount: 0 });
  await getLibraryItems({ parentId: "series" });
  assert.equal(requests[0].parentId, "series");
  assert.equal(requests[0].recursive, false);
  assert.ok(requests[0].includeItemTypes.includes("Season"));
  assert.ok(requests[0].includeItemTypes.includes("Episode"));
  await getLibraryItems({ parentId: "series", searchTerm: "pilot" });
  assert.equal(requests[1].parentId, undefined);
  assert.equal(requests[1].recursive, true);
  assert.equal(requests[1].searchTerm, "pilot");
  assert.ok(requests[1].includeItemTypes.includes("Episode"));
});

test("returns episode and season numbers, including specials", async () => {
  getPage = () => ({
    Items: [{ Id: "episode", Name: "Special", Type: "Episode", IndexNumber: 1, ParentIndexNumber: 0 }],
    TotalRecordCount: 1
  });
  const [item] = await getLibraryItems({ parentId: "season" });
  assert.equal(item.episodeNumber, 1);
  assert.equal(item.seasonNumber, 0);
});

test("continues when Jellyfin caps page sizes and rejects incomplete results", async () => {
  requests.length = 0;
  getPage = ({ startIndex }) => ({
    Items: startIndex < 2 ? [{ Id: String(startIndex), Name: "Item", Type: "Movie" }] : [],
    TotalRecordCount: 2
  });
  assert.equal((await getLibraryItems()).length, 2);
  assert.deepEqual(requests.map(r => r.startIndex), [0, 1]);
  getPage = () => ({ Items: [], TotalRecordCount: 1 });
  await assert.rejects(getLibraryItems(), /incomplete library page/);
});

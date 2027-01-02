import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createStaticServer } from "../scripts/serve.mjs";

async function withServer(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "pharos-static-"));
  await mkdir(path.join(root, "podcast"), { recursive: true });
  await writeFile(path.join(root, "index.html"), "Pharos home");
  await writeFile(path.join(root, "podcast", "index.html"), "Pharos podcasts");
  const server = createStaticServer({ root, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

test("health and HEAD health answer 200 without reading the export", async (t) => {
  const origin = await withServer(t);
  for (const pathname of ["/health", "/healthz"]) {
    const response = await fetch(origin + pathname);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  const head = await fetch(origin + "/health", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("serves the static export, including trailing-slash routes", async (t) => {
  const origin = await withServer(t);
  const home = await fetch(origin + "/");
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /^text\/html/);
  assert.equal(await home.text(), "Pharos home");
  const podcast = await fetch(origin + "/podcast/");
  assert.equal(podcast.status, 200);
  assert.equal(await podcast.text(), "Pharos podcasts");
  assert.equal((await fetch(origin + "/missing")).status, 404);
});

test("honors a deployment basePath without exposing files outside the export", async (t) => {
  const origin = await withServer(t, { basePath: "/pharos" });
  assert.equal((await fetch(origin + "/pharos/health")).status, 200);
  assert.equal((await fetch(origin + "/pharos/")).status, 200);
  assert.equal((await fetch(origin + "/pharos/podcast/")).status, 200);
  assert.equal((await fetch(origin + "/")).status, 404);
  assert.equal((await fetch(origin + "/pharos/%2e%2e/package.json")).status, 404);
});

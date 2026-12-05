// A browser hand-off forwards the page's Referer; some CDNs (TikTok) refuse
// requests without it. Only public page analysis may replace it.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { request } = require("../src/main/engine/http");

test("a forwarded browser Referer reaches the server", async (t) => {
  let seen;
  const server = http.createServer((req, res) => {
    seen = req.headers.referer;
    res.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { response } = await request(`http://127.0.0.1:${server.address().port}/v.mp4`, {
    headers: { Referer: "https://www.tiktok.com/" },
  });
  response.resume();
  await new Promise((resolve) => response.on("end", resolve));
  assert.equal(seen, "https://www.tiktok.com/");
});

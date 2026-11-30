// The desktop sends a canonical post URL with each capture. Compare it to the
// current input, including its creator, before offering or queuing the stream.
export function captureForPost(capture, input) {
  if (!capture?.id) return null;
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.port || !["www.tiktok.com", "tiktok.com", "m.tiktok.com"].includes(url.hostname))
      return null;
    const path = url.pathname.replace(/\/$/, "");
    if (!/^\/@[\w.-]+\/video\/\d+$/.test(path)) return null;
    return capture.postUrl === "https://www.tiktok.com" + path ? capture : null;
  } catch {
    return null;
  }
}

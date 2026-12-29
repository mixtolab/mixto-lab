// The HTTP requests of the image test (`deploy/server/image-connectors.test.mjs`) to the app
// running in the container.
//
// Each request goes on a new connection and closes it when done (`connection: close`). Why: if
// the connection is kept for the next request, the app's server closes it once its idle
// timeout passes (5 s in Node), and between two tests more than that can go by: the one that copies the app's
// folder out of the image is synchronous and, with the machine loaded, took 6.4 s (check,
// 2026-11-29). The close reaches the client through Docker's port forwarding, which under load passes it
// on late, so the next request goes out on a connection the server already closed and fails with
// "other side closed". A POST cannot be repeated without knowing whether it arrived, so it is not retried: what is
// avoided is keeping a connection that may be closed.

/**
 * One request to the app on a connection that is not reused. Returns the status, the text and the JSON if
 * the text is one.
 */
export async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.headers ?? {}), connection: "close" },
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
}

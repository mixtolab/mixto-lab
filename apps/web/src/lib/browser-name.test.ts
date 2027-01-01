import { describe, expect, it } from "vitest";
import { browserName } from "./browser-name";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const KIT = "AppleWebKit/537.36 (KHTML, like Gecko)";

describe("the browser a session was opened with, in names a person recognizes", () => {
  it.each([
    [`${MAC} ${KIT} Chrome/143.0.0.0 Safari/537.36`, "Chrome", "Mac", false],
    [`${MAC} ${KIT} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`, "Edge", "Mac", false],
    [
      `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15`,
      "Safari",
      "Mac",
      false,
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0",
      "Firefox",
      "Windows",
      false,
    ],
    [
      `Mozilla/5.0 (X11; Linux x86_64) ${KIT} Chrome/143.0.0.0 Safari/537.36 OPR/120.0`,
      "Opera",
      "Linux",
      false,
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1",
      "Safari",
      "iPhone",
      true,
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1",
      "Chrome",
      "iPhone",
      true,
    ],
    [
      `Mozilla/5.0 (Linux; Android 10; K) ${KIT} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`,
      "Samsung Internet",
      "Android",
      true,
    ],
    // The window of an app that shows a page: it does not say which app it is.
    [`${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko)`, null, "Mac", false],
  ] as const)("%s", (userAgent, browser, system, handheld) => {
    expect(browserName(userAgent)).toEqual({ browser, system, handheld });
  });

  it("says nothing of what it does not recognize, so that it is shown as it came", () => {
    for (const other of ["", "curl/8.7.1", "TestBrowser/1.0 nospaces", "Macintosh"]) {
      expect(browserName(other)).toBeNull();
    }
  });
});

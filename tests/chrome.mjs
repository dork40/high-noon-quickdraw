// The headless Chrome of the tests. CHROME_ARGS adds switches of one's own, with
// spaces between them: CHROME_ARGS=--disable-gpu npm test keeps the graphics card out of it.
import { chromium } from "playwright-core";

export function launchChrome(...args) {
  const own = (process.env.CHROME_ARGS ?? "").split(/\s+/).filter(Boolean);
  return chromium.launch({ channel: "chrome", args: ["--mute-audio", ...args, ...own] });
}

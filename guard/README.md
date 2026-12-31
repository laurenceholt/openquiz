# Open Quiz Focus

An optional Chrome extension for a single Open Quiz practice session or assessment. A student chooses a duration and turns it on. A visible banner shows the remaining time, blocked link clicks, tab returns and **End focus**. Its purpose is to help the student stay on the assignment.

## Try the Mac lab

1. In Finder, open this folder and double-click **Try Open Quiz Focus.command**. The first run requires Node.js 22.13 or newer. The launcher installs its pinned development tools and Chrome for Testing if missing.
2. Wait for the separate Chrome for Testing window. It uses a disposable profile. Choose **Start focus** and wait for the wine-colored banner.
3. Try **Open a pretend search**. The link should stay closed and the count should rise. Choose **Switch to another tab**. Focus should bring you back. Choose **Resume** if the quiz covered your work.
4. Open the formula sheet. It stays available inside the quiz. Choose an answer and **Finish quiz**. Try the two links again. Both should now open.
5. Close the test windows. The launcher stops the local servers and discards the profile.

If Finder cannot open the launcher, open Terminal in this folder and enter this command.

```zsh
zsh 'Try Open Quiz Focus.command'
```

[The standalone sample](lab/index.html) also works without the extension. It demonstrates the question, score, formula sheet and tab cover. The extension supplies the additional blocking and tab return controls. The sample runs on fictional data with no account, school API, AI or external search service. A standalone host enforcing Content Security Policy can use `node lab/csp.mjs` to calculate the hashes of the page's inline script and styles.

## Try it on an Open Quiz site

1. Run `npm ci --ignore-scripts` in this directory. Build with `OQ_FOCUS_ORIGINS=https://quiz.example npm run build`, replacing the example with the exact HTTPS origin of your school. Use commas for multiple origins. Omit paths, ports and trailing slashes.
2. In a dedicated desktop Chrome test profile, open `chrome://extensions`. Enable **Developer mode**, select **Load unpacked**, then choose **guard/dist/extension**. To remove it, return to that page and select **Remove** on Open Quiz Focus.
3. Open a fictional assignment on the configured school site. Refresh the page after loading the extension. The focus banner appears only on an active student question. It stays off until the student explicitly starts it. The extension toolbar action also ends a session.

Without a configuration the extension only targets reserved example domains for testing. The local lab has a separate manifest restricted to the test route on loopback. The production package has no loopback permission. No extension installation is required for Open Quiz itself.

## What stays local

- The activation criteria are the student assignment route, `#student/{person}/{class}/practice/{assignment}`, and the presence of a live question form. Open Quiz uses that route for both modes. Changing assignments or leaving the player ends focus.
- A temporary [Chrome declarative network rule](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest) blocks HTTP and HTTPS page loads outside the quiz origin in that tab. The banner counts intercepted external link clicks. A navigation typed into the address bar can show Chrome's blocked-page message and leave the quiz. It is outside the link counter.
- Switching tabs in the same window activates the quiz tab again. Other tab contents, titles and URLs are never requested. No clipboard reading, traffic logging, screen capture, search history or AI monitoring. Existing Open Quiz paste and visibility settings still apply independently.
- The extension keeps only the focused tab, window and document IDs, an expiry and two counters in [session storage](https://developer.chrome.com/docs/extensions/reference/api/storage). Stopping, expiry, closing the quiz or finishing the assignment clears this state and the rules. The extension sends no report to the school. The player's ordinary tab and paste events may still reach the teacher.
- This is voluntary desktop support. Students can end focus, switch windows, use a different device or disable the extension. A count cannot establish misconduct. An iPhone can try the standalone page and the web quiz. It cannot run this Chrome extension.

## Verification

Run these from this directory. The school test also needs the built frontend at `../school-ts/public`. The browser tests use a fresh local test profile. All school requests are handled by local fixtures.

```zsh
npm ci --ignore-scripts
node_modules/.bin/playwright-core install chromium --no-shell
npm test
npm run test:browser
npm run test:school
```

The extension and lab use the project license. The supplied Open Quiz logo is embedded unmodified.

For a real one-minute expiry check and a blocked cross-origin navigation, use `npm run test:lifetime`. Both test destinations run on loopback.

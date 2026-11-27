# Unchecked lastError on bfcache; PayPal fill passed (version 0.1.4)

## Result

The live PayPal fill test passed on 0.1.3 (broker `304ac17`). Email and
password were filled. Nothing was submitted.

## Change

Chrome printed "Unchecked runtime.lastError: The page keeping the extension
port is moved into back/forward cache". The service worker port disconnect
handler in `src/extension/background.ts` now reads `chrome.runtime.lastError`,
as the content script and the native port already did. No other behaviour
changes. All other Chrome calls are promise-style with handled rejections.

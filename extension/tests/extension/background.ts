// Test fixture only. Production packages must not include this entry point.
chrome.runtime.onInstalled.addListener(() => {});
chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id || typeof message !== 'object' || message === null) return;
  if ('type' in message && message.type === 'fixture:ping') respond({ fixtureHarness: true });
});

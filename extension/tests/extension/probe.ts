// Infrastructure probe, not a detector. Never reads a field's value.
chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id || typeof message !== 'object' || message === null) return;
  if (!('type' in message) || message.type !== 'fixture:inspect') return;
  const fields = [...document.querySelectorAll('input')].map((input) => ({
    id: input.id,
    type: input.type,
    nativeFormId: input.form?.id ?? null,
    autocomplete: input.autocomplete,
  }));
  const host = document.getElementById('host');
  const closedRootAvailable = host ? chrome.dom.openOrClosedShadowRoot(host) !== null : false;
  respond({
    fixtureHarness: true,
    title: document.title,
    fields,
    closedRootAvailable,
    pageMarkerVisible: 'fixturePageWorldMarker' in globalThis,
  });
});

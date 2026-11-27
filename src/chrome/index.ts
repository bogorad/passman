export { RootRegistry, chromeShadowRoot } from "./roots.js";
export type { DiscoveryRoot, HandledNode, ShadowProbe } from "./roots.js";
export { DocumentLifecycle } from "./lifecycle.js";
export type { InvalidationReason, LifecycleSnapshot, LifecycleOptions, MutationDetail } from "./lifecycle.js";
export { FrameRegistry, ChromeFrameRegistry, CHROME_CAPABILITIES, canonicalWebOrigin, frameUrlWithoutFragment, sameContext, newDocumentNonce } from "./frames.js";
export type { FrameInvalidation, TrustedFrameSnapshot } from "./frames.js";

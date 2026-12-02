# Downbound Adaptive Engine

## Phase 1: local provider observations
The registry reports advisory per-provider extraction observations. Three failed analysis attempts within 30 minutes produce an investigate state; this is not evidence of a platform-wide outage. A successful analysis clears recent failures. Cancellation, missing browser capture, incompatible extension and unsupported URLs are excluded from the count. No URLs, credentials, media content, or error messages are stored by the monitor. The bounded observations are in memory only; no telemetry, background probing, or automatic disabling occurs. Readiness and extraction history remain separate. Tests include a simulated TikTok extraction failure followed by verified browser capture recovery.

## Subsequent gates (not implemented)
- Provider packages: begin with bounded, declarative data interpreted by bundled code, preserving exact-post attribution. Browser extension store restrictions on remotely hosted logic must be assessed separately; changes requiring executable browser logic still require a new extension release.
- Trust: independent signed metadata, pinned production root, expiration, monotonic version checks, digest validation, strict schemas, immutable staging, and no expansion of provider permissions. Existing TUF staging is not activation.
- Compatibility testing: deterministic regression fixtures, adversarial attribution tests, authorized live smoke tests where available, and explicit review of failures. Do not equate fixtures with live certification.
- Activation: transactional version selection, revalidation at startup, no modification to in-flight download plans, and bounded resource usage. Never load remote JavaScript or unconstrained WebAssembly.
- Rollback: restore the last known-good locally verified version on candidate-specific failures; prevent replay of rejected versions. A service outage is not sufficient evidence to revert. Preserve the bundled fallback.
- Distribution: release a new verified desktop build only once the runtime and lifecycle gates pass. Existing v1.0.1 cannot activate independent native provider packages.

No production signing keys, remote code activation, public release assets, or live provider behavior are changed by phase 1.
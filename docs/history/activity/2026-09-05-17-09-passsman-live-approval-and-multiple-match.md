# Passsman live approval and multiple-match proof

The temporary Internet workspace Google Chrome prototype was rebuilt with the
host approval styling and exercised on HPE. The host-owned first request showed
a bright yellow GTK window with a thick red border, red warning text, a masked
PIN entry, and ALLOW/DENY controls. One PIN prompt and one approval were
recorded, and the synthetic username and password filled the test page.

The interactive host was then run with its disposable multiple-match fixture.
After the same first-request PIN and approval, the host displayed two matching
synthetic accounts and required account selection. The chooser retained the
red-on-yellow border and visible warning styling. Screenshots were sent to
Signal for both the approval and chooser steps.

This proves the temporary synthetic host and browser surface only. It does not
prove a real vault, production PIN provisioning, trusted desktop-session
integration, or fleet installation.
